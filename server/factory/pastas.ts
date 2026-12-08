// ============================================================
// server/factory/pastas.ts — liga o trabalho dos agentes (banco) às Pastas do painel (disco)
//
// - cada canal do painel tem a sua pasta fixa: canais/<canal>/_canal/{modelagem,perfil,banner,titulos-e-capas,referencias,voz}
// - cada vídeo tem a sua pasta com uma subpasta por agente (01-pauteiro ... 07-publicador)
// - nunca derruba o trabalho: se a pasta falhar, o agente segue e o erro vai para o log
// ============================================================
import { pool } from './db.ts';
import { FactoryStore, type AreaPasta } from './store.ts';

let loja: FactoryStore | null | undefined;

/** A mesma raiz das Pastas do servidor (FABRICA_DATA_DIR, ou /data na Railway). */
export function lojaDasPastas(): FactoryStore | null {
  if (loja !== undefined) return loja;
  const raiz = process.env.FABRICA_DATA_DIR || (process.env.AGENT_OFFICE_ALLOW_REMOTE === '1' ? '/data' : '');
  try {
    loja = raiz ? new FactoryStore(raiz) : null;
  } catch (e) {
    console.error(`[pastas] não consegui abrir ${raiz}: ${(e as Error).message}`);
    loja = null;
  }
  return loja;
}

/** Só para testes. */
export const trocarLoja = (l: FactoryStore | null | undefined) => { loja = l; };

/** Pasta do canal (cria na primeira vez, já com as subpastas fixas). */
export async function pastaDoCanal(canalId: string): Promise<string | null> {
  const l = lojaDasPastas();
  if (!l) return null;
  const todos = l.listChannels();
  const ja = todos.find((c) => c.painelId === canalId);
  if (ja) return ja.id;
  const { rows } = await pool.query<{ name: string; niche: string | null; minutos: number | null; idioma: string | null; formato: string | null; ref_canais: string | null; ref_thumbs: string | null; ideia_edicao: string | null; do_zero: boolean }>(
    `SELECT name, niche, minutos::float8 AS minutos, idioma, formato, ref_canais, ref_thumbs, ideia_edicao, do_zero FROM channels WHERE id = $1`, [canalId]);
  const c = rows[0];
  if (!c) return null;
  const mesmoNome = todos.find((x) => !x.painelId && x.name.toLowerCase() === c.name.toLowerCase());
  if (mesmoNome) return l.updateChannel(mesmoNome.id, { painelId: canalId }).id;
  return l.createChannel({
    name: c.name, origin: c.do_zero ? 'novo' : 'importado', niche: c.niche ?? '', language: c.idioma ?? 'Português',
    format: c.formato === 'shorts' || c.formato === 'ambos' ? c.formato : 'longo',
    referenceChannels: c.ref_canais ?? '', referenceThumbs: c.ref_thumbs ?? '', editingIdea: c.ideia_edicao ?? '',
    painelId: canalId, ...(c.minutos ? { minutos: c.minutos } : {}),
  }).id;
}

/** Guarda um arquivo na pasta fixa do canal. Devolve o nome salvo (ou null). */
export async function salvarNoCanal(canalId: string, pasta: AreaPasta, nome: string, dados: Buffer | string): Promise<string | null> {
  try {
    const c = await pastaDoCanal(canalId);
    if (!c) return null;
    return lojaDasPastas()!.writeAreaFile(c, pasta, nome, Buffer.isBuffer(dados) ? dados : Buffer.from(dados, 'utf8')).name;
  } catch (e) {
    console.error(`[pastas] canal ${canalId.slice(0, 8)}/${pasta}/${nome}: ${(e as Error).message}`);
    return null;
  }
}

/** Pasta do vídeo (o Mordomo cria a pasta e as subpastas dos agentes na primeira vez). */
export async function pastaDoVideo(videoId: string): Promise<{ canal: string; video: string } | null> {
  const l = lojaDasPastas();
  if (!l) return null;
  const { rows } = await pool.query<{ channel_id: string; title: string; pasta: string | null }>(`SELECT channel_id, title, pasta FROM videos WHERE id = $1`, [videoId]);
  const v = rows[0];
  if (!v) return null;
  const canal = await pastaDoCanal(v.channel_id);
  if (!canal) return null;
  if (v.pasta) {
    try { l.getVideo(canal, v.pasta); return { canal, video: v.pasta }; } catch { /* sumiu: cria de novo */ }
  }
  const m = l.createVideo(canal, v.title);
  await pool.query(`UPDATE videos SET pasta = $2 WHERE id = $1`, [videoId, m.id]);
  return { canal, video: m.id };
}

type AgentePasta = 'pauteiro' | 'roteirista' | 'narrador' | 'designer' | 'editor' | 'auditor' | 'publicador';
type Status = 'pendente' | 'trabalhando' | 'revisao' | 'aprovado' | 'devolvido';

/** Guarda um arquivo na pasta do agente dentro da pasta do vídeo (e, se vier, marca a etapa). */
export async function salvarNoVideo(videoId: string, agente: AgentePasta, nome: string, dados: Buffer | string, status?: Status, nota?: string): Promise<void> {
  try {
    const p = await pastaDoVideo(videoId);
    if (!p) return;
    const l = lojaDasPastas()!;
    l.writeFile(agente, p.canal, p.video, nome, Buffer.isBuffer(dados) ? dados : Buffer.from(dados, 'utf8'));
    if (status) l.setStage(agente, p.canal, p.video, status, nota);
  } catch (e) {
    console.error(`[pastas] vídeo ${videoId.slice(0, 8)}/${agente}/${nome}: ${(e as Error).message}`);
  }
}

export async function etapaNoVideo(videoId: string, agente: AgentePasta, status: Status, nota?: string): Promise<void> {
  try {
    const p = await pastaDoVideo(videoId);
    if (p) lojaDasPastas()!.setStage(agente, p.canal, p.video, status, nota);
  } catch (e) {
    console.error(`[pastas] etapa ${videoId.slice(0, 8)}/${agente}: ${(e as Error).message}`);
  }
}
