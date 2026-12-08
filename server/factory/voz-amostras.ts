// ============================================================
// server/factory/voz-amostras.ts — o Mordomo gera amostras de voz (10 s) no estilo que você pediu
//
// - estilo em palavras ("homem calmo", "mulher de voz grossa") → filtros da biblioteca de vozes do ElevenLabs
// - 5 vozes por lote, nunca repete uma voz já ouvida; cada amostra vai para Pastas → canal → voz
// - você aprova uma: ela vira a voz fixa do canal (o Narrador passa a usar)
// ============================================================
import { pool } from './db.ts';
import { chaveElevenLabs } from './chaves.ts';
import { salvarNoCanal } from './pastas.ts';
import { setVoice } from './voices.ts';
import { falar, recado } from './conversas.ts';
import { trabalhando } from '../presenca.ts';
import { slugify } from './store.ts';

export interface Amostra { voiceId: string; nome: string; arquivo: string; lote: number; descricao: string }
export interface Filtros { gender?: 'male' | 'female'; age?: 'young' | 'middle_aged' | 'old'; termos: string[] }

const IDIOMAS: Record<string, { lang: string; accent?: string }> = {
  português: { lang: 'pt', accent: 'brazilian' }, inglês: { lang: 'en' }, espanhol: { lang: 'es' }, alemão: { lang: 'de' }, francês: { lang: 'fr' }, italiano: { lang: 'it' },
};

/** "homem calmo de voz grossa" → { gender: male, termos: [calm, deep] } */
export function filtrosDoEstilo(estilo: string): Filtros {
  const s = estilo.toLowerCase();
  const f: Filtros = { termos: [] };
  if (/\b(homem|masculin|rapaz|senhor|garoto)/.test(s)) f.gender = 'male';
  if (/\b(mulher|feminin|moça|senhora|garota)/.test(s)) f.gender = 'female';
  if (/\b(jovem|novo|nova|adolescente)/.test(s)) f.age = 'young';
  else if (/\b(velh|idos|anci)/.test(s)) f.age = 'old';
  else if (/\b(madur|adult|meia.idade)/.test(s)) f.age = 'middle_aged';
  const mapa: [RegExp, string][] = [
    [/gross|grave|profund|encorpad/, 'deep'], [/calm|tranquil|suave|serena/, 'calm'], [/dram[aá]tic|intens|tens/, 'dramatic'],
    [/rouc|[aá]sper/, 'raspy'], [/s[eé]ri|sóbri/, 'serious'], [/misteri|sombri|escur/, 'mysterious'], [/en[eé]rgic|anima|empolg/, 'energetic'],
    [/narra|document|hist[oó]ri/, 'narrator'], [/quent|acolhed/, 'warm'], [/autorit|firme|confiant/, 'confident'], [/sussur/, 'whisper'],
  ];
  for (const [re, t] of mapa) if (re.test(s)) f.termos.push(t);
  return f;
}

interface VozLib { voice_id: string; name: string; description?: string; descriptive?: string; age?: string; gender?: string; accent?: string; use_case?: string }

async function el(caminho: string, init: RequestInit = {}): Promise<Response> {
  const chave = chaveElevenLabs();
  if (!chave) throw new Error('falta a chave do ElevenLabs na Railway (variável "Elevenlabs")');
  return fetch(`https://api.elevenlabs.io${caminho}`, { ...init, headers: { 'xi-api-key': chave, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(60_000) });
}

/** Procura vozes na biblioteca pública do ElevenLabs (do mais exato para o mais amplo). */
export async function procurarVozes(f: Filtros, idioma: string, evitar: Set<string>, quantas = 5): Promise<VozLib[]> {
  const id = IDIOMAS[idioma.toLowerCase()] ?? IDIOMAS.português;
  const achadas: VozLib[] = [];
  const tentativas = [
    { ...f, termos: f.termos }, { ...f, termos: f.termos.slice(0, 1) }, { ...f, termos: [] }, { gender: f.gender, termos: [] },
  ];
  for (const t of tentativas) {
    const q = new URLSearchParams({ page_size: '40', language: id.lang, sort: 'trending' });
    if (t.gender) q.set('gender', t.gender);
    if ('age' in t && t.age) q.set('age', t.age);
    if (id.accent && t === tentativas[0]) q.set('accent', id.accent);
    if (t.termos.length) q.set('search', t.termos.join(' '));
    const r = await el(`/v1/shared-voices?${q}`);
    if (!r.ok) throw new Error(`biblioteca de vozes recusou (${r.status}): ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { voices?: VozLib[] };
    for (const v of j.voices ?? []) {
      if (evitar.has(v.voice_id) || achadas.some((a) => a.voice_id === v.voice_id)) continue;
      achadas.push(v);
      if (achadas.length >= quantas) return achadas;
    }
  }
  return achadas;
}

export async function falarAmostra(voiceId: string, texto: string): Promise<Buffer> {
  const r = await el(`/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text: texto, model_id: process.env.ELEVEN_MODEL || 'eleven_multilingual_v2' }),
  });
  if (!r.ok) {
    const corpo = (await r.text()).slice(0, 300);
    if (/quota_exceeded/.test(corpo)) throw new Error('a conta do ElevenLabs está sem créditos para gerar a amostra');
    if (/missing_permissions|text_to_speech/.test(corpo)) throw new Error('a chave do ElevenLabs está sem a permissão "Text to Speech": ative em ElevenLabs → Developers → API Keys');
    throw new Error(`ElevenLabs recusou a amostra (${r.status}): ${corpo}`);
  }
  return Buffer.from(await r.arrayBuffer());
}

