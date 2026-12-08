// Várias IAs: ordem, escolha forçada e troca automática quando uma falha.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { llm, LlmError, provedor, provedores } from '../server/factory/llm.ts';

const CHAVES = ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'CHAT_PROVIDER', 'CHAT_MODEL', 'OPENAI_MODEL', 'MISTRAL_API_KEY', 'IA_1_URL', 'IA_1_KEY', 'IA_1_MODEL', 'IA_2_URL'];
const guardado = Object.fromEntries(CHAVES.map((k) => [k, process.env[k]]));
function env(o: Record<string, string>) {
  for (const k of CHAVES) delete process.env[k];
  Object.assign(process.env, o);
}
afterEach(() => {
  for (const k of CHAVES) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  vi.unstubAllGlobals();
});
const ok = (corpo: unknown) => new Response(JSON.stringify(corpo), { status: 200 });
const msgs = [{ role: 'user' as const, text: 'oi' }];

describe('llm com várias IAs', () => {
  it('lista todas as que têm chave, na ordem, e CHAT_PROVIDER passa uma para a frente', () => {
    env({ GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o', GROQ_API_KEY: 'q' });
    expect(provedores()).toEqual(['gemini', 'openai', 'groq']);
    process.env.CHAT_PROVIDER = 'openai';
    expect(provedores()).toEqual(['openai', 'gemini', 'groq']);
    expect(provedor()).toBe('openai');
  });

  it('só com a chave da OpenAI já funciona', async () => {
    env({ OPENAI_API_KEY: 'o', OPENAI_MODEL: 'meu-modelo' });
    const f = vi.fn(async () => ok({ choices: [{ message: { content: 'resposta' } }] }));
    vi.stubGlobal('fetch', f);
    expect(await llm('sis', msgs)).toBe('resposta');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'meu-modelo', messages: [{ role: 'system' }, { role: 'user', content: 'oi' }] });
  });

  it('se a primeira falha (sem crédito), usa a próxima', async () => {
    env({ GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o' });
    const f = vi.fn(async (url: string) => url.includes('googleapis')
      ? new Response('{"error":"quota"}', { status: 429 })
      : ok({ choices: [{ message: { content: 'da openai' } }] }));
    vi.stubGlobal('fetch', f);
    expect(await llm('sis', msgs)).toBe('da openai');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('todas falham: o erro conta o motivo de cada uma', async () => {
    env({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 401 })));
    const e = await llm('sis', msgs).catch((x) => x);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toMatch(/Gemini: .*401.*Groq: .*401/);
  });

  it('qualquer outra API: IA_1_URL + IA_1_KEY, no formato da OpenAI', async () => {
    env({ IA_1_URL: 'https://minha-ia.exemplo.com/v1/', IA_1_KEY: 'k', IA_1_MODEL: 'modelo-x', IA_2_URL: 'https://sem-chave.exemplo.com', MISTRAL_API_KEY: 'm' });
    expect(provedores()).toEqual(['mistral', 'ia_1']);
    process.env.CHAT_PROVIDER = 'IA_1';
    const f = vi.fn(async () => ok({ choices: [{ message: { content: 'minha' } }] }));
    vi.stubGlobal('fetch', f);
    expect(await llm('sis', msgs)).toBe('minha');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://minha-ia.exemplo.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k');
    expect(JSON.parse(init.body as string).model).toBe('modelo-x');
  });

  it('sem chave nenhuma: avisa quais chaves servem', async () => {
    env({});
    await expect(llm('sis', msgs)).rejects.toThrow(/OPENAI_API_KEY/);
  });
});
