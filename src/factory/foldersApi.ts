/** Leitura das pastas no servidor (modo ao vivo). Usa o token de visualização guardado no navegador. */
import { loadViewToken } from '../data/viewToken.ts';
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
