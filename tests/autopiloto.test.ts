// Piloto automático: a regra de decisão (sem banco) e uma volta com ações falsas.
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});

import { decidir, type VideoInfo } from '../server/factory/autopiloto.ts';

const v = (o: Partial<VideoInfo> & { id: string; estado: string }): VideoInfo => ({ producao: null, producoesFalhas: 0, ...o });
const base = { temVoz: true, videos: [] as VideoInfo[], criadosHoje: 0, limiteDia: 1, pulados: new Set<string>() };

describe('piloto automático: o que fazer em cada canal', () => {
  it('canal novo, sem vídeo: transforma a próxima ideia em vídeo', () => {
    expect(decidir(base)).toEqual({ tipo: 'nova_ideia' });
  });

  it('respeita o limite de vídeos por dia', () => {
    expect(decidir({ ...base, criadosHoje: 1 })).toEqual({ tipo: 'nada', motivo: 'limite do dia' });
  });

  it('sem voz não começa vídeo novo (a narração precisa da voz)', () => {
    expect(decidir({ ...base, temVoz: false })).toEqual({ tipo: 'nada', motivo: 'canal sem voz' });
  });

  it('leva o vídeo um passo adiante, na ordem da esteira', () => {
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'pauta' })] })).toEqual({ tipo: 'roteiro', videoId: 'a' });
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'roteiro' })] })).toEqual({ tipo: 'produzir', videoId: 'a' });
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'render' })] }).tipo).toBe('esperar');
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'auditoria' })] })).toEqual({ tipo: 'auditar', videoId: 'a' });
  });

  it('não começa outra produção enquanto uma roda, nem insiste depois de 3 falhas', () => {
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'roteiro', producao: 'running' })] })).toMatchObject({ tipo: 'esperar', motivo: 'produção rodando' });
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'assets', producao: 'failed', producoesFalhas: 1 })] })).toEqual({ tipo: 'produzir', videoId: 'a' });
    expect(decidir({ ...base, videos: [v({ id: 'a', estado: 'assets', producao: 'failed', producoesFalhas: 3 })] })).toMatchObject({ tipo: 'esperar', motivo: 'produção falhou demais' });
  });

  it('vídeo pulado (falhou demais ou já auditado) libera o canal para o próximo', () => {
    const pulados = new Set(['a']);
    expect(decidir({ ...base, pulados, videos: [v({ id: 'a', estado: 'auditoria' })] })).toEqual({ tipo: 'nova_ideia' });
  });

  it('um vídeo por vez: o mais antigo em andamento vem primeiro', () => {
    const r = decidir({ ...base, videos: [v({ id: 'velho', estado: 'pauta' }), v({ id: 'novo', estado: 'pauta' })] });
    expect(r).toEqual({ tipo: 'roteiro', videoId: 'velho' });
  });
});
