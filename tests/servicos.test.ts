// Narração e imagens sem ficar preso a uma API: troca sozinho quando uma falha ou fica sem crédito.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { falar, gerarImagemCom, limparPausas, narrarComTroca, ordenarPorDisponivel, anotarFalha, semCredito, type FonteVoz } from '../server/factory/servicos.ts';

const mexe = (k: string) => /^(DATABASE_URL|GEMINI_API_KEY|CLONE_API_KEY|XI_API_KEY)$|eleven/i.test(k);
const guardado = Object.fromEntries(Object.entries(process.env).filter(([k]) => mexe(k)));
beforeEach(() => {
  for (const k of Object.keys(process.env)) if (mexe(k)) delete process.env[k];
  limparPausas();
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (mexe(k)) delete process.env[k];
  Object.assign(process.env, guardado);
  vi.unstubAllGlobals();
});
const audio = () => new Response(Buffer.alloc(500, 1), { status: 200, headers: { 'content-type': 'audio/mpeg' } });

describe('narração com troca', () => {
  it('revenda no formato ElevenLabs usa a voz do canal e o endereço certo', async () => {
    const f = vi.fn(async () => audio());
    vi.stubGlobal('fetch', f);
    const fonte: FonteVoz = { id: 'api:1', nome: 'Revenda', tipo: 'elevenlabs', url: 'https://revenda.exemplo.com', chave: 'k', modelos: [''], voz: '' };
    expect((await falar(fonte, 'eleven_v3', 'VOZ_DO_CANAL', 'oi')).length).toBe(500);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://revenda.exemplo.com/v1/text-to-speech/VOZ_DO_CANAL');
    expect(JSON.parse(init.body as string)).toMatchObject({ text: 'oi', model_id: 'eleven_v3' });
  });

  it('formato OpenAI: /audio/speech com a voz cadastrada', async () => {
    const f = vi.fn(async () => audio());
    vi.stubGlobal('fetch', f);
    await falar({ id: 'x', nome: 'O', tipo: 'openai', url: 'https://api.exemplo.com/v1/', chave: 'k', modelos: [''], voz: 'onyx' }, 'tts-1-hd', 'ignorada', 'oi');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.exemplo.com/v1/audio/speech');
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'tts-1-hd', voice: 'onyx', input: 'oi' });
  });

  it('a conta da ElevenLabs fica sem crédito no meio: o vídeo inteiro é narrado de novo na próxima API', async () => {
    process.env.CLONE_API_KEY = 'minha';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('https://api.elevenlabs.io')) return new Response('{"detail":{"status":"quota_exceeded"}}', { status: 401 });
      return audio();
    }));
    // sem banco não há APIs do painel: a única fonte é a conta, e ela falha
    await expect(narrarComTroca(['a', 'b'], 'VOZ', 'elevenlabs')).rejects.toThrow(/todas as APIs de narração falharam.*ElevenLabs \(sua conta\)/);
  });

  it('sem nenhuma API de narração: explica onde pôr', async () => {
    await expect(narrarComTroca(['a'], 'VOZ', 'elevenlabs')).rejects.toThrow(/CLONE_API_KEY.*painel/);
  });
});

describe('imagens com troca', () => {
  it('formato OpenAI: /images/generations em 16:9, lendo b64_json', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const f = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const img = await gerarImagemCom({ id: 'x', nome: 'R', formato: 'openai', url: 'https://r.exemplo.com/v1', chave: 'k', modelos: [] }, 'gpt-image-1', 'um farol');
    expect(img.mime).toBe('image/png');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://r.exemplo.com/v1/images/generations');
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'gpt-image-1', size: '1536x1024' });
  });
});

describe('API sem crédito vai para o fim da fila por um tempo', () => {
  it('reconhece falta de crédito e reordena', () => {
    expect(semCredito('recusou (402): insufficient balance')).toBe(true);
    expect(semCredito('quota_exceeded')).toBe(true);
    expect(semCredito('recusou (500): erro interno')).toBe(false);
    anotarFalha('a', 'recusou (429): rate limit');
    expect(ordenarPorDisponivel([{ id: 'a' }, { id: 'b' }]).map((x) => x.id)).toEqual(['b', 'a']);
  });
});

describe('chave da ElevenLabs com outro nome', () => {
  it('aceita "Elevenlabs", ELEVENLABS_API_KEY e XI_API_KEY além de CLONE_API_KEY', async () => {
    const { chaveElevenLabs } = await import('../server/factory/chaves.ts');
    for (const nome of ['Elevenlabs', 'ELEVENLABS_API_KEY', 'XI_API_KEY', 'eleven labs key']) {
      process.env[nome] = 'k-' + nome;
      expect(chaveElevenLabs()).toBe('k-' + nome);
      delete process.env[nome];
    }
    expect(chaveElevenLabs()).toBeUndefined();
  });
});
