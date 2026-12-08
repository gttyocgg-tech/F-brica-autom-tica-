// A chave das APIs cadastradas no painel fica cifrada e só abre com a mesma senha do servidor.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
import { cifrar, decifrar } from '../server/factory/ia-apis.ts';

const antes = { t: process.env.AGENT_OFFICE_TOKEN, s: process.env.IA_SEGREDO };
afterEach(() => {
  if (antes.t === undefined) delete process.env.AGENT_OFFICE_TOKEN; else process.env.AGENT_OFFICE_TOKEN = antes.t;
  if (antes.s === undefined) delete process.env.IA_SEGREDO; else process.env.IA_SEGREDO = antes.s;
});

describe('chave das APIs cadastradas', () => {
  it('guarda cifrada e abre de volta', () => {
    process.env.AGENT_OFFICE_TOKEN = 'senha-do-servidor';
    const g = cifrar('sk-minha-chave-1234');
    expect(g).not.toContain('minha-chave');
    expect(decifrar(g)).toBe('sk-minha-chave-1234');
  });
  it('se a senha do servidor muda, não abre (pede para cadastrar de novo)', () => {
    process.env.AGENT_OFFICE_TOKEN = 'senha-1';
    const g = cifrar('sk-x');
    process.env.AGENT_OFFICE_TOKEN = 'senha-2';
    expect(decifrar(g)).toBeNull();
  });
});
