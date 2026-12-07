// ============================================================
// server/factory/routes-projects.ts
// ============================================================
import { pool } from './db.ts';
import { vault } from './secrets.ts';
import { authorizeUrl, exchangeCode } from './projects.ts';
import { channelQuota } from './quota.ts';
import { channelRetention } from './retention.ts';

export interface RouteCtx {
  isAdmin: boolean;
  url: URL;
  body: Record<string, unknown>;
  params: Record<string, string>;
  redirectBase: string;
}

export interface RouteResult {
  status: number;
  json: unknown;
}

const LABEL = /^[a-z0-9][a-z0-9-]{2,31}$/;
const CLIENT_ID = /^[\w-]{20,120}\.apps\.googleusercontent\.com$/;
const MAX_PROJECTS = 20;

const bad = (msg: string): RouteResult => ({ status: 400, json: { erro: msg } });
const gone = (): RouteResult => ({ status: 404, json: { erro: 'nao encontrado' } });

function maskClient(id: string): string {
  return `${id.slice(0, 8)}…${id.slice(-18)}`;
}

// POST /api/fabrica/projetos
export async function criarProjeto(ctx: RouteCtx): Promise<RouteResult> {
  const label = String(ctx.body.label ?? '').trim().toLowerCase();
  const clientId = String(ctx.body.clientId ?? '').trim();

  if (!LABEL.test(label)) return bad('label: 3-32 chars, a-z 0-9 e hífen');
  if (!CLIENT_ID.test(clientId)) return bad('clientId nao parece um client do Google Cloud');

  const { rows: n } = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM oauth_projects`);
  if (Number(n[0].n) >= MAX_PROJECTS) return bad(`limite de ${MAX_PROJECTS} projetos`);

  const dup = await pool.query(`SELECT 1 FROM oauth_projects WHERE label = $1 OR client_id = $2`, [label, clientId]);
  if (dup.rowCount) return { status: 409, json: { erro: 'label ou clientId ja cadastrado' } };

  const { rows } = await pool.query(
    `INSERT INTO oauth_projects (label, client_id) VALUES ($1,$2)
     RETURNING id, label, client_id, active, created_at`,
    [label, clientId],
  );
  const p = rows[0];
  return {
    status: 201,
    json: { id: p.id, label: p.label, clientId: maskClient(p.client_id), ativo: p.active, temSegredo: false },
  };
}

// POST /api/fabrica/projetos/:id/segredo
export async function definirSegredo(ctx: RouteCtx): Promise<RouteResult> {
  const secret = String(ctx.body.secret ?? '').trim();
  if (secret.length < 20) return bad('segredo curto demais');

  const { rowCount } = await pool.query(`SELECT 1 FROM oauth_projects WHERE id = $1`, [ctx.params.id]);
  if (!rowCount) return gone();

  await vault.set(`oauth_client_secret:${ctx.params.id}`, secret);
  return { status: 204, json: null };
}

// POST /api/fabrica/projetos/:id/ativo
export async function alternarProjeto(ctx: RouteCtx): Promise<RouteResult> {
  const ativo = ctx.body.ativo;
  if (typeof ativo !== 'boolean') return bad('ativo deve ser boolean');

  const { rows } = await pool.query(
    `UPDATE oauth_projects SET active = $2 WHERE id = $1 RETURNING id, active`, [ctx.params.id, ativo],
  );
  if (!rows[0]) return gone();
  return { status: 200, json: rows[0] };
}

// GET /api/fabrica/projetos
export async function listarProjetos(): Promise<RouteResult> {
  const { rows } = await pool.query(
    `SELECT p.id, p.label, p.client_id, p.active, p.units_budget,
            (SELECT count(*) FROM channel_projects WHERE project_id = p.id) AS canais,
            p.id::text AS pid
       FROM oauth_projects p ORDER BY p.created_at`,
  );
  return {
    status: 200,
    json: await Promise.all(rows.map(async (r) => ({
      id: r.id, label: r.label, clientId: maskClient(r.client_id), ativo: r.active,
      orcamento: r.units_budget, canais: Number(r.canais), temSegredo: await vault.get(`oauth_client_secret:${r.pid}`).then(() => true, () => false),
    }))),
  };
}

// POST /api/fabrica/canais/:canal/projetos
export async function vincularProjeto(ctx: RouteCtx): Promise<RouteResult> {
  const projeto = String(ctx.body.projeto ?? '');
  const prioridade = Number(ctx.body.prioridade ?? 100);
  if (!projeto) return bad('projeto obrigatorio');
  if (!Number.isInteger(prioridade) || prioridade < 1) return bad('prioridade invalida');

  const { rows } = await pool.query<{ active: boolean }>(
    `SELECT active FROM oauth_projects WHERE id = $1`, [projeto],
  );
  if (!rows[0]) return gone();
  if (!rows[0].active) return bad('projeto inativo');

  await pool.query(
    `INSERT INTO channel_projects (channel_id, project_id, priority) VALUES ($1,$2,$3)
     ON CONFLICT (channel_id, project_id) DO UPDATE SET priority = EXCLUDED.priority`,
    [ctx.params.canal, projeto, prioridade],
  );
  return { status: 204, json: null };
}

// DELETE /api/fabrica/canais/:canal/projetos/:projeto
export async function desvincularProjeto(ctx: RouteCtx): Promise<RouteResult> {
  const { rows: n } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM channel_projects WHERE channel_id = $1`, [ctx.params.canal],
  );
  if (Number(n[0].n) <= 1) return bad('canal precisa de ao menos um projeto');

  const { rowCount } = await pool.query(
    `DELETE FROM channel_projects WHERE channel_id = $1 AND project_id = $2`,
    [ctx.params.canal, ctx.params.projeto],
  );
  if (!rowCount) return gone();
  return { status: 204, json: null };
}

