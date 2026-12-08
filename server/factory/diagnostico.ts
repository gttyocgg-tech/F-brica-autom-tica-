// ============================================================
// server/factory/diagnostico.ts — "por que os agentes não trabalham?" em uma tela
//
// GET /api/painel/diagnostico (só administrador). Confere cada peça que a esteira precisa e diz, em
// português simples, o que falta e onde ligar. Nunca devolve o valor de chave nenhuma, só se existe.
// ============================================================
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pool } from './db.ts';
import { ias, SEM_IA } from './llm.ts';
import { fontesDeImagem, fontesDeVoz } from './servicos.ts';

export interface Item { id: string; nome: string; ok: boolean; detalhe: string }
export interface CanalDiag {
  id: string; nome: string; vozOk: boolean;
  ideias: { propostas: number; aprovadas: number; viraramVideo: number };
  videos: Record<string, number>;
  ultimoAviso: string | null;
}

const tem = (...nomes: string[]) => nomes.every((n) => Boolean(process.env[n]));

async function migracoes(): Promise<Item> {
  const nome = 'Tabelas do banco (migrações)';
  let arquivos: string[];
  try {
    arquivos = readdirSync(join(process.cwd(), 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  } catch {
    return { id: 'migracoes', nome, ok: true, detalhe: 'não deu para conferir a lista de migrações neste servidor' };
  }
  const { rows } = await pool.query<{ arquivo: string }>(`SELECT arquivo FROM schema_migrations`).catch(() => ({ rows: [] as { arquivo: string }[] }));
  const feitas = new Set(rows.map((r) => r.arquivo));
  const faltam = arquivos.filter((a) => !feitas.has(a));
  return faltam.length
    ? { id: 'migracoes', nome, ok: false, detalhe: `faltam ${faltam.length} migração(ões) (${faltam.slice(0, 3).join(', ')}${faltam.length > 3 ? '…' : ''}). Na Railway, o serviço do painel precisa do pré-deploy "node db/migrate.mjs"; depois faça um novo deploy.` }
    : { id: 'migracoes', nome, ok: true, detalhe: `${arquivos.length} migrações aplicadas` };
}

async function workers(): Promise<Item[]> {
  try {
    const { rows } = await pool.query<{ papel: string; vivos: number }>(
      `SELECT papel, count(*) FILTER (WHERE at > now() - interval '3 minutes')::int AS vivos FROM worker_heartbeats GROUP BY papel`);
    const vivos = Object.fromEntries(rows.map((r) => [r.papel, r.vivos]));
    return [
      { id: 'worker_render', nome: 'Montagem do vídeo (worker de render)', ok: (vivos.render ?? 0) > 0,
        detalhe: (vivos.render ?? 0) > 0 ? 'ligado' : 'desligado: sem ele os vídeos ficam parados em "Montando o vídeo". Na Railway, suba o serviço worker-render (Dockerfile.worker-render) com as mesmas variáveis do banco e do armazém.' },
      { id: 'worker_outbox', nome: 'Envio de eventos (worker de outbox)', ok: (vivos.outbox ?? 0) > 0,
        detalhe: (vivos.outbox ?? 0) > 0 ? 'ligado' : 'desligado: necessário para publicar no YouTube (serviço worker-outbox).' },
    ];
  } catch (e) {
    return [{ id: 'worker_render', nome: 'Montagem do vídeo (worker de render)', ok: false, detalhe: `não deu para conferir: ${(e as Error).message}` }];
  }
}

async function pausa(): Promise<Item> {
  const { rows } = await pool.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'kill_switch'`).catch(() => ({ rows: [] as { value: unknown }[] }));
  const on = rows[0]?.value === true || rows[0]?.value === 'true';
  return { id: 'pausa', nome: 'Botão de emergência (pausa geral)', ok: !on, detalhe: on ? 'LIGADO: a produção está pausada para todos os canais' : 'desligado (produção liberada)' };
}

async function canais(): Promise<CanalDiag[]> {
  const { rows } = await pool.query<{ id: string; nome: string; voz_ok: boolean }>(
    `SELECT c.id, c.name AS nome, EXISTS (SELECT 1 FROM voice_profiles vp WHERE vp.channel_id = c.id) AS voz_ok
       FROM channels c WHERE c.active ORDER BY c.created_at`);
  const out: CanalDiag[] = [];
  for (const c of rows) {
    const { rows: id } = await pool.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM video_ideas WHERE channel_id = $1 GROUP BY status`, [c.id]).catch(() => ({ rows: [] as { status: string; n: number }[] }));
    const ideias = Object.fromEntries(id.map((r) => [r.status, r.n]));
    const { rows: vs } = await pool.query<{ state: string; n: number }>(
      `SELECT state, count(*)::int AS n FROM videos WHERE channel_id = $1 GROUP BY state`, [c.id]);
    const { rows: av } = await pool.query<{ text: string }>(
      `SELECT text FROM chat_messages WHERE channel_id = $1 AND role = 'agente' AND (meta->>'aviso' = 'true' OR meta->>'autopiloto' = 'true')
        ORDER BY created_at DESC LIMIT 1`, [c.id]).catch(() => ({ rows: [] as { text: string }[] }));
    out.push({
      id: c.id, nome: c.nome, vozOk: c.voz_ok,
      ideias: { propostas: ideias.proposta ?? 0, aprovadas: ideias.aprovada ?? 0, viraramVideo: ideias.criada ?? 0 },
      videos: Object.fromEntries(vs.map((r) => [r.state, r.n])),
      ultimoAviso: av[0]?.text ?? null,
    });
  }
  return out;
}

