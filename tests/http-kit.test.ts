import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
});
import { etagOf, f, nextCursor, notModified, parsePage, problem, rateLimit, shape } from '../server/factory/http-kit.ts';

describe('shape', () => {
  const spec = { titulo: f.str(3, 10), n: f.int(0, 5), quando: f.iso(), v: f.oneOf('publico', 'privado') };

  it('aceita corpo válido e normaliza a data', () => {
    const r = shape({ titulo: 'abcd', n: 3, quando: '2030-01-01T12:00:00-03:00', v: 'publico' }, spec);
    expect('data' in r && r.data).toEqual({ titulo: 'abcd', n: 3, quando: '2030-01-01T15:00:00.000Z', v: 'publico' });
  });

  it('texto válido não é confundido com erro', () => {
    expect('data' in shape({ s: 'valor' }, { s: f.str() })).toBe(true);
  });

  it('lista todos os campos inválidos', () => {
    const r = shape({ titulo: 'a', n: 1.5, quando: 'ontem', v: 'x' }, spec);
    expect('error' in r && Object.keys((r.error.body as unknown as { campos: object }).campos)).toEqual(['titulo', 'n', 'quando', 'v']);
    expect('error' in r && r.error.status).toBe(422);
  });

  it('campo ausente é erro', () => {
    expect('error' in shape({}, { n: f.int(0, 1) })).toBe(true);
  });
});

describe('utilitários', () => {
  it('problem usa o código como status e type', () => {
    const p = problem('QUOTA', 'x');
    expect(p.status).toBe(429);
    expect(p.contentType).toBe('application/problem+json');
    expect(p.body.code).toBe('QUOTA');
  });

  it('rateLimit corta depois do máximo', () => {
    const id = `t-${Math.random()}`;
    expect([1, 2, 3].map(() => rateLimit(id, 2))).toEqual([true, true, false]);
  });

  it('cursor ida e volta; lixo é recusado', () => {
    const c = nextCursor('2030-01-01T00:00:00.000Z', 'abc');
    const url = new URL(`http://x/?limit=500&cursor=${c}`);
    const p = parsePage(url);
    expect('limit' in p && p.limit).toBe(100);
    expect('cursor' in p && p.cursor).toEqual({ ts: '2030-01-01T00:00:00.000Z', id: 'abc' });
    expect('error' in parsePage(new URL('http://x/?cursor=%%'))).toBe(true);
  });

  it('etag é estável e notModified compara', () => {
    const e = etagOf({ a: 1 });
    expect(etagOf({ a: 1 })).toBe(e);
    expect(etagOf({ a: 2 })).not.toBe(e);
    expect(notModified(e, e)).toBe(true);
    expect(notModified(`W/${e}`, e)).toBe(true);
    expect(notModified(undefined, e)).toBe(false);
    expect(notModified('"x"', e)).toBe(false);
  });
});