/** Frase de ~10 s no tom do canal. */
export function textoDaAmostra(nicho: string, idioma: string): string {
  if (/ingl/i.test(idioma)) return `Day one. Everything changed in a single night, and nobody was ready for what came next. This is how I survived.`;
  if (/espanh/i.test(idioma)) return `Día uno. Todo cambió en una sola noche, y nadie estaba preparado para lo que vino después. Así es como sobreviví.`;
  return /zumbi|apocal|sobreviv/i.test(nicho)
    ? 'Dia um. A cidade caiu numa única noite, e ninguém estava pronto para o que veio depois. Essa é a história de como eu sobrevivi.'
    : `Essa história começa num dia comum. Ninguém imaginava o que estava prestes a acontecer, e o que vem a seguir vai mudar tudo.`;
}

/** Gera um lote de amostras (5 vozes novas). */
export async function gerarAmostras(canalId: string, estilo?: string, quantas = 5): Promise<Amostra[]> {
  const { rows } = await pool.query<{ name: string; niche: string | null; idioma: string | null; voz_estilo: string | null; voz_amostras: Amostra[] }>(
    `SELECT name, niche, idioma, voz_estilo, voz_amostras FROM channels WHERE id = $1 AND active`, [canalId]);
  const c = rows[0];
  if (!c) throw new Error('canal inexistente');
  const pedido = (estilo ?? c.voz_estilo ?? '').trim();
  if (estilo && estilo.trim() !== c.voz_estilo) await pool.query(`UPDATE channels SET voz_estilo = $2 WHERE id = $1`, [canalId, estilo.trim().slice(0, 200)]);
  const ja = c.voz_amostras ?? [];
  const lote = (ja.reduce((m, a) => Math.max(m, a.lote), 0) || 0) + 1;
  return trabalhando('mordomo', c.name, 'Gerando amostras de voz', async () => {
    const vozes = await procurarVozes(filtrosDoEstilo(pedido), c.idioma ?? 'Português', new Set(ja.map((a) => a.voiceId)), quantas);
    if (!vozes.length) throw new Error('não achei vozes com esse estilo na biblioteca do ElevenLabs; tente descrever de outro jeito');
    const texto = textoDaAmostra(c.niche ?? '', c.idioma ?? 'Português');
    const novas: Amostra[] = [];
    for (const [i, v] of vozes.entries()) {
      try {
        const mp3 = await falarAmostra(v.voice_id, texto);
        const arquivo = `amostra-${lote}-${i + 1}-${slugify(v.name, 30)}.mp3`;
        await salvarNoCanal(canalId, 'voz', arquivo, mp3);
        novas.push({ voiceId: v.voice_id, nome: v.name, arquivo, lote, descricao: [v.gender, v.age, v.descriptive, v.accent, v.description].filter(Boolean).join(', ').slice(0, 200) });
      } catch (e) {
        if (!novas.length && i === 0 && /permiss|créditos/i.test((e as Error).message)) throw e;
        console.error(`[voz] amostra ${v.voice_id}: ${(e as Error).message}`);
      }
    }
    if (!novas.length) throw new Error('nenhuma amostra ficou pronta (veja o log)');
    await pool.query(`UPDATE channels SET voz_amostras = voz_amostras || $2::jsonb, aprovacoes = aprovacoes || '{"voz":"pendente"}'::jsonb WHERE id = $1`, [canalId, JSON.stringify(novas)]);
    await falar(canalId, 'mordomo', `Fiz ${novas.length} amostras de voz${pedido ? ` no estilo "${pedido}"` : ''} (lote ${lote}): ${novas.map((n, k) => `${k + 1}) ${n.nome}`).join(' · ')}. Ouça em Pastas → ${c.name} → voz e aprove a que gostar, ou peça mais amostras.`);
    return novas;
  });
}

/** Você aprovou uma amostra: ela vira a voz fixa do canal. */
export async function aprovarVoz(canalId: string, voiceId: string): Promise<Amostra> {
  const { rows } = await pool.query<{ voz_amostras: Amostra[] }>(`SELECT voz_amostras FROM channels WHERE id = $1`, [canalId]);
  const a = (rows[0]?.voz_amostras ?? []).find((x) => x.voiceId === voiceId);
  if (!a) throw new Error('essa amostra não existe neste canal');
  await setVoice(canalId, { provider: 'elevenlabs', voiceId, rate: 1, pitch: 0, breathMs: 220 });
  await pool.query(`UPDATE channels SET aprovacoes = aprovacoes || '{"voz":"aprovado"}'::jsonb WHERE id = $1`, [canalId]);
  await recado(canalId, 'mordomo', 'narrador', `O dono aprovou a voz "${a.nome}". Ela é a voz fixa do canal a partir de agora.`).catch(() => {});
  return a;
}
