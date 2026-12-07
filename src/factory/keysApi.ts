/**
 * Cofre de chaves (cliente). O valor da chave só vai do seu aparelho para o servidor, uma vez;
 * ele nunca volta. A senha de administrador fica só nesta aba (sessionStorage) e some ao fechar.
 */
export interface KeyStatus {
  id: string;
  nome: string;
  definida: boolean;
  externa: boolean;
  final?: string;
  atualizadaEm?: number;
}

const ADMIN_KEY = 'fabrica:admin';

export function getAdminToken(): string {
  try {
    return sessionStorage.getItem(ADMIN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setAdminToken(v: string): void {
  try {
    if (v) sessionStorage.setItem(ADMIN_KEY, v);
    else sessionStorage.removeItem(ADMIN_KEY);
  } catch {
    /* sem armazenamento: vale só até recarregar */
  }
}

export class KeysError extends Error {
  constructor(readonly kind: 'senha' | 'indisponivel' | 'invalida' | 'rede', message: string) {
    super(message);
  }
}

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`/api/fabrica/chaves${path}`, {
      method,
      cache: 'no-store',
      headers: { 'x-agent-office-token': getAdminToken(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new KeysError('rede', 'Sem conexão com o servidor.');
  }
  if (res.status === 403 || res.status === 401) throw new KeysError('senha', 'Senha de administrador incorreta.');
  if (res.status === 503 || res.status === 404) throw new KeysError('indisponivel', 'O cofre ainda não está ligado no servidor.');
  if (!res.ok) throw new KeysError('invalida', 'O servidor não aceitou. Confira o valor da chave.');
  return res.json();
}

export async function listKeys(): Promise<KeyStatus[]> {
  return ((await call('GET', '')) as { chaves: KeyStatus[] }).chaves;
}

export async function saveKey(id: string, valor: string, nome?: string): Promise<void> {
  await call('PUT', `/${encodeURIComponent(id)}`, { valor, nome });
}

export async function removeKey(id: string): Promise<void> {
  await call('DELETE', `/${encodeURIComponent(id)}`);
}

/** "outra" + nome livre -> id aceito pelo servidor. */
export function customId(nome: string): string {
  const slug = nome
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  return slug ? `outra-${slug}` : '';
}
