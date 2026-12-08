import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
import { foraDaCurva, lerViews, linkDoCanal } from '../server/factory/youtube-publico.ts';
import { filtrosDoEstilo } from '../server/factory/voz-amostras.ts';
import { briefing, normalizarDna } from '../server/factory/dna.ts';
import { quantasCenas } from '../server/factory/designer.ts';
import { horaLocal } from '../server/factory/autopiloto.ts';

describe('Modelagem: leitura pública do YouTube', () => {
  it('lê views em português e inglês', () => {
    expect(lerViews('128 milhões de visualizações')).toBe(128e6);
    expect(lerViews('1,2 mi de visualizações')).toBe(1.2e6);
    expect(lerViews('3,4 mil visualizações')).toBe(3400);
    expect(lerViews('1.234 visualizações')).toBe(1234);
    expect(lerViews('2.5M views')).toBe(2.5e6);
    expect(lerViews('Nenhuma visualização')).toBe(0);
    expect(lerViews(null)).toBeNull();
  });

  it('aceita @, /channel/, /c/ e recusa o que não é canal', () => {
    expect(linkDoCanal('@MrBeast')).toBe('https://www.youtube.com/@MrBeast');
    expect(linkDoCanal('https://m.youtube.com/@Canal/videos')).toBe('https://www.youtube.com/@Canal');
    expect(linkDoCanal('youtube.com/channel/UCX6OQ3DkcsbYNE6H8uQQuVA')).toBe('https://www.youtube.com/channel/UCX6OQ3DkcsbYNE6H8uQQuVA');
    expect(linkDoCanal('https://example.com/@x')).toBeNull();
  });

  it('fora da curva: quantas vezes acima da mediana', () => {
    const v = (id: string, views: number | null) => ({ id, titulo: id, views, publicado: '', duracao: '' });
    const r = foraDaCurva([v('a', 100), v('b', 1000), v('c', 100), v('d', null)] as never);
    expect(r[0]).toMatchObject({ id: 'b', vezes: 10 });
    expect(r.at(-1)).toMatchObject({ id: 'd', vezes: 0 });
  });
});

describe('Mordomo: estilo da voz vira filtro', () => {
  it('homem calmo / mulher voz grossa', () => {
    expect(filtrosDoEstilo('Homem, voz grossa e calma')).toMatchObject({ gender: 'male' });
    expect(filtrosDoEstilo('mulher de voz grossa')).toMatchObject({ gender: 'female' });
    expect(filtrosDoEstilo('homem jovem')).toMatchObject({ gender: 'male', age: 'young' });
  });
});

describe('DNA do canal', () => {
  it('normaliza lixo sem quebrar e o briefing sai para todo agente', () => {
    const d = normalizarDna({ titulos: { formulas: 'x' }, personagens: [{ nome: 'Beto', cabelo: 'preto' }], audio: { wpm: '160' } });
    expect(d.titulos.formulas).toEqual([]);
    expect(d.audio.wpm).toBe(160);
    for (const ag of ['pauteiro', 'roteirista', 'auditor', 'designer', 'capa', 'narrador', 'editor'] as const) expect(typeof briefing(d, ag)).toBe('string');
    expect(normalizarDna(null).personagens).toEqual([]);
  });

  it('quantidade de cenas segue o ritmo de cortes, com teto', () => {
    const d = normalizarDna({ edicao: { cortesPorMin: 4 } });
    expect(quantasCenas(10, d)).toBe(40);
    expect(quantasCenas(60, d)).toBe(60); // teto FABRICA_MAX_CENAS (padrão 60)
    expect(quantasCenas(1, null)).toBe(6);
  });
});

describe('horários do piloto automático (Brasília)', () => {
  it('converte para o fuso de São Paulo', () => {
    const h = horaLocal(Date.parse('2026-12-08T11:30:00Z'));
    expect(h).toMatchObject({ hora: 8, dia: '2026-12-08', semana: 2 });
  });
});

import { quantasPartes } from '../server/factory/roteiro.ts';
describe('roteiro: partes por duração', () => {
  it('vídeo de 20 s é uma parte só; 10 min seguem 3+ partes', () => {
    expect(quantasPartes(45, 0.333)).toBe(1);
    expect(quantasPartes(250, 1.8)).toBe(2);
    expect(quantasPartes(1350, 10)).toBe(3);
    expect(quantasPartes(8100, 60)).toBe(14);
  });
});
