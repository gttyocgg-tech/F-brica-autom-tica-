// ============================================================
// server/factory/agentes.ts — conversa com os agentes, ideias do Pauteiro e roteiro do Roteirista
//
// - uma conversa por canal e por agente (tabela chat_messages), sem misturar
// - Pauteiro: toda mensagem devolve 10 ideias novas (video_ideas); o usuário aprova, descarta, pede mais ou manda criar
// - link do YouTube em qualquer conversa vira uma ideia já aprovada (título pelo oEmbed, ou o que o usuário escrever)
// - criar = vídeo em "pauta" (com a fonte), pronto para o Roteirista escrever o roteiro
// ============================================================
import { trabalhando } from '../presenca.ts';
import { pool, tx } from './db.ts';
import { llm as llmPadrao, lerJson, LlmError, type Llm, type Msg } from './llm.ts';
import { templatePadrao } from './painel.ts';
import { DIRETRIZES_YOUTUBE } from './fatos.ts';

export const AGENTES = ['modelagem', 'designer', 'pauteiro', 'roteirista', 'narrador', 'editor', 'auditor', 'publicador', 'mordomo'] as const;
export type Agente = (typeof AGENTES)[number];
export const ehAgente = (x: unknown): x is Agente => typeof x === 'string' && (AGENTES as readonly string[]).includes(x);

export class AgenteError extends Error {
  constructor(public status: number, public code: string, msg: string) { super(msg); }
}

const PERSONAS: Record<Agente, string> = {
  modelagem: 'Modelagem: desmonta o canal de referência (títulos, capas, cenas, personagens, edição, som e roteiro) e entrega o DNA do canal para todos os agentes.',
  designer: 'Designer: cuida de capas, banners e imagens dos vídeos (licença das imagens, estilo visual do canal).',
  pauteiro: 'Pauteiro: pesquisa nicho e propõe ideias de vídeo.',
  roteirista: 'Roteirista: escreve roteiros narrados (gancho, desenvolvimento, fontes) e corrige pontos do Auditor.',
  narrador: 'Narrador: cuida da narração (voz, pronúncia, pausas).',
  editor: 'Editor: monta as cenas, o ritmo e o render do vídeo.',
  auditor: 'Auditor: confere roteiro, narração, edição, capa e as diretrizes do YouTube antes de aprovar.',
  publicador: 'Publicador: título, descrição, capa e programação da postagem no YouTube.',
  mordomo: 'Mordomo: organiza as pastas dos vídeos e repassa recados para os outros agentes.',
};

const sistemaBase = (agente: Agente, canal: string) =>
  `Você é o agente ${PERSONAS[agente]} Você trabalha numa fábrica semi-automática de vídeos para YouTube, no canal "${canal}". ` +
  'Converse em português do Brasil, de forma curta, simples e direta (quem fala com você não é técnico). ' +
  'Não invente que fez algo que você não tem como fazer: se o pedido exige uma ação do painel (produzir, aprovar, publicar), diga qual botão usar. ' +
  'Nunca peça nem repita senhas ou chaves.';

export type Titulador = (url: string) => Promise<string | null>;

/** Título de um vídeo do YouTube pelo oEmbed (não precisa de chave). */
export const tituloYoutube: Titulador = async (url) => {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { title?: string };
    return typeof j.title === 'string' ? j.title.trim().slice(0, 100) : null;
  } catch {
    return null;
  }
};

const RE_LINK = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/)|youtu\.be\/)[A-Za-z0-9_-]{6,}[^\s]*/gi;
export const linksDoTexto = (t: string): string[] => [...new Set(t.match(RE_LINK) ?? [])].slice(0, 10);

async function salvar(canalId: string, agente: Agente, role: 'voce' | 'agente', text: string, meta: Record<string, unknown> = {}) {
  const { rows } = await pool.query(
    `INSERT INTO chat_messages (channel_id, agent, role, text, meta) VALUES ($1,$2,$3,$4,$5) RETURNING id, role, text, meta, created_at AS "criadaEm"`,
    [canalId, agente, role, text, JSON.stringify(meta)]);
  return rows[0];
}

