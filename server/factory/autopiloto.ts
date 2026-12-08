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
import { chegarEquipe } from '../presenca.ts';

const NS = 4711;
const LOCK_KEY = 90_210;
const VOLTA_MS = 60_000;
const PRIMEIRA_MS = 20_000;
const MAX_TENTATIVAS = 3;
const ESPERA_ERRO_MS = 10 * 60_000;
const ESPERA_PAUTEIRO_MS = 6 * 3600_000; // depois de um lote de ideias entregue
const ESPERA_PAUTEIRO_FALHOU_MS = 10 * 60_000; // pedido que não trouxe ideias (IA fora, sem crédito)
const ESPERA_DESIGNER_MS = 30 * 60_000;

/** Estados em que o vídeo ainda está andando na esteira (o piloto cuida dele). */
export const EM_ANDAMENTO = ['pauta', 'roteiro', 'assets', 'render', 'auditoria'] as const;

export interface VideoInfo {
  id: string;
  estado: string;
  producao: 'running' | 'done' | 'failed' | null;
  producoesFalhas: number;
  /** Só para vídeos em "roteiro": em que pé está a revisão do Auditor. */
  roteiro?: 'escrever' | 'revisar' | 'corrigir' | 'aprovado' | 'parado';
}

export type Passo =
  | { tipo: 'roteiro'; videoId: string }
  | { tipo: 'revisar_roteiro'; videoId: string }
  | { tipo: 'corrigir_roteiro'; videoId: string }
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
    // o roteiro só segue para a produção depois que o Auditor aprova
    if (v.estado === 'roteiro' && v.roteiro && v.roteiro !== 'aprovado') {
      if (v.roteiro === 'escrever') return { tipo: 'roteiro', videoId: v.id };
      if (v.roteiro === 'revisar') return { tipo: 'revisar_roteiro', videoId: v.id };
      if (v.roteiro === 'corrigir') return { tipo: 'corrigir_roteiro', videoId: v.id };
      return { tipo: 'esperar', videoId: v.id, motivo: 'roteiro parado no Auditor' };
    }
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
  revisarRoteiro: (videoId: string) => Promise<unknown>;
  corrigirRoteiro: (videoId: string) => Promise<unknown>;
  avisarRoteiroParado: (videoId: string) => Promise<unknown>;
  situacaoRoteiro: (videoId: string) => Promise<NonNullable<VideoInfo['roteiro']>>;
  /** Modelagem: 'falta' (sem DNA), 'pronto', ou 'trabalhando'. */
  dna: (canalId: string) => Promise<'falta' | 'pronto' | 'trabalhando'>;
  /** DNA mais velho que 7 dias (a Modelagem atualiza os campeões). */
  dnaVelho: (canalId: string) => Promise<boolean>;
  modelar: (canalId: string) => Promise<unknown>;
  /** Canal sem voz, com estilo de voz escolhido e sem amostras ainda. */
  precisaAmostrasVoz: (canalId: string) => Promise<boolean>;
  gerarAmostrasVoz: (canalId: string) => Promise<unknown>;
  /** Último lote de ideias entregue (ms) ou null. */
  ultimoLoteIdeias: (canalId: string) => Promise<number | null>;
  produzir: (videoId: string) => Promise<unknown>;
  auditar: (videoId: string) => Promise<unknown>;
  ideiaParaVideo: (canalId: string) => Promise<'criou' | 'esperando_voce' | 'sem_ideias'>;
  pedirIdeias: (canalId: string) => Promise<unknown>;
  avisar: (canalId: string, texto: string) => Promise<unknown>;
  /** Ideias esperando você (propostas) ou já aprovadas e ainda não viraram vídeo. */
  ideiasPendentes: (canalId: string) => Promise<number>;
  /** O Pauteiro recebeu um pedido há pouco (ex.: o da criação do canal) e ainda pode estar trabalhando. */
  pedidoRecente: (canalId: string) => Promise<boolean>;
  temIa: () => Promise<boolean>;
  temImagem: () => Promise<boolean>;
  /** Canal criado do zero que ainda não tem foto de perfil e banner. */
  precisaIdentidade: (canalId: string) => Promise<boolean>;
  criarIdentidade: (canalId: string) => Promise<unknown>;
}

