import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KeyVault } from '../server/factory/vault.ts';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cofre-'));
}

describe('KeyVault', () => {
  it('stores encrypted, never lists the value, and lets you replace and remove', () => {
    const dir = tmp();
    const v = new KeyVault(dir, 'segredo');
    expect(v.list().find((k) => k.id === 'youtube')?.definida).toBe(false);
    v.set('youtube', 'AIza-SUPER-SECRETA-1234');
    const st = v.list().find((k) => k.id === 'youtube')!;
    expect(st).toMatchObject({ definida: true, final: '1234' });
    expect(JSON.stringify(v.list())).not.toContain('SUPER');
    const raw = fs.readFileSync(path.join(dir, '_cofre', 'chaves.json'), 'utf8');
    expect(raw).not.toContain('SUPER');
    expect(v.get('youtube')).toBe('AIza-SUPER-SECRETA-1234');
    v.set('youtube', 'nova-chave-9999');
    expect(v.get('youtube')).toBe('nova-chave-9999');
    expect(new KeyVault(dir, 'outro-segredo').get('youtube')).toBeNull();
    v.remove('youtube');
    expect(v.get('youtube')).toBeNull();
  });

  it('accepts custom APIs and rejects bad input', () => {
    const v = new KeyVault(tmp(), 's');
    v.set('outra-pexels', 'pexels-key-12345', 'Pexels');
    expect(v.list().some((k) => k.id === 'outra-pexels' && k.nome === 'Pexels')).toBe(true);
    expect(() => v.set('desconhecida', 'abcdefghij')).toThrow();
    expect(() => v.set('youtube', 'curta')).toThrow();
    expect(() => v.set('../x', 'abcdefghij')).toThrow();
    expect(() => v.remove('youtube')).toThrow();
  });
});