export async function canalExiste(canalId: string): Promise<{ nome: string }> {
  const { rows } = await pool.query<{ name: string }>(`SELECT name FROM channels WHERE id = $1 AND active`, [canalId]);
  if (!rows[0]) throw new AgenteError(404, 'NOT_FOUND', 'canal inexistente');
  return { nome: rows[0].name };
}

export async function conversa(canalId: string, agente: Agente) {
  await canalExiste(canalId);
  const { rows: mensagens } = await pool.query(
    `SELECT id, role, text, meta, created_at AS "criadaEm" FROM (
       SELECT * FROM chat_messages WHERE channel_id = $1 AND agent = $2 ORDER BY created_at DESC LIMIT 100) t ORDER BY created_at`, [canalId, agente]);
  const { rows: ideias } = await pool.query(
    `SELECT id, titulo, gancho, fonte, status, "videoId" FROM (
       SELECT id, title AS titulo, pitch AS gancho, source_url AS fonte, status, video_id AS "videoId", created_at
         FROM video_ideas WHERE channel_id = $1 AND status IN ('proposta','aprovada','criada')
        ORDER BY created_at DESC, id DESC LIMIT 60) t ORDER BY created_at, id`, [canalId]);
  return { mensagens, ideias };
}

async function historico(canalId: string, agente: Agente, limite: number): Promise<Msg[]> {
  const { rows } = await pool.query<{ role: string; text: string }>(
    `SELECT role, text FROM (SELECT * FROM chat_messages WHERE channel_id = $1 AND agent = $2 ORDER BY created_at DESC LIMIT $3) t ORDER BY created_at`,
    [canalId, agente, limite]);
  return rows.map((r) => ({ role: r.role === 'voce' ? 'user' : 'model', text: r.text }));
}

