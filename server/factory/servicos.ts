// ============================================================
// server/factory/servicos.ts — narração e imagens sem ficar preso a uma API
//
// Narração: primeiro a sua conta da ElevenLabs (CLONE_API_KEY, com a voz do canal), depois as APIs
// cadastradas no painel que servem para "narração" (formato ElevenLabs/compatível ou OpenAI), na
// ordem da lista. Um vídeo é narrado inteiro pela mesma API: se ela falhar no meio, a narração
// recomeça do zero na próxima, para a voz não mudar no meio do vídeo.
// Imagens: as APIs do painel que servem para "imagens" (formato Gemini ou OpenAI), depois a
// GEMINI_API_KEY da Railway. Cada imagem tenta a lista de cima para baixo.
// API que acabou o crédito ou recusou a chave fica 15 min de lado (não gasta tempo tentando).
// ============================================================

import { chaveElevenLabs } from './chaves.ts';

export type Aspecto = '16:9' | '1:1';
export interface ImagemGerada { bytes: Buffer; mime: string }

// ---------- API sem crédito fica de lado por um tempo ----------
const deLado = new Map<string, number>();
const PAUSA_MS = 15 * 60_000;
export const semCredito = (msg: string) =>
  /\b(401|402|403|429)\b|quota|credit|cr[eé]dito|saldo|insufficient|billing|payment|exceeded|limit/i.test(msg);
export function anotarFalha(id: string, msg: string): void {
  if (semCredito(msg)) deLado.set(id, Date.now() + PAUSA_MS);
}
export const anotarSucesso = (id: string) => { deLado.delete(id); };
/** Põe no fim da fila quem está de lado (continua lá, como último recurso). */
export function ordenarPorDisponivel<T extends { id: string }>(lista: T[]): T[] {
  const agora = Date.now();
  const livre = (x: T) => (deLado.get(x.id) ?? 0) <= agora;
  return [...lista.filter(livre), ...lista.filter((x) => !livre(x))];
}
export const limparPausas = () => deLado.clear();

async function painel(servico: 'voz' | 'imagem') {
  if (!process.env.DATABASE_URL) return [];
  try {
    const { apisAtivas } = await import('./ia-apis.ts');
    return await apisAtivas(servico);
  } catch {
    return [];
  }
}

async function pedir(url: string, init: RequestInit, ms: number): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new Error(`sem resposta: ${(e as Error).message}`, { cause: e });
  }
  if (!r.ok) throw new Error(`recusou (${r.status}): ${(await r.text()).slice(0, 200)}`);
  return r;
}
const semBarra = (u: string) => u.replace(/\/+$/, '');

// ---------- BeatAPI: imagens e voz são tarefas (cria, espera, baixa) ----------
const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const BEAT = 'https://api.beatapi.io';

