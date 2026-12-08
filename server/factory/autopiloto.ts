// ============================================================
// server/factory/autopiloto.ts — o canal trabalha sozinho, sem ninguém pedir vídeo por vídeo
//
// A cada volta (1 min), para cada canal ativo:
//   1. se há um vídeo em andamento, leva-o UM passo adiante:
//        pauta      -> Roteirista escreve o roteiro
//        roteiro    -> produção (Narrador + Designer + render na fila)
//        assets     -> se a produção parou com erro, tenta de novo (até 3 vezes)
//        render     -> espera o worker de render
//        auditoria  -> Auditor (compliance) e Publicador (título, descrição) -> vai para "revisao"
//   2. se não há vídeo em andamento e o limite do dia não foi atingido, transforma em vídeo a próxima
//      ideia que VOCÊ APROVOU no chat. Ideias só propostas (sem aprovação) nunca viram vídeo sozinhas.
//      Sem ideia aprovada e sem ideia esperando a sua resposta, o Pauteiro manda 10 ideias novas no chat
//      (no máximo uma vez a cada 6 horas) para você aprovar.
//
// Para em "revisao": aprovar e publicar no YouTube continuam com você.
// Desliga com FABRICA_AUTOPILOTO=0. Limite por canal: FABRICA_AUTOPILOTO_VIDEOS_DIA (padrão 1).
// Um processo por vez (advisory lock): com mais de uma réplica só uma trabalha.
// Tentativas e esperas ficam em memória: reiniciar o servidor zera, o que só faz tentar de novo.
// ============================================================
import { pool } from './db.ts';

const NS = 4711;
const LOCK_KEY = 90_210;
const VOLTA_MS = 60_000;
const PRIMEIRA_MS = 20_000;
const MAX_TENTATIVAS = 3;
const ESPERA_ERRO_MS = 10 * 60_000;
const ESPERA_PAUTEIRO_MS = 6 * 3600_000;

/** Estados em que o vídeo ainda está andando na esteira (o piloto cuida dele). */
export const EM_ANDAMENTO = ['pauta', 'roteiro', 'assets', 'render', 'auditoria'] as const;

export interface VideoInfo {
  id: string;
  estado: string;
  producao: 'running' | 'done' | 'failed' | null;
  producoesFalhas: number;
}

export type Passo =
  | { tipo: 'roteiro'; videoId: string }
  | { tipo: 'produzir'; videoId: string }
  | { tipo: 'auditar'; videoId: string }
  | { tipo: 'esperar'; videoId: string; motivo: string }
  | { tipo: 'nova_ideia' }
  | { tipo: 'nada'; motivo: string };

/**
 * Decide o que fazer num canal (sem efeito colateral: dá para testar sem banco).
 * `pulados` = vídeos que já falharam demais ou já foram auditados por esta volta do servidor.
 */
export function decidir(o: {
  temVoz: boolean;
  videos: VideoInfo[];
  criadosHoje: number;
  limiteDia: number;
  pulados: ReadonlySet<string>;
}): Passo {
  const vivos = o.videos.filter((v) => (EM_ANDAMENTO as readonly string[]).includes(v.estado) && !o.pulados.has(v.id));
  const v = vivos[0];
  if (v) {
    if (v.estado === 'pauta') return { tipo: 'roteiro', videoId: v.id };
    if (v.estado === 'roteiro' || v.estado === 'assets') {
      if (!o.temVoz) return { tipo: 'esperar', videoId: v.id, motivo: 'canal sem voz' };
      if (v.producao === 'running') return { tipo: 'esperar', videoId: v.id, motivo: 'produção rodando' };
      if (v.producoesFalhas >= MAX_TENTATIVAS) return { tipo: 'esperar', videoId: v.id, motivo: 'produção falhou demais' };
      return { tipo: 'produzir', videoId: v.id };
    }
    if (v.estado === 'render') return { tipo: 'esperar', videoId: v.id, motivo: 'render na fila' };
    if (v.estado === 'auditoria') return { tipo: 'auditar', videoId: v.id };
  }
  if (!o.temVoz) return { tipo: 'nada', motivo: 'canal sem voz' };
  if (o.criadosHoje >= o.limiteDia) return { tipo: 'nada', motivo: 'limite do dia' };
  return { tipo: 'nova_ideia' };
}

