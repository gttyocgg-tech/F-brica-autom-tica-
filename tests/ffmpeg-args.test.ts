// Monta o comando do ffmpeg e, se houver ffmpeg na máquina, renderiza de verdade com entradas sintéticas.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
  Object.assign(process.env, { R2_ENDPOINT: 'https://s3.exemplo.test', R2_BUCKET: 'b', R2_ACCESS_KEY: 'k', R2_SECRET_KEY: 's' });
});

import { construirArgs, resolverEntradas } from '../server/factory/ffmpeg-args.ts';

const spec = { zoom: { from: 1, to: 1.1, ease: 'linear' }, loudnessLufs: -16 };
const base = { imagens: ['a.png', 'b.png', 'c.png'], narracao: 'n.wav', musica: null, duracaoSec: 6, spec };

describe('construirArgs', () => {
  it('uma entrada por imagem + narração, sem o arquivo de saída, com -t final igual à duração', () => {
    const a = construirArgs(base);
    expect(a.filter((x) => x.startsWith('storage:'))).toEqual(['storage:a.png', 'storage:b.png', 'storage:c.png', 'storage:n.wav']);
    expect(a.at(-1)).toBe('+faststart');
    expect(a[a.lastIndexOf('-t') + 1]).toBe('6');
    expect(a.join(' ')).toContain('concat=n=3');
  });
  it('trilha entra com volume baixo e amix', () => {
    const f = construirArgs({ ...base, musica: 'm.mp3' }).join(' ');
    expect(f).toContain('-stream_loop -1 -i storage:m.mp3');
    expect(f).toContain('amix=inputs=2');
  });
  it('é determinístico', () => {
    expect(construirArgs(base)).toEqual(construirArgs(base));
  });
  it('recusa entradas inválidas', () => {
    expect(() => construirArgs({ ...base, imagens: [] })).toThrow(/imagens/);
    expect(() => construirArgs({ ...base, duracaoSec: 0 })).toThrow(/duracao/);
    expect(() => construirArgs({ ...base, narracao: '' })).toThrow(/narracao/);
  });
  it('zoom do template é limitado a 1..2', () => {
    const f = construirArgs({ ...base, spec: { zoom: { from: 0.2, to: 99, ease: 'x' }, loudnessLufs: -16 } }).join(' ');
    expect(f).toContain("z='1+(2-1)");
  });
  it('resolverEntradas troca storage: por URL assinada e deixa o resto', () => {
    const r = resolverEntradas(['-i', 'storage:x/y.png', '-crf', '21']);
    expect(r[0]).toBe('-i');
    expect(r[1]).toMatch(/^https:\/\/.*x\/y\.png\?.*X-Amz-Signature=/);
    expect(r.slice(2)).toEqual(['-crf', '21']);
  });
});

const temFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
describe.skipIf(!temFfmpeg)('ffmpeg de verdade', () => {
  it('gera um mp4 com a duração pedida', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ffa-'));
    try {
      const cores = ['red', 'green', 'blue'];
      cores.forEach((c, i) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${c}:s=1280x720`, '-frames:v', '1', join(dir, `i${i}.png`)]));
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', join(dir, 'n.wav')]);
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=1', join(dir, 'm.wav')]);
      const args = construirArgs({ imagens: ['i0.png', 'i1.png', 'i2.png'], narracao: 'n.wav', musica: 'm.wav', duracaoSec: 4, spec })
        .map((a) => (a.startsWith('storage:') ? join(dir, a.slice(8)) : a));
      const out = join(dir, 'o.mp4');
      execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args, out], { timeout: 120_000 });
      expect(statSync(out).size).toBeGreaterThan(10_000);
      const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString());
      expect(dur).toBeGreaterThan(3.8);
      expect(dur).toBeLessThan(4.3);
      const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'csv=p=0', out]).toString();
      expect(streams).toContain('video,1920,1080');
      expect(streams).toContain('audio');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 150_000);
});
