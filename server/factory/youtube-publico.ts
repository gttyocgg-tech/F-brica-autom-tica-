// ============================================================
// server/factory/youtube-publico.ts — lê o que qualquer pessoa vê no YouTube (páginas públicas, sem login)
//
// - página do canal (/videos): nome, descrição, foto de perfil, banner, últimos vídeos (título, views, duração, capa)
// - busca pública (/results): o que está bombando num tema
// - capas e os 3 quadros automáticos de cada vídeo (i.ytimg.com), que mostram o estilo das cenas
// - não baixa vídeo nem áudio: análise quadro a quadro e de som é feita nos vídeos que o dono envia
// ============================================================

export interface VideoPublico { id: string; titulo: string; views: number | null; duracao: string | null; quando: string | null }
export interface CanalPublico { url: string; nome: string; descricao: string; avatar: string | null; banner: string | null; videos: VideoPublico[] }

const CABECALHO = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'pt-BR,pt;q=0.9',
};

async function pagina(url: string): Promise<string> {
  const r = await fetch(url, { headers: CABECALHO, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`YouTube respondeu ${r.status} em ${url}`);
  return r.text();
}

/** Recorta o JSON que vem depois de `marca` na página (ytInitialData). */
export function jsonDaPagina(html: string, marca: string): unknown {
  const i = html.indexOf(marca);
  if (i < 0) return null;
  const ini = html.indexOf('{', i);
  let fundo = 0, aspas = false, escape = false;
  for (let k = ini; k < html.length; k++) {
    const c = html[k];
    if (aspas) {
      if (escape) escape = false;
      else if (c === '\\') escape = true;
      else if (c === '"') aspas = false;
      continue;
    }
    if (c === '"') aspas = true;
    else if (c === '{') fundo++;
    else if (c === '}' && --fundo === 0) {
      try { return JSON.parse(html.slice(ini, k + 1)); } catch { return null; }
    }
  }
  return null;
}

function percorrer(o: unknown, f: (x: Record<string, unknown>) => void): void {
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o)) { for (const v of o) percorrer(v, f); return; }
  f(o as Record<string, unknown>);
  for (const v of Object.values(o)) percorrer(v, f);
}

const pegar = (o: unknown, ...caminho: (string | number)[]): unknown =>
  caminho.reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string | number, unknown>)[k] : undefined), o);

/** "128 milhões de visualizações", "1,2 mil visualizações", "345 views", "1.2M views" → número. */
export function lerViews(t: string | undefined | null): number | null {
  if (!t) return null;
  const s = t.toLowerCase().replace(/\u00a0/g, ' ');
  const m = /([\d.,]+)\s*(mil|mi|milh[õo]es|milh[ãa]o|bi|bilh[õo]es|bilh[ãa]o|k|m|b)?\b/.exec(s);
  if (!m) return /nenhuma|no views/.test(s) ? 0 : null;
  const mult = !m[2] ? 1 : /^(mil|k)$/.test(m[2]) ? 1e3 : /^(mi|milh|m$)/.test(m[2]) || m[2] === 'm' ? 1e6 : 1e9;
  // "1.234" (milhar) x "1,2" (decimal) x "1.2" (decimal, inglês)
  let n = m[1];
  if (mult === 1) n = n.replace(/[.,]/g, '');
  else n = n.replace(/\./g, n.includes(',') ? '' : '.').replace(',', '.');
  const v = Number(n) * mult;
  return Number.isFinite(v) ? Math.round(v) : null;
}

function videosDe(dados: unknown): VideoPublico[] {
  const out: VideoPublico[] = [];
  const vistos = new Set<string>();
  percorrer(dados, (o) => {
    const lv = o.lockupViewModel as Record<string, unknown> | undefined;
    if (lv && typeof lv.contentId === 'string' && !vistos.has(lv.contentId)) {
      const meta = pegar(lv, 'metadata', 'lockupMetadataViewModel');
      const partes = (pegar(meta, 'metadata', 'contentMetadataViewModel', 'metadataRows', 0, 'metadataParts') ?? []) as Record<string, unknown>[];
      const viewsTxt = partes.map((p) => String(p.accessibilityLabel ?? pegar(p, 'text', 'content') ?? '')).find((x) => /visualiza|views/i.test(x));
      let duracao: string | null = null;
      percorrer(pegar(lv, 'contentImage'), (b) => { const t = pegar(b, 'thumbnailBadgeViewModel', 'text'); if (!duracao && typeof t === 'string' && /^\d+(:\d+)+$/.test(t)) duracao = t; });
      vistos.add(lv.contentId);
      out.push({
        id: lv.contentId, titulo: String(pegar(meta, 'title', 'content') ?? '').trim(), views: lerViews(viewsTxt),
        duracao, quando: String(pegar(partes.at(-1), 'text', 'content') ?? '') || null,
      });
    }
    const vr = o.videoRenderer as Record<string, unknown> | undefined;
    if (vr && typeof vr.videoId === 'string' && !vistos.has(vr.videoId)) {
      vistos.add(vr.videoId);
      out.push({
        id: vr.videoId, titulo: String(pegar(vr, 'title', 'runs', 0, 'text') ?? '').trim(),
        views: lerViews(String(pegar(vr, 'viewCountText', 'simpleText') ?? pegar(vr, 'viewCountText', 'runs', 0, 'text') ?? '')),
        duracao: (pegar(vr, 'lengthText', 'simpleText') as string | undefined) ?? null,
        quando: (pegar(vr, 'publishedTimeText', 'simpleText') as string | undefined) ?? null,
      });
    }
  });
  return out.filter((v) => v.titulo);
}

