import { beforeAll, describe, expect, it } from 'vitest';

// Os módulos da fábrica criam o pool do Postgres ao carregar. Aqui só testamos as funções puras,
// então uma URL de mentira basta (o pool só conecta quando uma consulta é feita).
beforeAll(() => {
  process.env.DATABASE_URL = 'postgres://teste:teste@127.0.0.1:1/teste';
});

describe('duplicate (simhash / dhash)', () => {
  it('near-identical scripts are close, different scripts are far', async () => {
    const { simhash64, hamming, NEAR_DUP } = await import('../server/factory/duplicate.ts');
    const a = 'o motor v8 ainda não morreu e continua sendo vendido em vários países do mundo por causa do som e da potência';
    const b = 'o motor v8 ainda não morreu e continua sendo vendido em vários países do mundo por causa do som e da força';
    const c = 'a batalha de stalingrado mudou o rumo da segunda guerra mundial e custou milhões de vidas no inverno russo';
    expect(hamming(simhash64(a), simhash64(a))).toBe(0);
    expect(hamming(simhash64(a), simhash64(b))).toBeLessThanOrEqual(NEAR_DUP);
    expect(hamming(simhash64(a), simhash64(c))).toBeGreaterThan(NEAR_DUP);
  });

  it('dhash is stable and sensitive to structure', async () => {
    const { dhash64, hamming } = await import('../server/factory/duplicate.ts');
    const img = (f: (x: number, y: number) => number) => {
      const w = 36, h = 32, px = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
      return dhash64(px, w, h);
    };
    const grad = img((x) => x * 7);
    expect(hamming(grad, img((x) => x * 7))).toBe(0);
    expect(hamming(grad, img((x) => 255 - x * 7))).toBeGreaterThan(20);
  });
});

describe('thumbnails.analyzeThumbnail', () => {
  it('flags a flat grey image as low contrast and a black/white one as high', async () => {
    const { analyzeThumbnail } = await import('../server/factory/thumbnails.ts');
    const w = 168, h = 94;
    const grey = new Uint8Array(w * h * 4).fill(128);
    const bw = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) bw.set(i % 8 < 4 ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4);
    expect(analyzeThumbnail(grey, w, h).contrast).toBeLessThan(4.5);
    const r = analyzeThumbnail(bw, w, h);
    expect(r.contrast).toBeGreaterThanOrEqual(4.5);
    expect(r.inkCoverage).toBeGreaterThan(0.9);
  });
});

describe('voices / series helpers', () => {
  it('voiceHash is deterministic and changes with any field', async () => {
    const { voiceHash } = await import('../server/factory/voices.ts');
    const base = { provider: 'elevenlabs', voiceId: 'v1', rate: 1, pitch: 0, breathMs: 220 };
    expect(voiceHash(base)).toBe(voiceHash({ ...base, rate: 1.0 }));
    expect(voiceHash(base)).not.toBe(voiceHash({ ...base, voiceId: 'v2' }));
    expect(voiceHash(base)).not.toBe(voiceHash({ ...base, breathMs: 300 }));
  });

  it('episodeTitle keeps titles within 100 characters', async () => {
    const { episodeTitle } = await import('../server/factory/series.ts');
    expect(episodeTitle('Carros', 3, 'V8')).toBe('Carros — Ep. 3: V8');
    expect(episodeTitle('Carros', 3, 'x'.repeat(200))).toHaveLength(100);
  });
});

describe('quota', () => {
  it('knows the real YouTube unit costs', async () => {
    const { UNITS } = await import('../server/factory/quota.ts');
    expect(UNITS.videos_insert).toBe(1600);
    expect(Math.floor(10_000 / UNITS.videos_insert)).toBe(6);
  });
});

describe('backup format', () => {
  it('refuses to run without BACKUP_KEY', async () => {
    delete process.env.BACKUP_KEY;
    const { dumpEncrypted } = await import('../server/factory/backup.ts');
    await expect(dumpEncrypted()).rejects.toThrow(/BACKUP_KEY/);
  });
});