export async function diagnostico(): Promise<{ itens: Item[]; canais: CanalDiag[] }> {
  const itens: Item[] = [];
  const db = await pool.query('SELECT 1').then(() => true).catch(() => false);
  itens.push({ id: 'db', nome: 'Banco de dados', ok: db, detalhe: db ? 'conectado' : 'sem conexão: confira a DATABASE_URL do serviço do painel na Railway' });
  if (!db) return { itens, canais: [] };

  itens.push(await migracoes());
  const lista = await ias();
  itens.push({ id: 'ia', nome: 'IA dos agentes (Pauteiro, Roteirista, Auditor)', ok: lista.length > 0,
    detalhe: lista.length
      ? `${lista.length} ligada(s), nesta ordem: ${lista.map((x) => x.nome).join(' → ')}${lista.length > 1 ? ' (se uma falhar, usa a próxima)' : ''}`
      : SEM_IA });
  const img = await fontesDeImagem();
  itens.push({ id: 'imagens', nome: 'Imagens (Designer)', ok: img.length > 0,
    detalhe: img.length
      ? `${img.length} API(s), nesta ordem: ${img.map((x) => x.nome).join(' → ')}${img.length > 1 ? ' (se uma falhar, usa a próxima)' : ''}`
      : 'nenhuma API de imagem: cadastre uma em "APIs de IA" marcada como Imagens, ou ponha a GEMINI_API_KEY na Railway' });
  const voz = await fontesDeVoz();
  itens.push({ id: 'voz', nome: 'Narração (Narrador)', ok: voz.length > 0,
    detalhe: voz.length
      ? `${voz.length} API(s), nesta ordem: ${voz.map((x) => x.nome).join(' → ')}${voz.length > 1 ? ' (se uma falhar, o vídeo é narrado de novo na próxima)' : ''}`
      : 'nenhuma API de narração: ponha a CLONE_API_KEY (ElevenLabs) na Railway ou cadastre uma API marcada como Narração no painel' });
  itens.push({ id: 'armazem', nome: 'Armazém de arquivos (imagens, áudios, vídeos)', ok: tem('R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY', 'R2_SECRET_KEY'),
    detalhe: tem('R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY', 'R2_SECRET_KEY') ? 'configurado' : 'faltam R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY e R2_SECRET_KEY (um bucket da Railway ou da Cloudflare R2): sem ele nada é salvo' });
  itens.push(await pausa());
  itens.push(...(await workers()));
  itens.push({ id: 'autopiloto', nome: 'Piloto automático', ok: process.env.FABRICA_AUTOPILOTO !== '0',
    detalhe: process.env.FABRICA_AUTOPILOTO === '0' ? 'desligado (FABRICA_AUTOPILOTO=0)' : `ligado: até ${process.env.FABRICA_AUTOPILOTO_VIDEOS_DIA ?? '1'} vídeo(s) novo(s) por canal por dia, só de ideias aprovadas` });

  return { itens, canais: await canais().catch(() => []) };
}