/** Cria a tarefa, espera ficar pronta e devolve o arquivo. Conta grátis: 1 pedido por minuto, então espera e tenta uma vez de novo. */
export async function tarefaBeatapi(base: string, chave: string, rota: '/v1/images/tasks' | '/v1/audios/tasks', corpo: Record<string, unknown>): Promise<{ bytes: Buffer; mime: string }> {
  const raiz = semBarra(base || BEAT).replace(/\/v1$/, '');
  const cab = { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' };
  type Criada = { data?: { id?: string; poll_after_seconds?: number } };
  let criada: Criada | undefined;
  for (let tentativa = 0; tentativa < 2 && !criada; tentativa++) {
    try {
      criada = (await (await pedir(`${raiz}${rota}`, { method: 'POST', headers: cab, body: JSON.stringify(corpo) }, 60_000)).json()) as Criada;
    } catch (e) {
      const m = (e as Error).message;
      const espera = /rate_limit_exceeded/.test(m) ? Number(/"retry_after_seconds":\s*(\d+)/.exec(m)?.[1] ?? 60) : 0;
      if (!espera || tentativa === 1 || espera > 90) throw e;
      await dormir((espera + 1) * 1000);
    }
  }
  const id = criada?.data?.id;
  if (!id) throw new Error('a BeatAPI não devolveu o número da tarefa');
  let espera = (criada?.data?.poll_after_seconds ?? 5) * 1000;
  const limite = Date.now() + 8 * 60_000;
  while (Date.now() < limite) {
    await dormir(espera);
    const t = (await (await pedir(`${raiz}/v1/tasks/${id}`, { headers: { Authorization: `Bearer ${chave}` } }, 30_000)).json()) as {
      data?: { status?: string; poll_after_seconds?: number; error?: { message?: string }; output?: { media?: { url?: string }[] } } };
    const d = t.data;
    if (d?.status === 'succeeded') {
      const url = d.output?.media?.[0]?.url;
      if (!url) throw new Error('a BeatAPI terminou mas não devolveu o arquivo');
      const arq = await pedir(url, {}, 120_000);
      const bytes = Buffer.from(await arq.arrayBuffer());
      return { bytes, mime: arq.headers.get('content-type')?.split(';')[0] || '' };
    }
    if (d?.status === 'failed') throw new Error(`a BeatAPI falhou: ${d.error?.message ?? 'sem motivo'}`);
    espera = (d?.poll_after_seconds ?? 5) * 1000;
  }
  throw new Error('a BeatAPI demorou mais de 8 minutos');
}

// ---------- Narração ----------
export interface FonteVoz { id: string; nome: string; tipo: 'conta' | 'elevenlabs' | 'openai' | 'beatapi'; url: string; chave: string; modelos: string[]; voz: string }

export async function fontesDeVoz(provedorDoCanal = 'elevenlabs'): Promise<FonteVoz[]> {
  const out: FonteVoz[] = [];
  if (chaveElevenLabs() && provedorDoCanal === 'elevenlabs') {
    out.push({ id: 'elevenlabs', nome: 'ElevenLabs (sua conta)', tipo: 'conta', url: '', chave: '', modelos: [''], voz: '' });
  }
  for (const a of await painel('voz')) {
    if (a.formato !== 'elevenlabs' && a.formato !== 'openai' && a.formato !== 'beatapi') continue;
    out.push({ id: a.id, nome: a.nome, tipo: a.formato, url: a.url, chave: a.chave, modelos: a.modelosVoz.length ? a.modelosVoz : [''], voz: a.voz });
  }
  if (process.env.BEATAPI_API_KEY) {
    out.push({ id: 'beatapi', nome: 'BeatAPI', tipo: 'beatapi', url: BEAT, chave: process.env.BEATAPI_API_KEY,
      modelos: [process.env.BEATAPI_VOICE_MODEL || 'seed-tts-3.0'], voz: process.env.BEATAPI_VOICE || '' });
  }
  return ordenarPorDisponivel(out);
}

/** Voz padrão da BeatAPI para narrar em português do Brasil. */
export const VOZ_BEATAPI_PADRAO = 'arthur_pt_br';

/** Sintetiza um trecho numa fonte. vozDoCanal = o ID da voz salva no canal (ElevenLabs). */
export async function falar(f: FonteVoz, modelo: string, vozDoCanal: string, texto: string): Promise<Buffer> {
  if (f.tipo === 'conta') return (await import('./voiceClone.ts')).synth(vozDoCanal, texto);
  if (f.tipo === 'beatapi') {
    const voz = f.voz || VOZ_BEATAPI_PADRAO;
    const idioma = /_pt_br$/i.test(voz) ? 'pt-BR' : /_en$/i.test(voz) ? 'en' : undefined;
    const r = await tarefaBeatapi(f.url, f.chave, '/v1/audios/tasks', {
      model: modelo || 'seed-tts-3.0', prompt: texto, voice: voz, ...(idioma ? { language: idioma } : {}), sample_rate: 44100,
    });
    if (r.bytes.length < 100) throw new Error('áudio vazio');
    return r.bytes;
  }
  if (f.tipo === 'openai') {
    const r = await pedir(`${semBarra(f.url)}/audio/speech`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${f.chave}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelo || 'tts-1', voice: f.voz || 'onyx', input: texto, response_format: 'mp3' }),
    }, 120_000);
    return lerAudio(r);
  }
  // formato ElevenLabs (a própria ElevenLabs ou uma revenda que imita a API dela)
  const base = semBarra(f.url);
  const raiz = /\/v1$/.test(base) ? base : `${base}/v1`;
  const r = await pedir(`${raiz}/text-to-speech/${encodeURIComponent(f.voz || vozDoCanal)}`, {
    method: 'POST',
    headers: { 'xi-api-key': f.chave, Authorization: `Bearer ${f.chave}`, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: texto,
      model_id: modelo || 'eleven_multilingual_v2',
      voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.2, use_speaker_boost: true },
    }),
  }, 120_000);
  return lerAudio(r);
}

