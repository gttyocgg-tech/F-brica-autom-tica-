// ============================================================
// server/factory/cors.ts — CORS só para as origens listadas em CORS_ORIGIN (vírgula) ou '*'
// ============================================================
const origens = () => (process.env.CORS_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean);

export function cabecalhosCors(origem: string | null): Record<string, string> {
  if (!origem) return {};
  const lista = origens();
  const todas = lista.includes('*');
  if (!todas && !lista.includes(origem)) return {};

  return {
    'Access-Control-Allow-Origin': todas ? '*' : origem,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, If-Match',
    'Access-Control-Expose-Headers': 'Location, Retry-After, ETag, Sunset, Deprecation, X-RateLimit-Remaining',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export function preflight(origem: string | null): Response | null {
  const h = cabecalhosCors(origem);
  return Object.keys(h).length ? new Response(null, { status: 204, headers: h }) : null;
}
