// ============================================================
// server/factory/compat.ts — /api/fabrica -> /api/v1
// ============================================================
import { pool } from './db.ts';

/** Mapa explícito. Sem regex solta, para não redirecionar o que não existe. */
const MAPA: [string, string][] = [
  ['/api/fabrica/canais',                              '/api/v1/canais'],
  ['/api/fabrica/canais/:id',                          '/api/v1/canais/:id'],
  ['/api/fabrica/canais/:id/videos',                   '/api/v1/canais/:id/videos'],
  ['/api/fabrica/canais/:id/videos/:v/render',         '/api/v1/canais/:id/videos/:v/render'],
  ['/api/fabrica/canais/:id/videos/:v/publicar',       '/api/v1/canais/:id/videos/:v/publicar'],
  ['/api/fabrica/canais/:id/videos/:v/programacao',    '/api/v1/canais/:id/videos/:v/programacao'],
  ['/api/fabrica/canais/:id/cota',                     '/api/v1/canais/:id/cota'],
  ['/api/fabrica/canais/:id/retencao',                 '/api/v1/canais/:id/retencao'],
  ['/api/fabrica/canais/:id/projetos',                 '/api/v1/canais/:id/projetos'],
  ['/api/fabrica/canais/:id/projetos/:p',              '/api/v1/canais/:id/projetos/:p'],
  ['/api/fabrica/projetos',                            '/api/v1/projetos'],
  ['/api/fabrica/projetos/:id/segredo',                '/api/v1/projetos/:id/segredo'],
  ['/api/fabrica/projetos/:id/ativo',                  '/api/v1/projetos/:id/ativo'],
  ['/api/fabrica/oauth/iniciar',                       '/api/v1/oauth/iniciar'],
  ['/api/fabrica/retorno-oauth',                       '/api/v1/oauth/retorno'],
  ['/api/fabrica/eventos',                             '/api/v1/eventos'],
  ['/api/fabrica/jobs/:id',                            '/api/v1/jobs/:id'],
];

interface Casado { destino: string; params: Record<string, string> }

function casar(caminho: string): Casado | null {
  const segs = caminho.split('/').filter(Boolean);
  for (const [origem, destino] of MAPA) {
    const a = origem.split('/').filter(Boolean);
    if (a.length !== segs.length) continue;
    const params: Record<string, string> = {};
    let bate = true;
    for (let i = 0; i < a.length; i++) {
      if (a[i].startsWith(':')) params[a[i].slice(1)] = segs[i];
      else if (a[i] !== segs[i]) { bate = false; break; }
    }
    if (!bate) continue;
    const novo = destino.replace(/:(\w+)/g, (_, k) => params[k]);
    return { destino: novo, params };
  }
  return null;
}

function sunsetAt(): Date {
  return new Date(process.env.API_SUNSET_AT ?? '2027-06-01T00:00:00Z');
}

export interface CompatResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * Redireciona rota legada. 307 preserva método e corpo; 308 para não-GET
 * evita que clientes rebaixem POST para GET.
 */
export async function compat(metodo: string, url: URL): Promise<CompatResult | null> {
  if (!url.pathname.startsWith('/api/fabrica')) return null;

  const alvo = casar(url.pathname);
  const sunset = sunsetAt();
  const expirado = Date.now() > sunset.getTime();

  if (!alvo) {
    return {
      status: 404,
      headers: { 'Content-Type': 'application/problem+json', Sunset: sunset.toUTCString() },
      body: {
        type: 'https://fabrica.local/erros/not_found',
        title: 'NOT_FOUND', status: 404, code: 'NOT_FOUND',
        detail: `rota legada sem sucessora; migre para /api/v1`,
      },
    };
  }

  void pool.query(
    `INSERT INTO legacy_hits (rota) VALUES ($1)
     ON CONFLICT (rota, dia) DO UPDATE SET n = legacy_hits.n + 1`,
    [url.pathname.replace(/[0-9a-f-]{36}/gi, ':id')],
  ).catch(() => {});

  const destino = `${alvo.destino}${url.search}`;

  if (expirado) {
    return {
      status: 410,
      headers: { 'Content-Type': 'application/problem+json', Link: `<${destino}>; rel="successor-version"` },
      body: {
        type: 'https://fabrica.local/erros/gone',
        title: 'GONE', status: 410, code: 'GONE',
        detail: `rota legada encerrada em ${sunset.toISOString()}`,
        sucessora: destino,
      },
    };
  }

  return {
    status: metodo === 'GET' || metodo === 'HEAD' ? 307 : 308,
    headers: {
      Location: destino,
      Deprecation: 'true',
      Sunset: sunset.toUTCString(),
      Link: `<${destino}>; rel="successor-version"`,
      'Cache-Control': 'no-store',
    },
    body: null,
  };
}

/** Relatório para saber quando desligar de vez. */
export async function relatorioLegado(dias = 30) {
  const { rows } = await pool.query<{ rota: string; total: string; ultimo: string }>(
    `SELECT rota, SUM(n)::text AS total, MAX(dia)::text AS ultimo
       FROM legacy_hits WHERE dia > current_date - $1
      GROUP BY rota ORDER BY SUM(n) DESC`, [dias],
  );
  return {
    sunset: sunsetAt().toISOString(),
    expirado: Date.now() > sunsetAt().getTime(),
    rotas: rows.map((r) => ({ rota: r.rota, total: Number(r.total), ultimo: r.ultimo })),
  };
}