/** Áudio direto, ou JSON com o áudio em base64 (algumas revendas devolvem assim). */
async function lerAudio(r: Response): Promise<Buffer> {
  if ((r.headers.get('content-type') ?? '').includes('json')) {
    const j = (await r.json()) as Record<string, unknown>;
    const b64 = [j.audio_base64, j.audio, j.data, (j.data as Record<string, unknown> | undefined)?.audio].find((x) => typeof x === 'string') as string | undefined;
    if (b64?.startsWith('http')) return Buffer.from(await (await pedir(b64, {}, 120_000)).arrayBuffer());
    if (!b64) throw new Error('a API não devolveu áudio');
    return Buffer.from(b64, 'base64');
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 100) throw new Error('áudio vazio');
  return buf;
}

/**
 * Narra todos os trechos com a primeira fonte que der conta do vídeo inteiro.
 * aoGastar é chamado a cada trecho pronto (para registrar custo).
 */
export async function narrarComTroca(trechos: string[], vozDoCanal: string, provedorDoCanal: string,
  aoGastar: (chars: number) => Promise<void> = async () => {}): Promise<{ audio: Buffer; via: string }> {
  const fontes = await fontesDeVoz(provedorDoCanal);
  if (!fontes.length) throw new Error('nenhuma API de narração: ponha a CLONE_API_KEY (ElevenLabs) na Railway ou cadastre uma API marcada como "Narração" no painel');
  const erros: string[] = [];
  for (const f of fontes) {
    for (const modelo of f.modelos) {
      const quem = modelo ? `${f.nome} (${modelo})` : f.nome;
      try {
        const audios: Buffer[] = [];
        for (const t of trechos) {
          audios.push(await falar(f, modelo, vozDoCanal, t));
          await aoGastar(t.length);
        }
        anotarSucesso(f.id);
        if (erros.length) console.warn(`[narração] continuou com ${quem} depois de: ${erros.join(' | ')}`);
        return { audio: Buffer.concat(audios), via: quem };
      } catch (e) {
        const msg = (e as Error).message;
        anotarFalha(f.id, msg);
        erros.push(`${quem}: ${msg}`);
      }
    }
  }
  throw new Error(`todas as APIs de narração falharam — ${erros.join(' | ')}`);
}

// ---------- Imagens ----------
export interface FonteImagem { id: string; nome: string; formato: 'gemini' | 'openai' | 'beatapi'; url: string; chave: string; modelos: string[] }

const modeloGemini = () => process.env.IMAGE_MODEL || 'gemini-2.5-flash-image';

