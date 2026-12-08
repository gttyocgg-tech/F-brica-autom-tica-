// ============================================================
// server/factory/llm.ts — modelo de linguagem dos agentes (Pauteiro, Roteirista, Auditor, conversa)
//
// Aceita qualquer IA. Usa todas as que tiverem chave, uma atrás da outra: se uma falhar (sem
// crédito, fora do ar, recusou), tenta a próxima. Chaves conhecidas (variáveis da Railway):
//   ANTHROPIC_API_KEY · GEMINI_API_KEY · OPENAI_API_KEY · OPENROUTER_API_KEY · DEEPSEEK_API_KEY
//   GROQ_API_KEY · MISTRAL_API_KEY · XAI_API_KEY · TOGETHER_API_KEY · FIREWORKS_API_KEY
//   PERPLEXITY_API_KEY · CEREBRAS_API_KEY · DASHSCOPE_API_KEY · MOONSHOT_API_KEY
// Qualquer outra API no formato da OpenAI (/chat/completions): IA_1_URL + IA_1_KEY + IA_1_MODEL
// (e IA_2_…, até IA_9_…). CHAT_PROVIDER escolhe a primeira (ex.: openai, ia_1). CHAT_MODEL troca
// o modelo da primeira; <NOME>_MODEL (ex.: OPENAI_MODEL) troca o de cada uma. OPENAI_BASE_URL
// também aponta a OpenAI para outro endereço.
// ============================================================
export interface Msg { role: 'user' | 'model'; text: string }
export type Llm = (system: string, mensagens: Msg[], opcoes?: { json?: boolean }) => Promise<string>;

export class LlmError extends Error {
  constructor(public code: 'UNAVAILABLE' | 'FAILED', msg: string) { super(msg); }
}

export type Provedor = string;
type Formato = 'anthropic' | 'gemini' | 'openai';
interface Def { id: string; chave: string; nome: string; modelo: string; formato: Formato; base?: string }