/** Link(s) viram ideias aprovadas. O texto que sobra depois de tirar o link, se tiver tamanho de título, é o título. */
async function ideiasDeLinks(canalId: string, texto: string, links: string[], titular: Titulador) {
  const resto = links.reduce((t, l) => t.replace(l, ' '), texto).replace(/\s+/g, ' ').trim();
  // "título: X" vale sempre; texto solto só conta como título se parece um (3 palavras ou mais): "achei esse" não é
  const explicito = /^t[ií]tulo\s*[:=-]\s*(.+)$/i.exec(resto)?.[1]?.trim();
  const solto = resto.split(' ').length >= 3 ? resto : null;
  const candidato = explicito || solto;
  const proprio = links.length === 1 && candidato && candidato.length >= 3 && candidato.length <= 100 ? candidato : null;
  const criadas: { id: string; titulo: string; fonte: string }[] = [];
  for (const url of links) {
    const titulo = proprio ?? (await titular(url)) ?? 'Vídeo a partir de um link';
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO video_ideas (channel_id, title, pitch, source_url, status) VALUES ($1,$2,$3,$4,'aprovada') RETURNING id`,
      [canalId, titulo, 'Veio de um link que você mandou.', url]);
    criadas.push({ id: rows[0].id, titulo, fonte: url });
  }
  return criadas;
}

interface IdeiaLlm { titulo?: unknown; gancho?: unknown; molde?: unknown; baseada_em?: unknown; por_que?: unknown }

/** O que está bombando agora: títulos novos do canal de referência e a busca do YouTube no tema. */
export type Pesquisa = (canalId: string, temas: string[]) => Promise<string>;
export const pesquisaPadrao: Pesquisa = async (canalId, temas) => {
  const yt = await import('./youtube-publico.ts');
  const { rows } = await pool.query<{ ref_canais: string | null }>(`SELECT ref_canais FROM channels WHERE id = $1`, [canalId]);
  const partes: string[] = [];
  for (const u of (rows[0]?.ref_canais ?? '').split(/[\n,;\s]+/).filter((x) => yt.linkDoCanal(x)).slice(0, 2)) {
    try {
      const c = await yt.lerCanalPublico(u);
      partes.push(`Últimos vídeos de "${c.nome}" (views, vezes a média):\n${yt.foraDaCurva(c.videos).slice(0, 15).map((v) => `- "${v.titulo}" — ${v.views ?? '?'} (${v.vezes}x)${v.quando ? `, ${v.quando}` : ''}`).join('\n')}`);
    } catch { /* sem a página do canal agora: segue com o DNA */ }
  }
  for (const t of temas.slice(0, 3)) {
    try {
      const vs = await yt.buscarNoYoutube(t);
      partes.push(`Busca do YouTube por "${t}" (o que aparece e quantas views):\n${vs.slice(0, 12).map((v) => `- "${v.titulo}" — ${v.views ?? '?'} views${v.quando ? `, ${v.quando}` : ''}`).join('\n')}`);
    } catch { /* busca fora do ar: segue */ }
  }
  return partes.join('\n\n');
};

async function gerarIdeias(canalId: string, canalNome: string, pedido: string, llm: Llm, pesquisa: Pesquisa) {
  const { dnaAtual, briefing } = await import('./dna.ts');
  const { rows: ja } = await pool.query<{ title: string; status: string }>(
    `SELECT title, status FROM video_ideas WHERE channel_id = $1 ORDER BY created_at DESC LIMIT 120`, [canalId]);
  const { rows: cn } = await pool.query<{ niche: string | null; minutos: number | null }>(`SELECT niche, minutos::float8 AS minutos FROM channels WHERE id = $1`, [canalId]);
  const evitar = ja.map((i) => `- ${i.title}${i.status === 'rejeitada' ? ' (o dono NÃO gostou: evite esse caminho)' : ''}`).join('\n') || '(nenhuma ainda)';
  const hist = await historico(canalId, 'pauteiro', 8);
  const dna = await dnaAtual(canalId);
  const temas = [cn[0]?.niche ?? '', ...(dna?.dna.titulos.formulas.slice(0, 2).map((f) => f.exemplo) ?? [])].filter(Boolean);
  const achados = await pesquisa(canalId, temas).catch(() => '');
  const minutos = cn[0]?.minutos ?? 10;
  const system =
    `${sistemaBase('pauteiro', canalNome)}\n\n` +
    'Você é um pauteiro de canal viral. Sua ideia só presta se ela tiver a MESMA fórmula dos vídeos que explodiram no canal de referência, com uma situação NOVA. ' +
    'Exemplo de como pensar: se o campeão é "Preso no Carro 306 por 100 dias", boas ideias trocam o lugar, a ameaça ou a virada mantendo o molde ("Preso num Elevador no Apocalipse Zumbi do Dia 1 ao Dia 100"); ideia genérica ("Como sobreviver a zumbis") é proibida.\n' +
    `Cada ideia: título no molde, até ${dna?.dna.titulos.tamanhoMedio ? Math.round(dna.dna.titulos.tamanhoMedio * 1.15) : 90} caracteres; gancho (o que o vídeo mostra e a virada que prende); qual molde usou; em qual vídeo campeão se baseou; por que vai viralizar agora. Vídeo de ${minutos < 1 ? `${Math.round(minutos * 60)} segundos (um vídeo curtíssimo: a ideia tem de caber num único momento forte)` : `${minutos} minutos`}.\n\n` +
    (dna ? `DNA DO CANAL (feito pela Modelagem):\n${briefing(dna.dna, 'pauteiro')}\n\n` : 'Ainda não há DNA do canal: use o nicho e a pesquisa abaixo e avise no comentário que as ideias melhoram quando a Modelagem terminar.\n\n') +
    (achados ? `PESQUISA DE AGORA NO YOUTUBE:\n${achados}\n\n` : '') +
    `Ideias que já foram propostas (não repita nem faça parecidas):\n${evitar}\n\n` +
    `Diretrizes do YouTube (ideia que precisa quebrar alguma é proibida; o título tem de ser honesto, o vídeo entrega o que promete):\n${DIRETRIZES_YOUTUBE}\n\n` +
    'Responda SOMENTE em JSON: {"comentario":"uma ou duas frases para o dono","ideias":[{"titulo":"","gancho":"","molde":"","baseada_em":"título do campeão","por_que":""}]}. Devolva 14 ideias.';
  const bruto = await llm(system, [...hist, { role: 'user', text: pedido }], { json: true });
  const j = lerJson(bruto) as { comentario?: unknown; ideias?: unknown };
  const vistos = new Set(ja.map((i) => i.title.toLowerCase()));
  const candidatas: { titulo: string; gancho: string; molde: string; base: string; porQue: string }[] = [];
  for (const i of (Array.isArray(j.ideias) ? j.ideias : []) as IdeiaLlm[]) {
    const titulo = typeof i.titulo === 'string' ? i.titulo.trim().slice(0, 100) : '';
    if (titulo.length < 3 || vistos.has(titulo.toLowerCase())) continue;
    vistos.add(titulo.toLowerCase());
    const s = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    candidatas.push({ titulo, gancho: s(i.gancho, 400), molde: s(i.molde, 120), base: s(i.baseada_em, 120), porQue: s(i.por_que, 300) });
  }
  // editor-chefe: nota de 0 a 10 para cada ideia contra o DNA; só passa o que é forte
  let notas = new Map<number, { nota: number; motivo: string }>();
  if (candidatas.length && dna) {
    try {
      const critica = lerJson(await llm(
        'Você é o editor-chefe de um canal viral. Dê nota de 0 a 10 para cada ideia: 10 = segue a fórmula dos campeões, tem situação nova e curiosa, título que dá vontade de clicar, não é genérica nem cópia. Nota 0 para ideia que quebra as diretrizes do YouTube ou título que engana. Seja duro.\n\nDIRETRIZES DO YOUTUBE:\n' + DIRETRIZES_YOUTUBE,
        [{ role: 'user', text: `Campeões do canal de referência e fórmulas:\n${briefing(dna.dna, 'pauteiro')}\n\nIdeias:\n${candidatas.map((c, n) => `${n}. "${c.titulo}" — ${c.gancho}`).join('\n')}\n\nResponda SOMENTE em JSON: {"notas":[{"indice":0,"nota":0,"motivo":"curto"}]}` }], { json: true })) as { notas?: { indice?: number; nota?: number; motivo?: string }[] };
      notas = new Map((critica.notas ?? []).filter((n) => typeof n.indice === 'number' && typeof n.nota === 'number').map((n) => [n.indice!, { nota: n.nota!, motivo: String(n.motivo ?? '').slice(0, 200) }]));
    } catch { /* sem crítica: segue com todas */ }
  }
  const ordenadas = candidatas.map((c, n) => ({ ...c, nota: notas.get(n)?.nota ?? null, motivo: notas.get(n)?.motivo ?? '' }))
    .filter((c) => c.nota === null || c.nota >= 7)
    .sort((a, b) => (b.nota ?? 0) - (a.nota ?? 0))
    .slice(0, 10);
  if (ordenadas.length < 3) throw new LlmError('FAILED', 'o Pauteiro não conseguiu ideias fortes desta vez; tento de novo');
  const ids: string[] = [];
  for (const n of ordenadas) {
    const pitch = [n.gancho, n.molde && `Molde: ${n.molde}`, n.base && `Baseada em: "${n.base}"`, n.porQue && `Por que viraliza: ${n.porQue}`, n.nota !== null && `Nota do editor-chefe: ${n.nota}/10`].filter(Boolean).join('\n');
    ids.push((await pool.query<{ id: string }>(`INSERT INTO video_ideas (channel_id, title, pitch) VALUES ($1,$2,$3) RETURNING id`, [canalId, n.titulo, pitch.slice(0, 1500)])).rows[0].id);
  }
  const comentario = typeof j.comentario === 'string' && j.comentario.trim() ? j.comentario.trim().slice(0, 400) : `Aqui estão ${ordenadas.length} ideias.`;
  return { comentario, ids };
}

export interface Deps { llm?: Llm; titular?: Titulador; pesquisa?: Pesquisa }

export async function enviar(canalId: string, agente: Agente, texto: string, deps: Deps = {}) {
  const llm = deps.llm ?? llmPadrao;
  const titular = deps.titular ?? tituloYoutube;
  const limpo = texto.trim();
  if (limpo.length < 1 || limpo.length > 4000) throw new AgenteError(422, 'INVALID', 'a mensagem precisa ter de 1 a 4000 caracteres');
  const canal = await canalExiste(canalId);

  const minha = await salvar(canalId, agente, 'voce', limpo);

  const links = linksDoTexto(limpo);
  if (links.length) {
    const criadas = await ideiasDeLinks(canalId, limpo, links, titular);
    const resp = await salvar(canalId, agente, 'agente',
      `Anotei ${criadas.length === 1 ? 'o vídeo' : `${criadas.length} vídeos`}: ${criadas.map((c) => `"${c.titulo}"`).join(', ')}. ` +
      'Já ficou aprovado na lista de ideias. É só tocar em "Criar vídeo".', { ideaIds: criadas.map((c) => c.id) });
    return { minha, resposta: resp };
  }

  try {
    if (agente === 'pauteiro') {
      const { comentario, ids } = await trabalhando('pauteiro', canal.nome, 'Buscando ideias de vídeo', () => gerarIdeias(canalId, canal.nome, limpo, llm, deps.pesquisa ?? pesquisaPadrao));
      const resp = await salvar(canalId, agente, 'agente', `${comentario}\n\nSão ${ids.length} ideias novas. Aprove as que gostar, descarte as outras, ou peça mais.`, { ideaIds: ids });
      return { minha, resposta: resp };
    }
    const hist = await historico(canalId, agente, 20);
    const texto2 = await trabalhando(agente, canal.nome, 'Respondendo no chat', () => llm(sistemaBase(agente, canal.nome), hist));
    return { minha, resposta: await salvar(canalId, agente, 'agente', texto2.slice(0, 6000)) };
  } catch (e) {
    if (e instanceof LlmError) {
      // a mensagem do usuário fica guardada; quem responde é o aviso de que não deu
      const aviso = e.code === 'UNAVAILABLE'
        ? 'Ainda não consigo responder: falta ligar a chave de IA no servidor (qualquer uma, ex.: GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, ou IA_1_URL + IA_1_KEY).'
        : `Não consegui responder agora (${e.message}). Tente de novo em instantes.`;
      return { minha, resposta: await salvar(canalId, agente, 'agente', aviso, { aviso: true }) };
    }
    throw e;
  }
}

export async function marcarIdeia(id: string, status: 'aprovada' | 'rejeitada') {
  const { rowCount } = await pool.query(`UPDATE video_ideas SET status = $2 WHERE id = $1 AND status IN ('proposta','aprovada','rejeitada')`, [id, status]);
  if (!rowCount) throw new AgenteError(404, 'NOT_FOUND', 'ideia inexistente ou já virou vídeo');
}

/** Cria vídeos em "pauta" a partir das ideias escolhidas (uma só vez cada). */
export async function criarVideosDeIdeias(canalId: string, ids: string[]) {
  if (!ids.length || ids.length > 30) throw new AgenteError(422, 'INVALID', 'escolha de 1 a 30 ideias');
  await canalExiste(canalId);
  const { rows: vp } = await pool.query<{ id: string }>(`SELECT id FROM voice_profiles WHERE channel_id = $1`, [canalId]);
  const tpl = await templatePadrao();
  const videos: { ideiaId: string; videoId: string; titulo: string }[] = [];
  await tx(async (c) => {
    const { rows: ideias } = await c.query<{ id: string; title: string; source_url: string | null }>(
      `SELECT id, title, source_url FROM video_ideas WHERE channel_id = $1 AND id = ANY($2::uuid[]) AND status IN ('proposta','aprovada') ORDER BY created_at, id FOR UPDATE`,
      [canalId, ids]);
    for (const i of ideias) {
      const v = await c.query<{ id: string }>(
        `INSERT INTO videos (channel_id, title, state, template_id, voice_profile_id, source_url) VALUES ($1,$2,'pauta',$3,$4,$5) RETURNING id`,
        [canalId, i.title, tpl.id, vp[0]?.id ?? null, i.source_url]);
      await c.query(`UPDATE video_ideas SET status = 'criada', video_id = $2 WHERE id = $1`, [i.id, v.rows[0].id]);
      videos.push({ ideiaId: i.id, videoId: v.rows[0].id, titulo: i.title });
    }
  });
  if (!videos.length) throw new AgenteError(409, 'CONFLICT', 'essas ideias já viraram vídeo ou não existem');
  return { criados: videos, semVoz: !vp[0] };
}

/** O Roteirista escreve o roteiro de um vídeo em "pauta"/"roteiro". Dura alguns segundos. */
export async function escreverRoteiro(videoId: string, deps: Deps = {}) {
  const llm = deps.llm ?? llmPadrao;
  const { rows } = await pool.query<{ title: string; state: string; source_url: string | null; canal: string; pitch: string | null }>(
    `SELECT v.title, v.state, v.source_url, c.name AS canal,
            (SELECT pitch FROM video_ideas WHERE video_id = v.id LIMIT 1) AS pitch
       FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = $1`, [videoId]);
  const v = rows[0];
  if (!v) throw new AgenteError(404, 'NOT_FOUND', 'video inexistente');
  if (!['pauta', 'roteiro'].includes(v.state)) throw new AgenteError(409, 'CONFLICT', `só dá para escrever o roteiro de um vídeo em "pauta" ou "roteiro" (está em "${v.state}")`);

  const system =
    `${sistemaBase('roteirista', v.canal)}\n\n` +
    'Escreva o roteiro COMPLETO para narração, de 1.200 a 1.600 palavras. Entregue só o texto que será falado, em parágrafos, sem títulos, sem marcações de cena, sem emojis e sem comentários seus. ' +
    'Comece com um gancho forte, desenvolva em ordem lógica e feche com uma conclusão. Não invente números, datas ou citações que você não tem certeza; prefira afirmações gerais e verificáveis.';
  const pedido = `Título do vídeo: ${v.title}\n${v.pitch ? `Ideia: ${v.pitch}\n` : ''}${v.source_url ? `Vídeo de referência (apenas inspiração, não copie): ${v.source_url}\n` : ''}Escreva o roteiro.`;
  let texto: string;
  try {
    texto = (await trabalhando('roteirista', v.canal, `Escrevendo: ${v.title}`, () => llm(system, [{ role: 'user', text: pedido }]))).trim();
  } catch (e) {
    if (e instanceof LlmError) throw new AgenteError(e.code === 'UNAVAILABLE' ? 503 : 502, e.code, e.message);
    throw e;
  }
  if (texto.length < 200) throw new AgenteError(502, 'FAILED', 'o modelo devolveu um roteiro curto demais; tente de novo');
  await tx(async (c) => {
    const n = await c.query<{ n: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM scripts WHERE video_id = $1`, [videoId]);
    await c.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,$2,$3)`, [videoId, n.rows[0].n, texto.slice(0, 60_000)]);
    await c.query(`UPDATE videos SET state = 'roteiro' WHERE id = $1 AND state = 'pauta'`, [videoId]);
  });
  return { chars: texto.length };
}
