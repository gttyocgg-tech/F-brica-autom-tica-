/**
 * Cofre de chaves (cliente). O valor da chave só vai do seu aparelho para o servidor, uma vez;
 * ele nunca volta. A senha de administrador fica guardada neste aparelho (localStorage) até você tocar em "Sair do modo administrador".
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
    const guardada = localStorage.getItem(ADMIN_KEY);
    if (guardada) return guardada;
    // versões antigas guardavam só na aba: passa para o aparelho para não pedir de novo
    const daAba = sessionStorage.getItem(ADMIN_KEY);
    if (daAba) {
      localStorage.setItem(ADMIN_KEY, daAba);
      return daAba;
    }
    return '';
  } catch {
    return '';
  }
}

export function setAdminToken(v: string): void {
  try {
    if (v) localStorage.setItem(ADMIN_KEY, v);
    else {
      localStorage.removeItem(ADMIN_KEY);
      sessionStorage.removeItem(ADMIN_KEY);
    }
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

export interface YouTubeAccount {
  canalId: string;
  canalYoutube: string;
  conectadaEm: number;
}

export async function listYouTubeAccounts(): Promise<YouTubeAccount[]> {
  const res = await fetch('/api/fabrica/youtube/contas', { cache: 'no-store', headers: { 'x-agent-office-token': getAdminToken() } });
  if (res.status === 401 || res.status === 403) throw new KeysError('senha', 'Senha de administrador incorreta.');
  if (!res.ok) throw new KeysError('indisponivel', 'O cofre ainda não está ligado no servidor.');
  return ((await res.json()) as { contas: YouTubeAccount[] }).contas;
}

/** Endereço do Google para entrar com a conta dona do canal. */
export async function youtubeConnectUrl(canalId: string): Promise<string> {
  const res = await fetch('/api/fabrica/youtube/conectar', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'x-agent-office-token': getAdminToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ canal: canalId }),
  });
  if (res.status === 409) throw new KeysError('invalida', 'Cadastre antes o ID e o segredo do app Google (acima).');
  if (!res.ok) throw new KeysError('invalida', 'Não consegui iniciar a conexão.');
  return ((await res.json()) as { url: string }).url;
}

export async function disconnectYouTube(canalId: string): Promise<void> {
  const res = await fetch(`/api/fabrica/youtube/contas/${encodeURIComponent(canalId)}`, { method: 'DELETE', headers: { 'x-agent-office-token': getAdminToken() } });
  if (!res.ok) throw new KeysError('invalida', 'Não consegui desconectar.');
}