const CONHECIDAS: Def[] = [
  { id: 'anthropic', chave: 'ANTHROPIC_API_KEY', nome: 'Claude', modelo: 'claude-sonnet-5-5', formato: 'anthropic' },
  { id: 'gemini', chave: 'GEMINI_API_KEY', nome: 'Gemini', modelo: 'gemini-2.5-flash', formato: 'gemini' },
  { id: 'openai', chave: 'OPENAI_API_KEY', nome: 'ChatGPT', modelo: 'gpt-4.1-mini', formato: 'openai', base: 'https://api.openai.com/v1' },
  { id: 'openrouter', chave: 'OPENROUTER_API_KEY', nome: 'OpenRouter', modelo: 'openrouter/auto', formato: 'openai', base: 'https://openrouter.ai/api/v1' },
  { id: 'deepseek', chave: 'DEEPSEEK_API_KEY', nome: 'DeepSeek', modelo: 'deepseek-chat', formato: 'openai', base: 'https://api.deepseek.com/v1' },
  { id: 'groq', chave: 'GROQ_API_KEY', nome: 'Groq', modelo: 'llama-3.3-70b-versatile', formato: 'openai', base: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', chave: 'MISTRAL_API_KEY', nome: 'Mistral', modelo: 'mistral-small-latest', formato: 'openai', base: 'https://api.mistral.ai/v1' },
  { id: 'xai', chave: 'XAI_API_KEY', nome: 'Grok (xAI)', modelo: 'grok-3-mini', formato: 'openai', base: 'https://api.x.ai/v1' },
  { id: 'together', chave: 'TOGETHER_API_KEY', nome: 'Together', modelo: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', formato: 'openai', base: 'https://api.together.xyz/v1' },
  { id: 'fireworks', chave: 'FIREWORKS_API_KEY', nome: 'Fireworks', modelo: 'accounts/fireworks/models/llama-v3p3-70b-instruct', formato: 'openai', base: 'https://api.fireworks.ai/inference/v1' },
  { id: 'perplexity', chave: 'PERPLEXITY_API_KEY', nome: 'Perplexity', modelo: 'sonar', formato: 'openai', base: 'https://api.perplexity.ai' },
  { id: 'cerebras', chave: 'CEREBRAS_API_KEY', nome: 'Cerebras', modelo: 'llama-3.3-70b', formato: 'openai', base: 'https://api.cerebras.ai/v1' },
  { id: 'dashscope', chave: 'DASHSCOPE_API_KEY', nome: 'Qwen (Alibaba)', modelo: 'qwen-plus', formato: 'openai', base: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
  { id: 'moonshot', chave: 'MOONSHOT_API_KEY', nome: 'Kimi (Moonshot)', modelo: 'moonshot-v1-32k', formato: 'openai', base: 'https://api.moonshot.ai/v1' },
];
export const CHAVES_IA = [...CONHECIDAS.map((d) => d.chave), 'IA_1_URL + IA_1_KEY (qualquer outra)'];

/** As APIs extras que você mesmo cadastrou: IA_1_URL, IA_1_KEY, IA_1_MODEL (até IA_9). */
function extras(): Def[] {
  const out: Def[] = [];
  for (let n = 1; n <= 9; n++) {
    const url = process.env[`IA_${n}_URL`];
    if (!url || !process.env[`IA_${n}_KEY`]) continue;
    let host = url;
    try { host = new URL(url).host; } catch { /* mostra como veio */ }
    out.push({ id: `ia_${n}`, chave: `IA_${n}_KEY`, nome: process.env[`IA_${n}_NOME`] || `IA ${n} (${host})`,
      modelo: process.env[`IA_${n}_MODEL`] || '', formato: 'openai', base: url });
  }
  return out;
}

function comChave(): Def[] {
  return [...CONHECIDAS.filter((d) => Boolean(process.env[d.chave])), ...extras()];
}

/** Todas as IAs com chave, na ordem em que serão tentadas. */
export function provedores(): Provedor[] {
  const ids = comChave().map((d) => d.id);
  const forcado = process.env.CHAT_PROVIDER?.toLowerCase();
  return forcado && ids.includes(forcado) ? [forcado, ...ids.filter((p) => p !== forcado)] : ids;
}

/** A IA que será tentada primeiro (null = nenhuma chave). */
export function provedor(): Provedor | null {
  return provedores()[0] ?? null;
}

export function nomeDoProvedor(p: Provedor): string {
  return comChave().find((d) => d.id === p)?.nome ?? p;
}

/** Junta mensagens seguidas do mesmo autor (as APIs exigem alternância) e garante que a primeira é do usuário. */
export function normalizar(msgs: Msg[]): Msg[] {
  const out: Msg[] = [];
  for (const m of msgs) {
    const t = m.text.trim();
    if (!t) continue;
    const ult = out.at(-1);
    if (ult && ult.role === m.role) ult.text += `\n\n${t}`;
    else out.push({ role: m.role, text: t });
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

async function perguntar(d: Def, modelo: string, system: string, msgs: Msg[], json: boolean): Promise<string> {
  const chave = process.env[d.chave] as string;
  if (d.formato === 'gemini') {
    const j = (await chamar(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': chave, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
        generationConfig: { temperature: 0.9, ...(json ? { responseMimeType: 'application/json' } : {}) },
      }),
    })) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? '').join('').trim();
  }
  const sistema = json ? `${system}\n\nResponda SOMENTE com JSON válido, sem texto antes ou depois.` : system;
  if (d.formato === 'anthropic') {
    const j = (await chamar('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': chave, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelo,
        max_tokens: 8000,
        system: sistema,
        messages: msgs.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text })),
      }),
    })) as { content?: { type: string; text?: string }[] };
    return (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('').trim();
  }
  // Formato da OpenAI: OpenAI e todas as compatíveis (OpenRouter, DeepSeek, Groq, IA_n_URL…)
  let base = ((d.id === 'openai' && process.env.OPENAI_BASE_URL) || d.base || '').replace(/\/+$/, '');
  if (!/\/chat\/completions$/.test(base)) base += '/chat/completions';
  const j = (await chamar(base, {
    method: 'POST',
    headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(modelo ? { model: modelo } : {}),
      temperature: 0.9,
      messages: [{ role: 'system', content: sistema }, ...msgs.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text }))],
    }),
  })) as { choices?: { message?: { content?: string | null } }[] };
  return (j.choices?.[0]?.message?.content ?? '').trim();
}

export const llm: Llm = async (system, mensagens, opcoes = {}) => {
  const defs = comChave();
  const lista = provedores().map((id) => defs.find((d) => d.id === id)!);
  if (!lista.length) throw new LlmError('UNAVAILABLE', 'nenhuma chave de IA configurada (ex.: GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY ou IA_1_URL + IA_1_KEY para qualquer outra)');
  const msgs = normalizar(mensagens);
  if (!msgs.length) throw new LlmError('FAILED', 'sem mensagem para responder');

  const erros: string[] = [];
  for (const [i, d] of lista.entries()) {
    const modelo = process.env[`${d.id.toUpperCase()}_MODEL`] || (i === 0 && process.env.CHAT_MODEL) || d.modelo;
    try {
      const texto = await perguntar(d, modelo, system, msgs, Boolean(opcoes.json));
      if (texto) return texto;
      erros.push(`${d.nome}: resposta vazia ou bloqueada`);
    } catch (e) {
      erros.push(`${d.nome}: ${(e as Error).message}`);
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
