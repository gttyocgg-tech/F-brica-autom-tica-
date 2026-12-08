// Qualquer IA: ordem, escolha forçada, vários modelos e troca automática quando uma falha.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ias, llm, LlmError, perguntar, provedor } from '../server/factory/llm.ts';
import { limparPausas } from '../server/factory/servicos.ts';

const ehDeIa = (k: string) => /_API_KEY$|^BEATAPI_|^IA_|^CHAT_|_MODEL$|^OPENAI_BASE_URL$|^DATABASE_URL$/.test(k);
const guardado = Object.fromEntries(Object.entries(process.env).filter(([k]) => ehDeIa(k)));
function env(o: Record<string, string>) {
  for (const k of Object.keys(process.env)) if (ehDeIa(k)) delete process.env[k];
  Object.assign(process.env, o);
}
beforeEach(() => { env({}); limparPausas(); });
afterEach(() => {
  env(guardado as Record<string, string>);
  vi.unstubAllGlobals();
});
const ok = (corpo: unknown) => new Response(JSON.stringify(corpo), { status: 200 });
const msgs = [{ role: 'user' as const, text: 'oi' }];
const ids = async () => (await ias()).map((x) => x.id);

describe('BeatAPI no texto', () => {
  it('Claude vai pelo formato Messages no endereço direct; os outros pelo formato OpenAI', async () => {
    env({ BEATAPI_API_KEY: 'bk' });
    const f = vi.fn(async (url: string) => String(url).endsWith('/messages')
      ? ok({ content: [{ type: 'text', text: 'do claude' }] })
      : ok({ choices: [{ message: { content: 'do glm' } }] }));
    vi.stubGlobal('fetch', f);
    const [ia] = await ias();
    expect(ia.id).toBe('beatapi');
    expect(await perguntar(ia, 'claude-sonnet-5-5', 'sis', msgs)).toBe('do claude');
    expect(await perguntar(ia, 'glm-5.3', 'sis', msgs)).toBe('do glm');
    const [u1, i1] = f.mock.calls[0] as unknown as [string, RequestInit];
    const [u2] = f.mock.calls[1] as unknown as [string];
    expect(u1).toBe('https://direct.beatapi.io/v1/messages');
    expect(i1.headers).toMatchObject({ Authorization: 'Bearer bk' });
    expect(u2).toBe('https://direct.beatapi.io/v1/chat/completions');
  });
});

describe('llm com qualquer IA', () => {
  it('lista todas as que têm chave, na ordem, e CHAT_PROVIDER passa uma para a frente', async () => {
    env({ GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o', GROQ_API_KEY: 'q' });
    expect(await ids()).toEqual(['gemini', 'openai', 'groq']);
    process.env.CHAT_PROVIDER = 'openai';
    expect(await ids()).toEqual(['openai', 'gemini', 'groq']);
    expect(await provedor()).toBe('openai');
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

  it('numa API com vários modelos, tenta o próximo modelo antes de trocar de API', async () => {
    env({ IA_REVENDA_URL: 'https://revenda.exemplo.com/v1', IA_REVENDA_KEY: 'k', IA_REVENDA_MODEL: 'claude-x, gpt-y', IA_REVENDA_NOME: 'Minha revenda' });
    const modelos: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const m = JSON.parse(init.body as string).model as string;
      modelos.push(m);
      return m === 'claude-x' ? new Response('sem saldo', { status: 402 }) : ok({ choices: [{ message: { content: 'ok' } }] });
    }));
    expect(await llm('sis', msgs)).toBe('ok');
    expect(modelos).toEqual(['claude-x', 'gpt-y']);
  });

  it('qualquer outra API pelas variáveis, sem limite de quantidade e em qualquer formato', async () => {
    env({ IA_A_URL: 'https://a.exemplo.com/v1/', IA_A_KEY: 'k', IA_A_MODEL: 'm',
      IA_CLAUDE_REVENDA_URL: 'https://b.exemplo.com', IA_CLAUDE_REVENDA_KEY: 'kb', IA_CLAUDE_REVENDA_MODEL: 'claude-z', IA_CLAUDE_REVENDA_FORMATO: 'anthropic',
      IA_SEMCHAVE_URL: 'https://c.exemplo.com', MISTRAL_API_KEY: 'mi' });
    expect(await ids()).toEqual(['mistral', 'ia_a', 'ia_claude_revenda']);
    const f = vi.fn(async () => ok({ content: [{ type: 'text', text: 'do claude' }] }));
    vi.stubGlobal('fetch', f);
    const claude = (await ias()).find((x) => x.id === 'ia_claude_revenda')!;
    expect(await perguntar(claude, 'claude-z', 'sis', msgs)).toBe('do claude');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://b.exemplo.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'kb', Authorization: 'Bearer kb' });
  });

  it('todas falham: o erro conta o motivo de cada uma', async () => {
    env({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 401 })));
    const e = await llm('sis', msgs).catch((x) => x);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toMatch(/Gemini.*401.*Groq.*401/);
  });

  it('sem nenhuma: explica onde cadastrar', async () => {
    await expect(llm('sis', msgs)).rejects.toThrow(/APIs de IA/);
  });
});
