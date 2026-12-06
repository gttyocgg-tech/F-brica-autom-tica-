import WebSocket from 'ws';
import type { ServerMessage } from '../../shared/protocol.ts';

export interface TestClient {
  ws: WebSocket;
  messages: ServerMessage[];
  /** Resolve with the first message (already received or future) matching the predicate. */
  waitFor<T extends ServerMessage = ServerMessage>(pred: (m: ServerMessage) => boolean, timeoutMs?: number): Promise<T>;
  close(): void;
}

export function connectWs(url: string, opts: { origin?: string; headers?: Record<string, string> } = {}): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
    const messages: ServerMessage[] = [];
    const waiters = new Set<() => void>();
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()) as ServerMessage);
      } catch {
        return;
      }
      for (const w of [...waiters]) w();
    });
    ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.once('error', reject);
    ws.once('open', () => {
      resolve({
        ws,
        messages,
        waitFor<T extends ServerMessage = ServerMessage>(pred: (m: ServerMessage) => boolean, timeoutMs = 3000): Promise<T> {
          return new Promise<T>((res, rej) => {
            const check = () => {
              const found = messages.find(pred);
              if (found) {
                waiters.delete(check);
                clearTimeout(timer);
                res(found as T);
                return true;
              }
              return false;
            };
            const timer = setTimeout(() => {
              waiters.delete(check);
              rej(new Error('timed out waiting for a WebSocket message'));
            }, timeoutMs);
            if (!check()) waiters.add(check);
          });
        },
        close: () => ws.terminate(),
      });
    });
  });
}