const acoesPadrao: Acoes = {
  roteiro: async (videoId) => (await import('./roteiro.ts')).escreverRoteiroCompleto(videoId),
  revisarRoteiro: async (videoId) => (await import('./roteiro.ts')).revisarRoteiro(videoId),
  corrigirRoteiro: async (videoId) => (await import('./roteiro.ts')).corrigirRoteiro(videoId),
  avisarRoteiroParado: async (videoId) => (await import('./roteiro.ts')).avisarRoteiroParado(videoId),
  situacaoRoteiro: async (videoId) => (await import('./roteiro.ts')).situacaoRoteiro(videoId),
  dna: async (canalId) => {
    const { estadoModelagem } = await import('./modelagem.ts');
    if (estadoModelagem(canalId)?.estado === 'trabalhando') return 'trabalhando';
    const { rows } = await pool.query(`SELECT 1 FROM channel_dna WHERE channel_id = $1 LIMIT 1`, [canalId]);
    return rows[0] ? 'pronto' : 'falta';
  },
  dnaVelho: async (canalId) => {
    const { rows } = await pool.query(`SELECT 1 FROM channel_dna WHERE channel_id = $1 GROUP BY channel_id HAVING max(created_at) < now() - interval '7 days'`, [canalId]);
    return Boolean(rows[0]);
  },
  modelar: async (canalId) => { void (await import('./modelagem.ts')).iniciarModelagem(canalId); },
  precisaAmostrasVoz: async (canalId) => {
    const { rows } = await pool.query(
      `SELECT 1 FROM channels c WHERE c.id = $1 AND coalesce(c.voz_estilo, '') <> '' AND jsonb_array_length(c.voz_amostras) = 0
          AND NOT EXISTS (SELECT 1 FROM voice_profiles v WHERE v.channel_id = c.id)`, [canalId]);
    return Boolean(rows[0]);
  },
  gerarAmostrasVoz: async (canalId) => (await import('./voz-amostras.ts')).gerarAmostras(canalId),
  ultimoLoteIdeias: async (canalId) => {
    const { rows } = await pool.query<{ t: Date | null }>(`SELECT max(created_at) AS t FROM video_ideas WHERE channel_id = $1 AND source_url IS NULL`, [canalId]);
    return rows[0]?.t ? rows[0].t.getTime() : null;
  },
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
  ideiasPendentes: async (canalId) => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM video_ideas WHERE channel_id = $1 AND status IN ('proposta','aprovada')`, [canalId]);
    return rows[0]?.n ?? 0;
  },
  pedidoRecente: async (canalId) => {
    const { rows } = await pool.query(
      `SELECT 1 FROM chat_messages WHERE channel_id = $1 AND agent = 'pauteiro' AND role = 'voce' AND created_at > now() - interval '3 minutes' LIMIT 1`, [canalId]);
    return Boolean(rows[0]);
  },
  temIa: async () => Boolean(await (await import('./llm.ts')).provedor()),
  temImagem: async () => (await import('./servicos.ts')).temImagem(),
  precisaIdentidade: async (canalId) => {
    const { rows } = await pool.query(
      `SELECT 1 FROM channels c WHERE c.id = $1 AND c.do_zero AND NOT EXISTS (SELECT 1 FROM channel_branding b WHERE b.channel_id = c.id)`, [canalId]);
    return Boolean(rows[0]);
  },
  criarIdentidade: async (canalId) => {
    const { estadoDe, iniciarIdentidade } = await import('./identidade.ts');
    if (estadoDe(canalId)?.estado === 'gerando') return;
    await iniciarIdentidade(canalId);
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
  proximoPedido = new Map<string, number>();
  proximoDesigner = new Map<string, number>();
  proximaModelagem = new Map<string, number>();
  proximaVoz = new Map<string, number>();
}

/* --------------------------------- horários -------------------------------- */
// O escritório segue o horário de Brasília. Quem entra quando:
// - Modelagem: assim que o canal nasce; depois, toda segunda às 3h, atualiza os campeões do canal de referência
// - Designer (perfil e banner) e Mordomo (amostras de voz): logo depois do DNA pronto
// - Pauteiro: o primeiro lote sai assim que o DNA fica pronto; depois, um lote por dia às 8h se não houver ideia esperando você
// - Roteirista, Auditor, Narrador, Designer (cenas e capa) e Editor: o dia todo, um vídeo de cada vez por canal
export const FUSO = 'America/Sao_Paulo';
export const horaPauteiro = () => Math.max(0, Math.min(23, Number(process.env.FABRICA_HORA_PAUTEIRO ?? 8)));
export function horaLocal(agora: number): { hora: number; dia: string; semana: number } {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short' }).formatToParts(new Date(agora));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return { hora: Number(g('hour')) % 24, dia: `${g('year')}-${g('month')}-${g('day')}`, semana: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday')) };
}

/** Modelagem: faz o DNA quando falta; toda segunda de madrugada atualiza. Devolve se o DNA já está pronto. */
export async function garantirModelagem(canalId: string, mem: Memoria, acoes: Acoes, agora = Date.now()): Promise<'pronto' | 'trabalhando' | 'sem_ia' | 'falhou'> {
  const estado = await acoes.dna(canalId);
  if (estado === 'trabalhando') return 'trabalhando';
  if ((mem.proximaModelagem.get(canalId) ?? 0) > agora) return estado === 'pronto' ? 'pronto' : 'falhou';
  if (estado === 'pronto') {
    const h = horaLocal(agora);
    if (h.semana === 1 && h.hora >= 3 && h.hora < 6 && (await acoes.dnaVelho(canalId))) {
      mem.proximaModelagem.set(canalId, agora + 6 * 3600_000);
      await acoes.modelar(canalId);
    }
    return 'pronto';
  }
  if (!(await acoes.temIa())) return 'sem_ia';
  mem.proximaModelagem.set(canalId, agora + ESPERA_DESIGNER_MS);
  await acoes.modelar(canalId);
  return 'trabalhando';
}

/** Mordomo: amostras de voz no estilo que você escolheu, quando o canal ainda não tem voz. */
export async function garantirAmostrasVoz(canalId: string, mem: Memoria, acoes: Acoes, agora = Date.now()): Promise<boolean> {
  if ((mem.proximaVoz.get(canalId) ?? 0) > agora) return false;
  if (!(await acoes.precisaAmostrasVoz(canalId))) return false;
  mem.proximaVoz.set(canalId, agora + 60 * 60_000);
  await acoes.gerarAmostrasVoz(canalId).catch(async (e: unknown) => {
    if (!mem.avisados.has(`vozam:${canalId}`)) {
      mem.avisados.add(`vozam:${canalId}`);
      await acoes.avisar(canalId, `Não consegui gerar as amostras de voz: ${(e as Error).message.slice(0, 200)}. Tento de novo em 1 hora.`).catch(() => {});
    }
  });
  return true;
}

/**
 * O Pauteiro manda ideias sozinho: sempre que o canal não tem ideia esperando você nem aprovada,
 * ele pede um lote (com ou sem voz no canal). Sem IA ligada, avisa uma vez no chat e tenta de novo
 * assim que uma API aparecer (sem reiniciar o servidor). Pedido que não trouxe ideias tenta de novo
 * em 10 min; lote entregue e todo descartado, em 6 h.
 */
export async function garantirIdeias(canalId: string, mem: Memoria, acoes: Acoes, agora = Date.now()): Promise<'pediu' | 'tem_ideias' | 'sem_ia' | 'esperando'> {
  if ((await acoes.ideiasPendentes(canalId)) > 0) return 'tem_ideias';
  if ((mem.proximoPedido.get(canalId) ?? 0) > agora) return 'esperando';
  // depois do primeiro lote, o Pauteiro entra uma vez por dia (FABRICA_HORA_PAUTEIRO, padrão 8h de Brasília)
  const ultimo = await acoes.ultimoLoteIdeias(canalId);
  if (ultimo !== null) {
    const h = horaLocal(agora);
    if (h.hora < horaPauteiro() || horaLocal(ultimo).dia === h.dia) return 'esperando';
  }
  if (await acoes.pedidoRecente(canalId)) return 'esperando';
  if (!(await acoes.temIa())) {
    if (!mem.avisados.has(`ia:${canalId}`)) {
      mem.avisados.add(`ia:${canalId}`);
      await acoes.avisar(canalId, 'O Pauteiro está pronto para mandar ideias, mas ainda não há nenhuma API de IA ligada. Cadastre uma em "APIs de IA dos agentes" (barra lateral) ou ponha a GEMINI_API_KEY na Railway: assim que ela aparecer, ele começa sozinho.').catch(() => {});
    }
    return 'sem_ia';
  }
  mem.avisados.delete(`ia:${canalId}`);
  mem.ultimoPedido.set(canalId, agora);
  mem.proximoPedido.set(canalId, agora + ESPERA_PAUTEIRO_FALHOU_MS);
  await acoes.pedirIdeias(canalId);
  if ((await acoes.ideiasPendentes(canalId)) > 0) {
    mem.proximoPedido.set(canalId, agora + ESPERA_PAUTEIRO_MS);
    console.log(`[autopiloto] Pauteiro mandou ideias no canal ${canalId.slice(0, 8)}`);
  } else {
    console.error(`[autopiloto] Pauteiro não conseguiu ideias no canal ${canalId.slice(0, 8)}; tenta de novo em 10 min`);
  }
  return 'pediu';
}

/** O Designer faz foto de perfil e banner do canal novo assim que houver API de imagem. */
export async function garantirIdentidade(canalId: string, mem: Memoria, acoes: Acoes, agora = Date.now()): Promise<boolean> {
  if ((mem.proximoDesigner.get(canalId) ?? 0) > agora) return false;
  if (!(await acoes.precisaIdentidade(canalId)) || !(await acoes.temImagem())) return false;
  mem.proximoDesigner.set(canalId, agora + ESPERA_DESIGNER_MS);
  await acoes.criarIdentidade(canalId);
  return true;
}

async function lerCanal(canalId: string, acoes: Acoes) {
  const { rows: vz } = await pool.query(`SELECT 1 FROM voice_profiles WHERE channel_id = $1`, [canalId]);
  const { rows: videos } = await pool.query<VideoInfo>(
    `SELECT v.id, v.state AS estado,
            (SELECT status FROM producoes WHERE video_id = v.id ORDER BY created_at DESC LIMIT 1) AS producao,
            (SELECT count(*)::int FROM producoes WHERE video_id = v.id AND status = 'failed') AS "producoesFalhas"
       FROM videos v WHERE v.channel_id = $1 AND v.state = ANY($2::text[])
      ORDER BY v.created_at, v.id`, [canalId, [...EM_ANDAMENTO]]);
  const { rows: hoje } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM videos WHERE channel_id = $1 AND created_at > now() - interval '24 hours'`, [canalId]);
  for (const v of videos) if (v.estado === 'roteiro') v.roteiro = await acoes.situacaoRoteiro(v.id);
  return { temVoz: Boolean(vz[0]), videos, criadosHoje: hoje[0]?.n ?? 0 };
}