export async function fontesDeImagem(): Promise<FonteImagem[]> {
  const out: FonteImagem[] = [];
  for (const a of await painel('imagem')) {
    if (a.formato !== 'gemini' && a.formato !== 'openai' && a.formato !== 'beatapi') continue;
    out.push({ id: a.id, nome: a.nome, formato: a.formato, url: a.url, chave: a.chave,
      modelos: a.modelosImagem.length ? a.modelosImagem : [a.formato === 'gemini' ? modeloGemini() : a.formato === 'beatapi' ? 'nano-banana-2' : 'gpt-image-1'] });
  }
  if (process.env.BEATAPI_API_KEY) {
    const m = (process.env.BEATAPI_IMAGE_MODEL ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    out.push({ id: 'beatapi', nome: 'BeatAPI', formato: 'beatapi', url: BEAT, chave: process.env.BEATAPI_API_KEY, modelos: m.length ? m : ['nano-banana-2'] });
  }
  if (process.env.GEMINI_API_KEY) {
    out.push({ id: 'gemini', nome: 'Gemini (chave da Railway)', formato: 'gemini', url: '', chave: process.env.GEMINI_API_KEY, modelos: [modeloGemini()] });
  }
  return ordenarPorDisponivel(out);
}

interface RespostaGemini {
  candidates?: { finishReason?: string; content?: { parts?: { inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[] } }[];
  promptFeedback?: { blockReason?: string };
}
export function lerRespostaGemini(j: RespostaGemini): ImagemGerada {
  for (const p of j.candidates?.[0]?.content?.parts ?? []) {
    const d = p.inlineData ?? (p.inline_data ? { mimeType: p.inline_data.mime_type, data: p.inline_data.data } : undefined);
    if (d?.data) return { bytes: Buffer.from(d.data, 'base64'), mime: d.mimeType || 'image/png' };
  }
  const motivo = j.promptFeedback?.blockReason ?? j.candidates?.[0]?.finishReason ?? 'sem imagem na resposta';
  throw new Error(`img bloqueada: ${motivo}`);
}

const tipoDaImagem = (b: Buffer) =>
  b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.subarray(0, 4).toString() === 'RIFF' ? 'image/webp' : 'image/png';

export async function gerarImagemCom(f: FonteImagem, modelo: string, prompt: string, aspecto: Aspecto = '16:9'): Promise<ImagemGerada> {
  if (f.formato === 'beatapi') {
    const corpo = { model: modelo, prompt: prompt.slice(0, 5000), aspect_ratio: aspecto, output_format: 'png' };
    let r: { bytes: Buffer; mime: string };
    try {
      r = await tarefaBeatapi(f.url, f.chave, '/v1/images/tasks', corpo);
    } catch (e) {
      // modelo que não aceita esse formato de tela: tenta sem escolher o formato
      if (!/aspect_ratio/i.test((e as Error).message)) throw e;
      const { aspect_ratio: _tirado, ...semFormato } = corpo;
      r = await tarefaBeatapi(f.url, f.chave, '/v1/images/tasks', semFormato);
    }
    return { bytes: r.bytes, mime: r.mime || tipoDaImagem(r.bytes) };
  }
  if (f.formato === 'gemini') {
    const raiz = semBarra(f.url) || 'https://generativelanguage.googleapis.com/v1beta';
    const r = await pedir(`${raiz}/models/${modelo}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': f.chave, ...(f.url ? { Authorization: `Bearer ${f.chave}` } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspecto } },
      }),
    }, 120_000);
    return lerRespostaGemini((await r.json()) as RespostaGemini);
  }
  const tamanho = aspecto === '1:1' ? '1024x1024' : /dall-e-3/i.test(modelo) ? '1792x1024' : '1536x1024';
  const r = await pedir(`${semBarra(f.url)}/images/generations`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${f.chave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelo, prompt, n: 1, size: tamanho }),
  }, 180_000);
  const j = (await r.json()) as { data?: { b64_json?: string; url?: string }[] };
  const d = j.data?.[0];
  if (d?.b64_json) {
    const bytes = Buffer.from(d.b64_json, 'base64');
    return { bytes, mime: tipoDaImagem(bytes) };
  }
  if (d?.url) {
    const img = await pedir(d.url, {}, 120_000);
    const bytes = Buffer.from(await img.arrayBuffer());
    return { bytes, mime: img.headers.get('content-type')?.split(';')[0] || tipoDaImagem(bytes) };
  }
  throw new Error('a API não devolveu imagem');
}

/** Gera uma imagem tentando as APIs de imagem de cima para baixo. */
export async function gerarImagemComTroca(prompt: string, aspecto: Aspecto = '16:9'): Promise<ImagemGerada> {
  const fontes = await fontesDeImagem();
  if (!fontes.length) throw Object.assign(new Error('nenhuma API de imagem: ponha a GEMINI_API_KEY na Railway ou cadastre uma API marcada como "Imagens" no painel'), { semFonte: true });
  const erros: string[] = [];
  for (const f of fontes) {
    for (const modelo of f.modelos) {
      try {
        const img = await gerarImagemCom(f, modelo, prompt, aspecto);
        anotarSucesso(f.id);
        return img;
      } catch (e) {
        const msg = (e as Error).message;
        anotarFalha(f.id, msg);
        erros.push(`${f.nome} (${modelo}): ${msg}`);
      }
    }
  }
  throw new Error(`todas as APIs de imagem falharam — ${erros.join(' | ')}`);
}

export async function temImagem(): Promise<boolean> {
  return (await fontesDeImagem()).length > 0;
}
