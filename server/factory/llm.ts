// ============================================================
// server/factory/llm.ts — modelo de linguagem dos agentes (Pauteiro, Roteirista, Auditor, conversa)
//
// Aceita várias IAs ao mesmo tempo. Usa a primeira que tiver chave e, se ela falhar (sem crédito,
// fora do ar, recusou), tenta a próxima. Chaves aceitas (nas variáveis da Railway):
//   ANTHROPIC_API_KEY (Claude) · GEMINI_API_KEY (Gemini) · OPENAI_API_KEY (ChatGPT)
//   OPENROUTER_API_KEY (OpenRouter) · DEEPSEEK_API_KEY (DeepSeek) · GROQ_API_KEY (Groq)
// CHAT_PROVIDER escolhe qual tenta primeiro. CHAT_MODEL troca o modelo dessa primeira.
// <NOME>_MODEL (ex.: OPENAI_MODEL) troca o modelo de cada uma. OPENAI_BASE_URL aceita outra API
// no formato da OpenAI.
// ============================================================
export interface Msg { role: 'user' | 'model'; text: string }
export type Llm = (system: string, mensagens: Msg[], opcoes?: { json?: boolean }) => Promise<string>;

export class LlmError extends Error {
  constructor(public code: 'UNAVAILABLE' | 'FAILED', msg: string) { super(msg); }
}

export type Provedor = 'anthropic' | 'gemini' | 'openai' | 'openrouter' | 'deepseek' | 'groq';

interface Def { chave: string; nome: string; modelo: string; base?: string }
const DEFS: Record<Provedor, Def> = {
  anthropic: { chave: 'ANTHROPIC_API_KEY', nome: 'Claude', modelo: 'claude-sonnet-5-5' },
  gemini: { chave: 'GEMINI_API_KEY', nome: 'Gemini', modelo: 'gemini-2.5-flash' },
  openai: { chave: 'OPENAI_API_KEY', nome: 'ChatGPT', modelo: 'gpt-4.1-mini', base: 'https://api.openai.com/v1' },
  openrouter: { chave: 'OPENROUTER_API_KEY', nome: 'OpenRouter', modelo: 'openrouter/auto', base: 'https://openrouter.ai/api/v1' },
  deepseek: { chave: 'DEEPSEEK_API_KEY', nome: 'DeepSeek', modelo: 'deepseek-chat', base: 'https://api.deepseek.com/v1' },
  groq: { chave: 'GROQ_API_KEY', nome: 'Groq', modelo: 'llama-3.3-70b-versatile', base: 'https://api.groq.com/openai/v1' },
};
const ORDEM: Provedor[] = ['anthropic', 'gemini', 'openai', 'openrouter', 'deepseek', 'groq'];
export const CHAVES_IA = ORDEM.map((p) => DEFS[p].chave);
export const nomeDoProvedor = (p: Provedor): string => DEFS[p].nome;

/** Todas as IAs com chave, na ordem em que serão tentadas. */
export function provedores(): Provedor[] {
  const comChave = ORDEM.filter((p) => Boolean(process.env[DEFS[p].chave]));
  const forcado = process.env.CHAT_PROVIDER as Provedor | undefined;
  return forcado && comChave.includes(forcado) ? [forcado, ...comChave.filter((p) => p !== forcado)] : comChave;
}

/** A IA que será tentada primeiro (null = nenhuma chave). */
export function provedor(): Provedor | null {
  return provedores()[0] ?? null;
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

async function perguntar(p: Provedor, modelo: string, system: string, msgs: Msg[], json: boolean): Promise<string> {
  const chave = process.env[DEFS[p].chave] as string;
  if (p === 'gemini') {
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
  if (p === 'anthropic') {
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
  // OpenAI e as compatíveis com ela (OpenRouter, DeepSeek, Groq, OPENAI_BASE_URL)
  const base = (p === 'openai' && process.env.OPENAI_BASE_URL) || DEFS[p].base;
  const j = (await chamar(`${base!.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelo,
      temperature: 0.9,
      messages: [{ role: 'system', content: sistema }, ...msgs.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text }))],
    }),
  })) as { choices?: { message?: { content?: string | null } }[] };
  return (j.choices?.[0]?.message?.content ?? '').trim();
}

export const llm: Llm = async (system, mensagens, opcoes = {}) => {
  const lista = provedores();
  if (!lista.length) throw new LlmError('UNAVAILABLE', `nenhuma chave de IA configurada (${CHAVES_IA.join(', ')})`);
  const msgs = normalizar(mensagens);
  if (!msgs.length) throw new LlmError('FAILED', 'sem mensagem para responder');

  const erros: string[] = [];
  for (const [i, p] of lista.entries()) {
    const modelo = process.env[`${p.toUpperCase()}_MODEL`] || (i === 0 && process.env.CHAT_MODEL) || DEFS[p].modelo;
    try {
      const texto = await perguntar(p, modelo, system, msgs, Boolean(opcoes.json));
      if (texto) return texto;
      erros.push(`${DEFS[p].nome}: resposta vazia ou bloqueada`);
    } catch (e) {
      erros.push(`${DEFS[p].nome}: ${(e as Error).message}`);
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
