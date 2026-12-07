// ============================================================
// server/factory/llm.ts — modelo de linguagem para a conversa com os agentes
// Escolhe pelo que estiver configurado: ANTHROPIC_API_KEY (Claude) ou GEMINI_API_KEY (Gemini).
// CHAT_PROVIDER força um dos dois; CHAT_MODEL troca o modelo.
// ============================================================
export interface Msg { role: 'user' | 'model'; text: string }
export type Llm = (system: string, mensagens: Msg[], opcoes?: { json?: boolean }) => Promise<string>;

export class LlmError extends Error {
  constructor(public code: 'UNAVAILABLE' | 'FAILED', msg: string) { super(msg); }
}

export function provedor(): 'anthropic' | 'gemini' | null {
  const forcado = process.env.CHAT_PROVIDER;
  if (forcado === 'anthropic' && process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (forcado === 'gemini' && process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  return null;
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

export const llm: Llm = async (system, mensagens, opcoes = {}) => {
  const p = provedor();
  if (!p) throw new LlmError('UNAVAILABLE', 'nenhuma chave de IA configurada (GEMINI_API_KEY ou ANTHROPIC_API_KEY)');
  const msgs = normalizar(mensagens);
  if (!msgs.length) throw new LlmError('FAILED', 'sem mensagem para responder');

  if (p === 'gemini') {
    const modelo = process.env.CHAT_MODEL || 'gemini-2.5-flash';
    const j = (await chamar(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY as string, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
        generationConfig: { temperature: 0.9, ...(opcoes.json ? { responseMimeType: 'application/json' } : {}) },
      }),
    })) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const texto = (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? '').join('').trim();
    if (!texto) throw new LlmError('FAILED', 'o modelo não respondeu (resposta vazia ou bloqueada)');
    return texto;
  }

  const modelo = process.env.CHAT_MODEL || 'claude-sonnet-5-5';
  const j = (await chamar('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY as string, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelo,
      max_tokens: 8000,
      system: opcoes.json ? `${system}\n\nResponda SOMENTE com JSON válido, sem texto antes ou depois.` : system,
      messages: msgs.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text })),
    }),
  })) as { content?: { type: string; text?: string }[] };
  const texto = (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('').trim();
  if (!texto) throw new LlmError('FAILED', 'o modelo não respondeu');
  return texto;
}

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
