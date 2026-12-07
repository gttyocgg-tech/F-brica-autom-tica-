/**
 * Cofre de chaves de API. As chaves ficam SÓ no servidor, criptografadas (AES-256-GCM) em
 * <pasta da fábrica>/_cofre/chaves.json com permissão 600. O painel nunca recebe o valor:
 * só "definida", os 4 últimos caracteres e a data da última troca.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FactoryError } from './store.ts';

export interface KeyService {
  id: string;
  nome: string;
  /** Já vem injetada pela Railway (não precisa cadastrar aqui). */
  externa?: boolean;
}

/** Serviços conhecidos. "outra-*" permite cadastrar qualquer outra API. */
export const KEY_SERVICES: readonly KeyService[] = [
  { id: 'elevenlabs', nome: 'ElevenLabs', externa: true },
  { id: 'gemini', nome: 'Gemini', externa: true },
  { id: 'hub-ia', nome: 'Hub de IA (API)' },
  { id: 'youtube', nome: 'YouTube API' },
  { id: 'youtube-client-id', nome: 'YouTube · ID do app Google (login)' },
  { id: 'youtube-client-secret', nome: 'YouTube · Segredo do app Google (login)' },
  { id: 'imagens', nome: 'Banco de imagens livres' },
];

export interface KeyStatus {
  id: string;
  nome: string;
  definida: boolean;
  externa: boolean;
  /** Últimos 4 caracteres, só para você reconhecer qual chave é. */
  final?: string;
  atualizadaEm?: number;
}

interface Stored {
  nome: string;
  iv: string;
  tag: string;
  data: string;
  final: string;
  at: number;
  /** Validade (ms desde 1970). Sem valor = não expira. */
  exp?: number;
}

/** Prefixos de uso interno dos agentes (nunca aparecem na lista de chaves do painel). */
const INTERNAL = ['yt-', 's-'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_VALUE = 4096;

export class KeyVault {
  private readonly file: string;
  private readonly key: Buffer;

  constructor(root: string, secret: string, private readonly now: () => number = Date.now) {
    const dir = path.join(path.resolve(root), '_cofre');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'chaves.json');
    this.key = scryptSync(secret, 'fabrica-cofre-v1', 32);
  }

  private read(): Record<string, Stored> {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return v && typeof v === 'object' ? (v as Record<string, Stored>) : {};
    } catch {
      return {};
    }
  }

  private write(data: Record<string, Stored>): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  private nameOf(id: string, given?: string): string {
    const known = KEY_SERVICES.find((s) => s.id === id);
    if (known) return known.nome;
    if (!id.startsWith('outra-') && !INTERNAL.some((p) => id.startsWith(p))) throw new FactoryError('bad_request', 'serviço desconhecido');
    return (given ?? '').trim().slice(0, 40) || id.slice(6);
  }

  list(): KeyStatus[] {
    const data = this.read();
    const out: KeyStatus[] = KEY_SERVICES.map((s) => {
      const st = data[s.id];
      return { id: s.id, nome: s.nome, externa: !!s.externa, definida: !!st, final: st?.final, atualizadaEm: st?.at };
    });
    for (const [id, st] of Object.entries(data)) {
      if (!INTERNAL.some((p) => id.startsWith(p)) && !KEY_SERVICES.some((s) => s.id === id)) out.push({ id, nome: st.nome, externa: false, definida: true, final: st.final, atualizadaEm: st.at });
    }
    return out;
  }

  /** Contas guardadas com um prefixo interno (ex.: yt-). Só nome e data, nunca o valor. */
  accounts(prefix: string): { id: string; nome: string; at: number }[] {
    return Object.entries(this.read())
      .filter(([id]) => id.startsWith(prefix))
      .map(([id, st]) => ({ id, nome: st.nome, at: st.at }));
  }

  set(id: string, value: string, name?: string, ttlSec?: number): KeyStatus {
    if (!ID_RE.test(id)) throw new FactoryError('bad_request', 'nome de serviço inválido');
    const nome = this.nameOf(id, name);
    const v = value.trim();
    if (v.length < 8 || v.length > MAX_VALUE || /[\r\n]/.test(v)) throw new FactoryError('bad_request', 'chave inválida');
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(v, 'utf8'), c.final()]);
    const st: Stored = { nome, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: enc.toString('base64'), final: v.slice(-4), at: this.now(), ...(ttlSec ? { exp: this.now() + ttlSec * 1000 } : {}) };
    this.write({ ...this.read(), [id]: st });
    return { id, nome, externa: false, definida: true, final: st.final, atualizadaEm: st.at };
  }

  remove(id: string): void {
    if (!ID_RE.test(id)) throw new FactoryError('bad_request', 'nome de serviço inválido');
    const { [id]: gone, ...rest } = this.read();
    if (!gone) throw new FactoryError('not_found', 'chave não cadastrada');
    this.write(rest);
  }

  /** Uso interno dos agentes no servidor. Nunca exposto por rota. */
  get(id: string): string | null {
    const st = this.read()[id];
    if (!st) return null;
    if (st.exp && st.exp <= this.now()) {
      this.remove(id);
      return null;
    }
    try {
      const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(st.iv, 'base64'));
      d.setAuthTag(Buffer.from(st.tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(st.data, 'base64')), d.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}
