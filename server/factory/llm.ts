// ============================================================
// server/factory/llm.ts — modelo de linguagem dos agentes (Pauteiro, Roteirista, Auditor, conversa)
//
// Aceita QUALQUER API de IA, sem limite:
//  1. As que você cadastra no painel (Escritório → "APIs de IA"): nome, descrição, formato
//     (OpenAI/compatível, Claude ou Gemini), endereço, chave e modelos. Serve para revendas que
//     vendem vários modelos numa chave só. São tentadas primeiro, na ordem da lista.
//  2. Chaves nas variáveis da Railway: ANTHROPIC_API_KEY, GEMINI_API_KEY, OPENAI_API_KEY e as
//     outras de CONHECIDAS abaixo; ou IA_<qualquer coisa>_URL + _KEY (+ _MODEL, + _FORMATO).
// Usa todas, uma atrás da outra, e em cada uma todos os modelos da lista: se um falhar (sem
// crédito, fora do ar, recusou), tenta o próximo. CHAT_PROVIDER escolhe a primeira (ex.: openai).
// CHAT_MODEL troca o modelo da primeira; <NOME>_MODEL (ex.: OPENAI_MODEL, aceita vários separados
// por vírgula) troca os de cada uma. OPENAI_BASE_URL aponta a OpenAI para outro endereço.
// ============================================================
import { anotarFalha, anotarSucesso, ordenarPorDisponivel } from './servicos.ts';

/** Mensagem. `imagens` (só nas do usuário) vão junto para modelos que enxergam: análise de capa, banner, quadros. */
export interface Msg { role: 'user' | 'model'; text: string; imagens?: { mime: string; b64: string }[] }
export type Llm = (system: string, mensagens: Msg[], opcoes?: { json?: boolean }) => Promise<string>;

export class LlmError extends Error {
  constructor(public code: 'UNAVAILABLE' | 'FAILED', msg: string) { super(msg); }
}

export type Provedor = string;
export type Formato = 'anthropic' | 'gemini' | 'openai' | 'beatapi';
/** Uma IA pronta para chamar: url vazia = endereço oficial do formato. */
export interface Ia { id: string; nome: string; formato: Formato; url: string; chave: string; modelos: string[]; doPainel?: boolean; soBearer?: boolean }

