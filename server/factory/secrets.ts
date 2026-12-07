// ============================================================
// server/factory/secrets.ts
// O módulo `projects.ts` fala com o cofre assim: await vault.set(chave, valor, ttlSegundos?) e
// await vault.get(chave) (falha se não existir ou se venceu). Aqui isso é ligado ao cofre
// criptografado de verdade (KeyVault). As chaves podem ter qualquer texto (ex.: "pkce:a:b"):
// são guardadas sob um nome interno derivado (hash).
// ============================================================
import { createHash } from 'node:crypto';
import type { KeyVault } from './vault.ts';

let backing: KeyVault | null = null;

/** Chamado uma vez na subida do servidor, com o mesmo cofre das chaves do painel. */
export function initSecrets(v: KeyVault): void {
  backing = v;
}

const idOf = (key: string): string => `s-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;

function need(): KeyVault {
  if (!backing) throw new Error('cofre não iniciado');
  return backing;
}

export const vault = {
  async set(key: string, value: string, ttlSec?: number): Promise<void> {
    need().set(idOf(key), value, 'segredo interno', ttlSec);
  },
  async get(key: string): Promise<string> {
    const v = need().get(idOf(key));
    if (v === null) throw new Error(`segredo ausente ou vencido: ${key.split(':')[0]}`);
    return v;
  },
};