/** As ações de verdade (trocáveis nos testes). */
export interface Acoes {
  roteiro: (videoId: string) => Promise<unknown>;
  produzir: (videoId: string) => Promise<unknown>;
  auditar: (videoId: string) => Promise<unknown>;
  ideiaParaVideo: (canalId: string) => Promise<'criou' | 'esperando_voce' | 'sem_ideias'>;
  pedirIdeias: (canalId: string) => Promise<unknown>;
  avisar: (canalId: string, texto: string) => Promise<unknown>;
}

const acoesPadrao: Acoes = {
  roteiro: async (videoId) => (await import('./agentes.ts')).escreverRoteiro(videoId),
  produzir: async (videoId) => {
    const { iniciarProducao } = await import('./producao.ts');
    const { pronta } = await iniciarProducao(videoId);
    void pronta.catch(() => {});
  },
  auditar: async (videoId) => {
    const { agir } = await import('./painel.ts');
    const a = await agir(videoId, 'auditar');
    if (a.status >= 400) throw new Error(`auditoria: ${JSON.stringify(a.body).slice(0, 200)}`);
    await agir(videoId, 'metadados');
  },
  ideiaParaVideo: async (canalId) => {
    // só o que você aprovou vira vídeo; ideias apenas propostas esperam a sua resposta no chat
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM video_ideas WHERE channel_id = $1 AND status = 'aprovada' ORDER BY created_at, id LIMIT 1`, [canalId]);
    if (rows[0]) {
      const { criarVideosDeIdeias } = await import('./agentes.ts');
      await criarVideosDeIdeias(canalId, [rows[0].id]);
      return 'criou';
    }
    const { rows: p } = await pool.query(`SELECT 1 FROM video_ideas WHERE channel_id = $1 AND status = 'proposta' LIMIT 1`, [canalId]);
    return p[0] ? 'esperando_voce' : 'sem_ideias';
  },
  pedirIdeias: async (canalId) => (await import('./agentes.ts')).enviar(canalId, 'pauteiro', 'Sugira mais 10 ideias novas para o canal.'),
  avisar: async (canalId, texto) => {
    await pool.query(`INSERT INTO chat_messages (channel_id, agent, role, text, meta) VALUES ($1,'mordomo','agente',$2,$3)`,
      [canalId, texto, JSON.stringify({ autopiloto: true })]);
  },
};

const ligado = () => process.env.FABRICA_AUTOPILOTO !== '0';
const limiteDia = () => {
  const n = Number(process.env.FABRICA_AUTOPILOTO_VIDEOS_DIA ?? 1);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 20) : 1;
};

/** Memória da volta: tentativas, esperas e avisos já dados (some ao reiniciar). */
export class Memoria {
  tentativas = new Map<string, number>();
  esperaAte = new Map<string, number>();
  pulados = new Set<string>();
  avisados = new Set<string>();
  ultimoPedido = new Map<string, number>();
}

async function lerCanal(canalId: string) {
  const { rows: vz } = await pool.query(`SELECT 1 FROM voice_profiles WHERE channel_id = $1`, [canalId]);
  const { rows: videos } = await pool.query<VideoInfo>(
    `SELECT v.id, v.state AS estado,
            (SELECT status FROM producoes WHERE video_id = v.id ORDER BY created_at DESC LIMIT 1) AS producao,
            (SELECT count(*)::int FROM producoes WHERE video_id = v.id AND status = 'failed') AS "producoesFalhas"
       FROM videos v WHERE v.channel_id = $1 AND v.state = ANY($2::text[])
      ORDER BY v.created_at, v.id`, [canalId, [...EM_ANDAMENTO]]);
  const { rows: hoje } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM videos WHERE channel_id = $1 AND created_at > now() - interval '24 hours'`, [canalId]);
  return { temVoz: Boolean(vz[0]), videos, criadosHoje: hoje[0]?.n ?? 0 };
}

