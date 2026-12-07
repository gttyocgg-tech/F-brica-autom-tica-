// ============================================================
// server/factory/routes-events.ts — SSE no lugar de polling
// ============================================================
import { pool } from './db.ts';
import { authenticate, channelScope, type Reply } from './http-kit.ts';

/** GET /api/v1/eventos (text/event-stream) */
export async function eventos(req: Request, canalFiltro: string | null): Promise<Response | Reply> {
  const auth = await authenticate(req.headers.get('authorization') ?? undefined, ['read']);
  if (!('tokenId' in auth)) return auth;

  const { rows: inicial } = await pool.query<{ id: string }>(`SELECT COALESCE(MAX(id), 0) AS id FROM api_events`);
  let cursor = Number(inicial[0].id);

  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      const enviar = (event: string, data: unknown) =>
        controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

      enviar('aberto', { cursor });

      const timer = setInterval(async () => {
        try {
        const { rows } = await pool.query(
          `SELECT id, kind, payload, channel_id FROM api_events
            WHERE id > $1 AND ($2::uuid IS NULL OR channel_id = $2)
            ORDER BY id LIMIT 50`,
          [cursor, canalFiltro],
        );
        for (const r of rows) {
          if (!channelScope(auth, r.channel_id ?? '')) continue;
          cursor = Number(r.id);
          enviar(r.kind, { id: r.id, ...r.payload });
        }
        controller.enqueue(enc.encode(': ping\n\n'));
        } catch {
          clearInterval(timer); // conexão caiu ou banco falhou: o painel reconecta
        }
      }, 2000);

      req.signal.addEventListener('abort', () => {
        clearInterval(timer);
        try { controller.close(); } catch { /* já fechado */ }
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

/** Publica evento — chamar nos pontos que o painel precisa saber. */
export async function emitir(canal: string | null, kind: string, payload: Record<string, unknown>) {
  await pool.query(`INSERT INTO api_events (channel_id, kind, payload) VALUES ($1,$2,$3)`, [
    canal, kind, JSON.stringify(payload),
  ]);
}