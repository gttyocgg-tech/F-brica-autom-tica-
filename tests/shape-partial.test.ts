// ============================================================
// tests/shape-partial.test.ts
// ============================================================
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
});
import { shapePartial, f } from '../server/factory/http-kit.ts';

const spec = { titulo: f.str(3, 100), tags: f.str(1, 40), publico: f.bool() };

describe('shapePartial', () => {
  it('aceita um único campo e ignora o resto', () => {
    const r = shapePartial({ titulo: 'Novo titulo' }, spec);
    expect('data' in r && r.data).toEqual({ titulo: 'Novo titulo' });
  });

  it('recusa corpo vazio', () => {
    const r = shapePartial({}, spec);
    expect('error' in r && r.error.status).toBe(400);
  });

  it('valida só o que veio', () => {
    const r = shapePartial({ titulo: 'ab' }, spec);
    expect('error' in r && r.error.status).toBe(422);
    const e = 'error' in r ? (r.error.body as unknown as { campos: Record<string, string> }) : null;
    expect(e?.campos.titulo).toBeTruthy();
    expect(e?.campos.tags).toBeUndefined();
  });

  it('exige campos marcados como require', () => {
    const r = shapePartial({ tags: 'a' }, spec, { require: ['titulo'] });
    expect('error' in r && r.error.status).toBe(422);
  });

  it('recusa chave desconhecida em modo estrito', () => {
    const r = shapePartial({ titulo: 'abc', lixo: 1 }, spec, { strict: true });
    const e = 'error' in r ? (r.error.body as unknown as { campos: Record<string, string> }) : null;
    expect(e?.campos.lixo).toBe('campo desconhecido');
  });

  it('aceita null explícito para limpar campo', () => {
    const r = shapePartial({ tags: null }, spec);
    expect('data' in r && r.data).toEqual({ tags: null });
  });

  it('rejeita null em campo obrigatório', () => {
    const r = shapePartial({ titulo: null }, spec, { require: ['titulo'] });
    expect('error' in r && r.error.status).toBe(422);
  });
});