/** Uma volta num canal. Devolve o passo decidido (para log e testes). */
export async function voltaCanal(canalId: string, mem: Memoria, acoes: Acoes = acoesPadrao, agora = Date.now()): Promise<Passo> {
  const estado = await lerCanal(canalId);
  const passo = decidir({ ...estado, limiteDia: limiteDia(), pulados: mem.pulados });
  const chave = 'videoId' in passo ? passo.videoId : canalId;
  if ((mem.esperaAte.get(chave) ?? 0) > agora) return { tipo: 'nada', motivo: 'esperando para tentar de novo' };

  const falhou = async (e: unknown, oque: string) => {
    const n = (mem.tentativas.get(chave) ?? 0) + 1;
    mem.tentativas.set(chave, n);
    mem.esperaAte.set(chave, agora + ESPERA_ERRO_MS * n);
    console.error(`[autopiloto] ${oque} (${chave.slice(0, 8)}), tentativa ${n}: ${(e as Error).message}`);
    if (n >= MAX_TENTATIVAS && 'videoId' in passo) {
      mem.pulados.add(passo.videoId);
      await acoes.avisar(canalId, `Parei de tentar ${oque} num vídeo depois de ${n} erros: ${(e as Error).message.slice(0, 200)}. Ele ficou no painel de produção para você ver.`).catch(() => {});
    }
  };

  try {
    switch (passo.tipo) {
      case 'roteiro': await acoes.roteiro(passo.videoId); break;
      case 'produzir':
        await acoes.produzir(passo.videoId);
        mem.esperaAte.set(passo.videoId, agora + 5 * 60_000); // dá tempo da produção andar antes de olhar de novo
        break;
      case 'auditar':
        mem.pulados.add(passo.videoId); // audita uma vez; reprovado fica em "revisao"/"auditoria" para você
        await acoes.auditar(passo.videoId);
        break;
      case 'nova_ideia': {
        const r = await acoes.ideiaParaVideo(canalId);
        if (r === 'sem_ideias' && (mem.ultimoPedido.get(canalId) ?? 0) + ESPERA_PAUTEIRO_MS < agora) {
          mem.ultimoPedido.set(canalId, agora);
          await acoes.pedirIdeias(canalId);
        }
        break;
      }
      case 'esperar':
        if (passo.motivo === 'produção falhou demais' && !mem.avisados.has(passo.videoId)) {
          mem.avisados.add(passo.videoId);
          mem.pulados.add(passo.videoId);
          await acoes.avisar(canalId, 'A produção de um vídeo falhou 3 vezes. Deixei ele no painel de produção (veja o erro lá) e sigo para o próximo.');
        }
        break;
      case 'nada':
        if (passo.motivo === 'canal sem voz' && !mem.avisados.has(`voz:${canalId}`)) {
          mem.avisados.add(`voz:${canalId}`);
          await acoes.avisar(canalId, 'O piloto automático está esperando a voz do canal. No cartão do canal, toque em "voz" e cole o ID da voz do ElevenLabs.');
        }
        break;
    }
    mem.tentativas.delete(chave);
  } catch (e) {
    await falhou(e, passo.tipo === 'nova_ideia' ? 'criar o próximo vídeo' : passo.tipo);
  }
  return passo;
}

let rodando = false;

/** Uma volta em todos os canais, com trava para não rodar em dois processos ao mesmo tempo. */
export async function volta(mem: Memoria, acoes: Acoes = acoesPadrao): Promise<void> {
  if (rodando || !ligado()) return;
  rodando = true;
  const c = await pool.connect();
  try {
    const { rows } = await c.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1, $2) AS ok`, [NS, LOCK_KEY]);
    if (!rows[0]?.ok) return;
    try {
      const { rows: canais } = await pool.query<{ id: string }>(`SELECT id FROM channels WHERE active ORDER BY created_at`);
      for (const canal of canais) await voltaCanal(canal.id, mem, acoes).catch((e: unknown) => console.error(`[autopiloto] canal ${canal.id.slice(0, 8)}: ${(e as Error).message}`));
    } finally {
      await c.query(`SELECT pg_advisory_unlock($1, $2)`, [NS, LOCK_KEY]).catch(() => {});
    }
  } finally {
    c.release();
    rodando = false;
  }
}

/** Liga o piloto. Devolve a função que desliga. */
export function iniciarAutopiloto(): () => void {
  const mem = new Memoria();
  const rodar = () => void volta(mem).catch((e: unknown) => console.error(`[autopiloto] ${(e as Error).message}`));
  const primeira = setTimeout(rodar, PRIMEIRA_MS);
  const timer = setInterval(rodar, VOLTA_MS);
  primeira.unref();
  timer.unref();
  return () => { clearTimeout(primeira); clearInterval(timer); };
}
