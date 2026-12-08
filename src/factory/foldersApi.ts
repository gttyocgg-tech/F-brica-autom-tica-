/** Leitura das pastas no servidor (modo ao vivo). Usa o token de visualização guardado no navegador. */
import { loadViewToken } from '../data/viewToken.ts';
import { getAdminToken } from './keysApi.ts';
import { manifestToVideo, type FolderVideo, type ServerManifest } from './folders.ts';

function headers(): HeadersInit {
  const t = loadViewToken();
  return t ? { 'x-agent-office-token': t } : {};
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: headers(), cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

/** Lê canais e vídeos do servidor de pastas. */
export async function fetchServerFolders(): Promise<FolderVideo[]> {
  const { canais } = await getJson<{ canais: { id: string; name: string }[] }>('/api/fabrica/canais');
  const out: FolderVideo[] = [];
  for (const c of canais) {
    const { videos } = await getJson<{ videos: ServerManifest[] }>(`/api/fabrica/canais/${encodeURIComponent(c.id)}/videos`);
    for (const m of videos) out.push(manifestToVideo(c.name, m));
  }
  return out;
}

export function downloadUrl(channelId: string, videoId: string, path: string): string {
  const t = loadViewToken();
  const q = `caminho=${encodeURIComponent(path)}${t ? `&token=${encodeURIComponent(t)}` : ''}`;
  return `/api/fabrica/canais/${encodeURIComponent(channelId)}/videos/${encodeURIComponent(videoId)}/arquivo?${q}`;
}

/** "Ajeitar": o Mordomo confere as pastas do canal. Precisa da senha de administrador. */
export async function tidyChannel(channelId: string): Promise<{ repaired: string[]; purged: string[] }> {
  const res = await fetch(`/api/fabrica/canais/${encodeURIComponent(channelId)}/mordomo/organizar`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'x-agent-office-token': getAdminToken() },
  });
  if (res.status === 401 || res.status === 403) throw new Error('Entre como administrador em Configurações → Ferramentas para usar o Ajeitar.');
  if (!res.ok) throw new Error('O Mordomo não conseguiu ajeitar agora.');
  return (await res.json()) as { repaired: string[]; purged: string[] };
}

/** Canal no servidor de pastas (painelId liga ao canal do painel: aprovações e voz). */
export interface CanalPastas { id: string; name: string; painelId?: string; minutos?: number }
export interface ArquivoArea { name: string; size: number; at: number; pasta: string }

export async function fetchCanaisPastas(): Promise<CanalPastas[]> {
  return (await getJson<{ canais: CanalPastas[] }>('/api/fabrica/canais')).canais;
}

export async function fetchArea(channelId: string): Promise<ArquivoArea[]> {
  return (await getJson<{ arquivos: ArquivoArea[] }>(`/api/fabrica/canais/${encodeURIComponent(channelId)}/area`)).arquivos;
}

/** Link de um arquivo da pasta fixa do canal. inline=true abre no navegador (imagem, áudio). */
export function areaUrl(channelId: string, pasta: string, nome: string, inline = false): string {
  const t = loadViewToken();
  const q = new URLSearchParams({ pasta, nome, ...(inline ? { inline: '1' } : {}), ...(t ? { token: t } : {}) });
  return `/api/fabrica/canais/${encodeURIComponent(channelId)}/area/arquivo?${q.toString()}`;
}