// GET /api/fabrica/oauth/iniciar?projeto=&canal=
export async function iniciarOauth(ctx: RouteCtx): Promise<RouteResult> {
  const projeto = ctx.url.searchParams.get('projeto') ?? '';
  const canal = ctx.url.searchParams.get('canal') ?? '';
  if (!projeto || !canal) return bad('projeto e canal obrigatorios');

  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM oauth_projects WHERE id = $1 AND active`, [projeto],
  );
  if (!rows[0]) return gone();

  const segredo = await vault.get(`oauth_client_secret:${projeto}`).catch(() => null);
  if (!segredo) return bad('projeto sem client secret');

  const redirect = `${ctx.redirectBase}/api/fabrica/retorno-oauth`;
  const url = await authorizeUrl(projeto, canal, redirect);
  return { status: 200, json: { url } };
}

// GET /api/fabrica/retorno-oauth?code=&state=
export async function concluirOauth(ctx: RouteCtx): Promise<RouteResult> {
  const code = ctx.url.searchParams.get('code') ?? '';
  const state = ctx.url.searchParams.get('state') ?? '';
  const erro = ctx.url.searchParams.get('error');
  if (erro) return { status: 400, json: { erro } };
  if (!code || !state) return bad('code e state obrigatorios');

  const [projeto, canal] = state.split(':');
  if (!projeto || !canal) return bad('state malformado');

  const redirect = `${ctx.redirectBase}/api/fabrica/retorno-oauth`;
  await exchangeCode(projeto, canal, code, redirect);
  return { status: 200, json: { ok: true, projeto, canal } };
}

// GET /api/fabrica/canais/:canal/cota
export async function statusCota(ctx: RouteCtx): Promise<RouteResult> {
  return { status: 200, json: await channelQuota(ctx.params.canal) };
}

// GET /api/fabrica/canais/:canal/retencao
export async function statusRetencao(ctx: RouteCtx): Promise<RouteResult> {
  return { status: 200, json: await channelRetention(ctx.params.canal) };
}

export const ROTAS_PROJETOS: [string, string, keyof typeof handlers][] = [
  ['POST',   '/api/fabrica/projetos',                        'criarProjeto'],
  ['POST',   '/api/fabrica/projetos/:id/segredo',            'definirSegredo'],
  ['POST',   '/api/fabrica/projetos/:id/ativo',              'alternarProjeto'],
  ['GET',    '/api/fabrica/projetos',                        'listarProjetos'],
  ['POST',   '/api/fabrica/canais/:canal/projetos',          'vincularProjeto'],
  ['DELETE', '/api/fabrica/canais/:canal/projetos/:projeto', 'desvincularProjeto'],
  ['GET',    '/api/fabrica/oauth/iniciar',                   'iniciarOauth'],
  ['GET',    '/api/fabrica/retorno-oauth',                   'concluirOauth'],
  ['GET',    '/api/fabrica/canais/:canal/cota',              'statusCota'],
  ['GET',    '/api/fabrica/canais/:canal/retencao',          'statusRetencao'],
];

const handlers = {
  criarProjeto, definirSegredo, alternarProjeto, listarProjetos,
  vincularProjeto, desvincularProjeto, iniciarOauth, concluirOauth,
  statusCota, statusRetencao,
};

/** Montagem: chamar dentro do dispatcher de http.ts, após o parse de body. */
export async function despacharProjeto(
  metodo: string, caminho: string, ctx: RouteCtx,
): Promise<RouteResult | null> {
  for (const [m, padrao, nome] of ROTAS_PROJETOS) {
    if (m !== metodo) continue;
    const params = casar(padrao, caminho);
    if (!params) continue;
    if (!ctx.isAdmin) return { status: 403, json: { erro: 'somente admin' } };
    return handlers[nome]({ ...ctx, params });
  }
  return null;
}

function casar(padrao: string, caminho: string): Record<string, string> | null {
  const a = padrao.split('/');
  const b = caminho.split('/');
  if (a.length !== b.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) out[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return out;
}