interface Conhecida { id: string; env: string; nome: string; modelo: string; formato: Formato; url: string }
const CONHECIDAS: Conhecida[] = [
  { id: 'anthropic', env: 'ANTHROPIC_API_KEY', nome: 'Claude', modelo: 'claude-sonnet-5-5', formato: 'anthropic', url: '' },
  { id: 'gemini', env: 'GEMINI_API_KEY', nome: 'Gemini', modelo: 'gemini-3.5-flash-lite', formato: 'gemini', url: '' },
  { id: 'openai', env: 'OPENAI_API_KEY', nome: 'ChatGPT', modelo: 'gpt-4.1-mini', formato: 'openai', url: 'https://api.openai.com/v1' },
  { id: 'openrouter', env: 'OPENROUTER_API_KEY', nome: 'OpenRouter', modelo: 'openrouter/auto', formato: 'openai', url: 'https://openrouter.ai/api/v1' },
  { id: 'deepseek', env: 'DEEPSEEK_API_KEY', nome: 'DeepSeek', modelo: 'deepseek-chat', formato: 'openai', url: 'https://api.deepseek.com/v1' },
  { id: 'groq', env: 'GROQ_API_KEY', nome: 'Groq', modelo: 'llama-3.3-70b-versatile', formato: 'openai', url: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', env: 'MISTRAL_API_KEY', nome: 'Mistral', modelo: 'mistral-small-latest', formato: 'openai', url: 'https://api.mistral.ai/v1' },
  { id: 'xai', env: 'XAI_API_KEY', nome: 'Grok (xAI)', modelo: 'grok-3-mini', formato: 'openai', url: 'https://api.x.ai/v1' },
  { id: 'together', env: 'TOGETHER_API_KEY', nome: 'Together', modelo: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', formato: 'openai', url: 'https://api.together.xyz/v1' },
  { id: 'fireworks', env: 'FIREWORKS_API_KEY', nome: 'Fireworks', modelo: 'accounts/fireworks/models/llama-v3p3-70b-instruct', formato: 'openai', url: 'https://api.fireworks.ai/inference/v1' },
  { id: 'perplexity', env: 'PERPLEXITY_API_KEY', nome: 'Perplexity', modelo: 'sonar', formato: 'openai', url: 'https://api.perplexity.ai' },
  { id: 'cerebras', env: 'CEREBRAS_API_KEY', nome: 'Cerebras', modelo: 'llama-3.3-70b', formato: 'openai', url: 'https://api.cerebras.ai/v1' },
  { id: 'dashscope', env: 'DASHSCOPE_API_KEY', nome: 'Qwen (Alibaba)', modelo: 'qwen-plus', formato: 'openai', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
  { id: 'moonshot', env: 'MOONSHOT_API_KEY', nome: 'Kimi (Moonshot)', modelo: 'moonshot-v1-32k', formato: 'openai', url: 'https://api.moonshot.ai/v1' },
];

const lista = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const FORMATOS: Formato[] = ['openai', 'anthropic', 'gemini', 'beatapi'];

/** IAs das variáveis de ambiente (Railway). */
export function iasDoAmbiente(): Ia[] {
  const out: Ia[] = CONHECIDAS.filter((c) => process.env[c.env]).map((c) => ({
    id: c.id, nome: c.nome, formato: c.formato, chave: process.env[c.env] as string,
    url: (c.id === 'openai' && process.env.OPENAI_BASE_URL) || c.url,
    modelos: lista(process.env[`${c.id.toUpperCase()}_MODEL`]).length ? lista(process.env[`${c.id.toUpperCase()}_MODEL`]) : [c.modelo],
  }));
  if (process.env.BEATAPI_API_KEY) {
    const m = lista(process.env.BEATAPI_MODEL);
    out.push({ id: 'beatapi', nome: 'BeatAPI', formato: 'beatapi', url: 'https://api.beatapi.io', chave: process.env.BEATAPI_API_KEY,
      modelos: m.length ? m : ['claude-sonnet-5-5'] });
  }
  // qualquer outra: IA_<nome>_URL + IA_<nome>_KEY (+ _MODEL, _FORMATO, _NOME), sem limite de quantidade
  for (const k of Object.keys(process.env).sort()) {
    const m = /^IA_(.+)_URL$/.exec(k);
    if (!m || !process.env[k] || !process.env[`IA_${m[1]}_KEY`]) continue;
    const f = (process.env[`IA_${m[1]}_FORMATO`] ?? 'openai').toLowerCase() as Formato;
    let host = process.env[k] as string;
    try { host = new URL(host).host; } catch { /* mostra como veio */ }
    out.push({ id: `ia_${m[1].toLowerCase()}`, nome: process.env[`IA_${m[1]}_NOME`] || `IA ${m[1]} (${host})`,
      formato: FORMATOS.includes(f) ? f : 'openai', url: process.env[k] as string,
      chave: process.env[`IA_${m[1]}_KEY`] as string, modelos: lista(process.env[`IA_${m[1]}_MODEL`]) });
  }
  return out;
}

/** IAs cadastradas no painel (banco). Sem banco ou com erro: nenhuma. */
async function iasDoPainel(): Promise<Ia[]> {
  if (!process.env.DATABASE_URL) return [];
  try {
    const { apisAtivas } = await import('./ia-apis.ts');
    return (await apisAtivas('texto')).flatMap((a) => a.formato === 'elevenlabs' ? [] : [{
      id: a.id, nome: a.nome, formato: a.formato, url: a.url, chave: a.chave, modelos: a.modelos, doPainel: true }]);
  } catch {
    return [];
  }
}

/** Todas as IAs disponíveis, na ordem em que serão tentadas (as sem crédito há pouco vão para o fim). */
export async function ias(): Promise<Ia[]> {
  const todas = ordenarPorDisponivel([...(await iasDoPainel()), ...iasDoAmbiente()]);
  const forcado = process.env.CHAT_PROVIDER?.toLowerCase();
  const i = forcado ? todas.findIndex((x) => x.id === forcado) : -1;
  if (i > 0) todas.unshift(...todas.splice(i, 1));
  const cm = process.env.CHAT_MODEL;
  if (cm && todas[0] && !todas[0].doPainel && !lista(process.env[`${todas[0].id.toUpperCase()}_MODEL`]).length) todas[0] = { ...todas[0], modelos: [cm] };
  return todas;
}

/** A IA que será tentada primeiro (null = nenhuma). */
export async function provedor(): Promise<Provedor | null> {
  return (await ias())[0]?.id ?? null;
}

export const SEM_IA = 'nenhuma IA configurada: cadastre uma API em "APIs de IA" no painel, ou ponha uma chave nas variáveis da Railway (ex.: GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY)';

/** Junta mensagens seguidas do mesmo autor (as APIs exigem alternância) e garante que a primeira é do usuário. */
export function normalizar(msgs: Msg[]): Msg[] {
  const out: Msg[] = [];
  for (const m of msgs) {
    const t = m.text.trim();
    if (!t) continue;
    const ult = out.at(-1);
    if (ult && ult.role === m.role) {
      ult.text += `\n\n${t}`;
      if (m.imagens?.length) ult.imagens = [...(ult.imagens ?? []), ...m.imagens];
    } else out.push({ role: m.role, text: t, ...(m.imagens?.length ? { imagens: [...m.imagens] } : {}) });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

async function chamar(url: string, init: RequestInit): Promise<unknown> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
  } catch (e) {
    throw new LlmError('FAILED', `sem resposta do modelo: ${(e as Error).message}`);
  }
  if (!r.ok) throw new LlmError('FAILED', `modelo recusou (${r.status}): ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

/** Endereço de texto da BeatAPI (api.beatapi.io → direct.beatapi.io; qualquer outro endereço fica como está). */
export const textoBeatapi = (url: string) => {
  const u = (url || 'https://api.beatapi.io').replace(/\/+$/, '').replace(/\/v1$/, '');
  return u.replace('//api.beatapi.io', '//direct.beatapi.io').replace('//api-asia.beatapi.io', '//direct.beatapi.io');
};

/** Chama uma IA com um modelo. Devolve o texto (vazio se a IA não respondeu nada). */
export async function perguntar(d: Ia, modelo: string, system: string, msgs: Msg[], json = false): Promise<string> {
  if (d.formato === 'beatapi') {
    // texto da BeatAPI sai pelo endereço "direct": Claude só pelo formato Messages, o resto pelo formato OpenAI
    const raiz = textoBeatapi(d.url);
    const claude = /^claude/i.test(modelo);
    return perguntar({ ...d, soBearer: true, formato: claude ? 'anthropic' : 'openai', url: claude ? raiz : `${raiz}/v1` }, modelo, system, msgs, json);
  }
  const propria = Boolean(d.url) && !CONHECIDAS.some((c) => c.url && c.url === d.url);
  const base = d.url.replace(/\/+$/, '');
  if (d.formato === 'gemini') {
    const raiz = base || 'https://generativelanguage.googleapis.com/v1beta';
    const j = (await chamar(`${raiz}/models/${modelo}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': d.chave, ...(propria ? { Authorization: `Bearer ${d.chave}` } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs.map((m) => ({ role: m.role, parts: [...(m.imagens ?? []).map((i) => ({ inline_data: { mime_type: i.mime, data: i.b64 } })), { text: m.text }] })),
        generationConfig: { temperature: 0.9, ...(json ? { responseMimeType: 'application/json' } : {}) },
      }),
    })) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? '').join('').trim();
  }
  const sistema = json ? `${system}\n\nResponda SOMENTE com JSON válido, sem texto antes ou depois.` : system;
  if (d.formato === 'anthropic') {
    const raiz = base || 'https://api.anthropic.com';
    const url = /\/messages$/.test(raiz) ? raiz : /\/v1$/.test(raiz) ? `${raiz}/messages` : `${raiz}/v1/messages`;
    const j = (await chamar(url, {
      method: 'POST',
      headers: { ...(d.soBearer ? {} : { 'x-api-key': d.chave }), ...(propria || d.soBearer ? { Authorization: `Bearer ${d.chave}` } : {}), 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelo,
        max_tokens: 8000,
        system: sistema,
        messages: msgs.map((m) => ({
          role: m.role === 'model' ? 'assistant' : 'user',
          content: m.imagens?.length ? [...m.imagens.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.b64 } })), { type: 'text', text: m.text }] : m.text,
        })),
      }),
    })) as { content?: { type: string; text?: string }[] };
    return (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('').trim();
  }
  // Formato da OpenAI: OpenAI e todas as compatíveis (revendas, OpenRouter, DeepSeek, Groq…)
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
  const j = (await chamar(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${d.chave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(modelo ? { model: modelo } : {}),
      temperature: 0.9,
      messages: [{ role: 'system', content: sistema }, ...msgs.map((m) => ({
        role: m.role === 'model' ? 'assistant' : 'user',
        content: m.imagens?.length ? [...m.imagens.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.b64}` } })), { type: 'text', text: m.text }] : m.text,
      }))],
    }),
  })) as { choices?: { message?: { content?: string | null } }[] };
  return (j.choices?.[0]?.message?.content ?? '').trim();
}

export const llm: Llm = async (system, mensagens, opcoes = {}) => {
  const todas = await ias();
  if (!todas.length) throw new LlmError('UNAVAILABLE', SEM_IA);
  const msgs = normalizar(mensagens);
  if (!msgs.length) throw new LlmError('FAILED', 'sem mensagem para responder');

  const erros: string[] = [];
  for (const d of todas) {
    for (const modelo of d.modelos.length ? d.modelos : ['']) {
      const quem = modelo ? `${d.nome} (${modelo})` : d.nome;
      try {
        const texto = await perguntar(d, modelo, system, msgs, Boolean(opcoes.json));
        if (texto) {
          anotarSucesso(d.id);
          if (erros.length) console.warn(`[ia] continuou com ${quem} depois de: ${erros.join(' | ')}`);
          return texto;
        }
        erros.push(`${quem}: resposta vazia ou bloqueada`);
      } catch (e) {
        anotarFalha(d.id, (e as Error).message);
        erros.push(`${quem}: ${(e as Error).message}`);
      }
    }
  }
  throw new LlmError('FAILED', erros.length === 1 ? erros[0] : `todas as IAs falharam — ${erros.join(' | ')}`);
};

/** Tira cercas de código e pega o primeiro objeto JSON da resposta. */
export function lerJson(texto: string): unknown {
  const limpo = texto.replace(/```(?:json)?/gi, '').trim();
  const ini = limpo.indexOf('{');
  const fim = limpo.lastIndexOf('}');
  if (ini < 0 || fim <= ini) throw new LlmError('FAILED', 'a resposta do modelo não veio no formato esperado');
  try {
    return JSON.parse(limpo.slice(ini, fim + 1));
  } catch {
    throw new LlmError('FAILED', 'a resposta do modelo não veio no formato esperado');
  }
}