/** Uma volta num canal. Devolve o passo decidido (para log e testes). */
export async function voltaCanal(canalId: string, mem: Memoria, acoes: Acoes = acoesPadrao, agora = Date.now()): Promise<Passo> {
  const log = (quem: string) => (e: unknown) => { console.error(`[autopiloto] ${quem} (${canalId.slice(0, 8)}): ${(e as Error).message}`); return 'falhou' as const; };
  // 1. Modelagem primeiro: sem DNA, ninguém começa (se ela falhar, os outros seguem com o nicho)
  const dna = await garantirModelagem(canalId, mem, acoes, agora).catch(log('modelagem'));
  if (dna === 'trabalhando') return { tipo: 'nada', motivo: 'Modelagem fazendo o DNA do canal' };
  // 2. Designer (perfil e banner) e Mordomo (amostras de voz)
  await garantirIdentidade(canalId, mem, acoes, agora).catch(log('designer'));
  await garantirAmostrasVoz(canalId, mem, acoes, agora).catch(log('mordomo'));
  // 3. Pauteiro
  await garantirIdeias(canalId, mem, acoes, agora).catch(log('pauteiro'));
  const estado = await lerCanal(canalId, acoes);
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
      case 'revisar_roteiro': await acoes.revisarRoteiro(passo.videoId); break;
      case 'corrigir_roteiro': await acoes.corrigirRoteiro(passo.videoId); break;
      case 'produzir':
        await acoes.produzir(passo.videoId);
        mem.esperaAte.set(passo.videoId, agora + 5 * 60_000); // dá tempo da produção andar antes de olhar de novo
        break;
      case 'auditar':
        mem.pulados.add(passo.videoId); // audita uma vez; reprovado fica em "revisao"/"auditoria" para você
        await acoes.auditar(passo.videoId);
        break;
      case 'nova_ideia': {
        await acoes.ideiaParaVideo(canalId); // sem ideia aprovada: espera você aprovar (o Pauteiro já cuidou de mandar)
        break;
      }
      case 'esperar':
        if (passo.motivo === 'roteiro parado no Auditor' && !mem.avisados.has(`rot:${passo.videoId}`)) {
          mem.avisados.add(`rot:${passo.videoId}`);
          mem.pulados.add(passo.videoId);
          await acoes.avisarRoteiroParado(passo.videoId);
        }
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
      const { rows: canais } = await pool.query<{ id: string; name: string }>(`SELECT id, name FROM channels WHERE active ORDER BY created_at`);
      // a equipe de cada canal fica no escritório (depois de um deploy, volta sozinha)
      for (const canal of canais) chegarEquipe(canal.name);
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
  void (async () => {
    const { ias } = await import('./llm.ts');
    const { fontesDeImagem, fontesDeVoz } = await import('./servicos.ts');
    const nomes = (l: { nome: string }[]) => (l.length ? l.map((x) => x.nome).join(' → ') : 'NENHUMA');
    console.log(`[autopiloto] ligado. Texto: ${nomes(await ias())} | Imagens: ${nomes(await fontesDeImagem())} | Narração: ${nomes(await fontesDeVoz())}`);
  })().catch(() => {});
  const rodar = () => void volta(mem).catch((e: unknown) => console.error(`[autopiloto] ${(e as Error).message}`));
  const primeira = setTimeout(rodar, PRIMEIRA_MS);
  const timer = setInterval(rodar, VOLTA_MS);
  primeira.unref();
  timer.unref();
  return () => { clearTimeout(primeira); clearInterval(timer); };
}