/** Normaliza o link do canal: @nome, /channel/UC..., /c/..., /user/... (aceita link de vídeo? não). */
export function linkDoCanal(entrada: string): string | null {
  const t = entrada.trim();
  if (/^@[\w.-]{2,}$/.test(t)) return `https://www.youtube.com/${t}`;
  const m = /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/((?:@[\w.%-]+)|(?:channel\/UC[\w-]{20,})|(?:c\/[\w.%-]+)|(?:user\/[\w.%-]+))/i.exec(t);
  return m ? `https://www.youtube.com/${m[1]}` : null;
}

export async function lerCanalPublico(entrada: string): Promise<CanalPublico> {
  const url = linkDoCanal(entrada);
  if (!url) throw new Error(`não reconheci o link do canal: ${entrada.slice(0, 80)}`);
  const html = await pagina(`${url}/videos?hl=pt&gl=BR`);
  const dados = jsonDaPagina(html, 'var ytInitialData');
  if (!dados) throw new Error('a página do canal veio sem dados (o YouTube pode ter pedido verificação)');
  let nome = '', descricao = '', avatar: string | null = null, banner: string | null = null;
  percorrer(dados, (o) => {
    const cm = o.channelMetadataRenderer as Record<string, unknown> | undefined;
    if (cm && !nome) {
      nome = String(cm.title ?? '');
      descricao = String(cm.description ?? '');
      const av = pegar(cm, 'avatar', 'thumbnails') as { url: string }[] | undefined;
      if (av?.length) avatar = av.at(-1)!.url;
    }
    const ph = o.pageHeaderViewModel as Record<string, unknown> | undefined;
    if (ph) {
      const b = pegar(ph, 'banner', 'imageBannerViewModel', 'image', 'sources') as { url: string }[] | undefined;
      if (b?.length && !banner) banner = b.at(-1)!.url;
    }
  });
  // tamanhos grandes: perfil 800px, banner 2560px
  const av = avatar as string | null, bn = banner as string | null;
  return {
    url, nome, descricao: descricao.slice(0, 2000),
    avatar: av ? av.replace(/=s\d+-/, '=s800-') : null,
    banner: bn ? bn.replace(/=w\d+-[^?]*$/, '=w2560-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj') : null, videos: videosDe(dados).slice(0, 60) };
}

/** Busca pública do YouTube (o que aparece para um tema). */
export async function buscarNoYoutube(termo: string): Promise<VideoPublico[]> {
  const html = await pagina(`https://www.youtube.com/results?search_query=${encodeURIComponent(termo)}&hl=pt&gl=BR`);
  return videosDe(jsonDaPagina(html, 'var ytInitialData')).slice(0, 25);
}

export const capaDoVideo = (id: string) => [`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`];
/** Os 3 quadros que o próprio YouTube tira do vídeo (perto de 25%, 50% e 75%). */
export const quadrosDoVideo = (id: string) => [1, 2, 3].map((n) => `https://i.ytimg.com/vi/${id}/hq${n}.jpg`);

/** Baixa uma imagem pública (até 6 MB). Devolve null se não existir. */
export async function baixarImagem(url: string): Promise<{ mime: string; b64: string; bytes: Buffer } | null> {
  try {
    const r = await fetch(url, { headers: CABECALHO, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const mime = (r.headers.get('content-type') ?? 'image/jpeg').split(';')[0];
    if (!mime.startsWith('image/')) return null;
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length < 2000 || bytes.length > 6_000_000) return null; // maxresdefault inexistente vem com ~1 KB
    return { mime, b64: bytes.toString('base64'), bytes };
  } catch {
    return null;
  }
}

/** Mediana das views: o "normal" do canal, para achar os vídeos fora da curva. */
export function foraDaCurva(videos: VideoPublico[]): (VideoPublico & { vezes: number })[] {
  const vs = videos.map((v) => v.views).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const med = vs.length ? vs[Math.floor(vs.length / 2)] || 1 : 1;
  return videos
    .map((v) => ({ ...v, vezes: v.views !== null ? Math.round((v.views / med) * 10) / 10 : 0 }))
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
}
