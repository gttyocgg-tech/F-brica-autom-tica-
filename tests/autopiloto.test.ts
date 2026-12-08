// Piloto automático: a regra de decisão (sem banco) e uma volta com ações falsas.
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});

import { decidir, garantirIdeias, garantirIdentidade, Memoria, type Acoes, type VideoInfo } from '../server/factory/autopiloto.ts';

const v = (o: Partial<VideoInfo> & { id: string; estado: string }): VideoInfo => ({ producao: null, producoesFalhas: 0, ...o });
const base = { temVoz: true, videos: [] as VideoInfo[], criadosHoje: 0, limiteDia: 1, pulados: new Set<string>() };

describe('piloto automático: o que fazer em cada canal', () => {
  it('roteiro só vai para a produção depois que o Auditor aprova', () => {
    const r = (roteiro: VideoInfo['roteiro']) => decidir({ ...base, videos: [v({ id: 'x', estado: 'roteiro', roteiro })] });
    expect(r('escrever')).toEqual({ tipo: 'roteiro', videoId: 'x' });
    expect(r('revisar')).toEqual({ tipo: 'revisar_roteiro', videoId: 'x' });
    expect(r('corrigir')).toEqual({ tipo: 'corrigir_roteiro', videoId: 'x' });
    expect(r('parado')).toMatchObject({ tipo: 'esperar', motivo: 'roteiro parado no Auditor' });
    expect(r('aprovado').tipo).not.toMatch(/roteiro/);
  });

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

describe('piloto automático: Pauteiro e Designer começam sozinhos', () => {
  const fazer = (o: Partial<Record<string, unknown>> = {}) => {
    let pendentes = (o.pendentes as number) ?? 0;
    const a = {
      roteiro: vi.fn(), produzir: vi.fn(), auditar: vi.fn(), ideiaParaVideo: vi.fn(),
      avisar: vi.fn(async () => {}),
      ideiasPendentes: vi.fn(async () => pendentes),
      pedidoRecente: vi.fn(async () => (o.recente as boolean) ?? false),
      temIa: vi.fn(async () => (o.ia as boolean) ?? true),
      temImagem: vi.fn(async () => (o.img as boolean) ?? true),
      precisaIdentidade: vi.fn(async () => (o.precisa as boolean) ?? true),
      criarIdentidade: vi.fn(async () => {}),
      pedirIdeias: vi.fn(async () => { pendentes = (o.trazer as number) ?? 10; }),
      ultimoLoteIdeias: vi.fn(async () => (o.ultimo as number | null) ?? null),
    };
    return a as unknown as Acoes & typeof a;
  };

  it('canal sem ideias: o Pauteiro pede um lote (mesmo sem voz) e espera 6 h se deu certo', async () => {
    const mem = new Memoria();
    const a = fazer();
    expect(await garantirIdeias('c', mem, a, 0)).toBe('pediu');
    expect(a.pedirIdeias).toHaveBeenCalledTimes(1);
    expect(await garantirIdeias('c', mem, a, 60_000)).toBe('tem_ideias');
  });

  it('sem IA: avisa uma vez e começa sozinho quando a API aparece, sem esperar 6 h', async () => {
    const mem = new Memoria();
    const sem = fazer({ ia: false });
    expect(await garantirIdeias('c', mem, sem, 0)).toBe('sem_ia');
    expect(await garantirIdeias('c', mem, sem, 60_000)).toBe('sem_ia');
    expect(sem.avisar).toHaveBeenCalledTimes(1);
    expect(sem.pedirIdeias).not.toHaveBeenCalled();
    const com = fazer({ ia: true });
    expect(await garantirIdeias('c', mem, com, 120_000)).toBe('pediu');
  });

  it('pedido que não trouxe ideias tenta de novo em 10 min, não em 6 h', async () => {
    const mem = new Memoria();
    const a = fazer({ trazer: 0 });
    await garantirIdeias('c', mem, a, 0);
    expect(await garantirIdeias('c', mem, a, 5 * 60_000)).toBe('esperando');
    expect(await garantirIdeias('c', mem, a, 11 * 60_000)).toBe('pediu');
  });

  it('depois do primeiro lote, o Pauteiro só volta uma vez por dia, a partir das 8h de Brasília', async () => {
    const dia = Date.parse('2026-12-08T03:00:00Z'); // 00h em Brasília
    const ontem = dia - 20 * 3600_000;
    // 07h de Brasília: ainda não é hora
    expect(await garantirIdeias('c', new Memoria(), fazer({ ultimo: ontem }), dia + 7 * 3600_000)).toBe('esperando');
    // 09h: entra
    expect(await garantirIdeias('c', new Memoria(), fazer({ ultimo: ontem }), dia + 9 * 3600_000)).toBe('pediu');
    // já entregou hoje: espera amanhã
    expect(await garantirIdeias('c', new Memoria(), fazer({ ultimo: dia + 8.5 * 3600_000 }), dia + 15 * 3600_000)).toBe('esperando');
  });

  it('não pede de novo enquanto o pedido da criação do canal ainda corre', async () => {
    expect(await garantirIdeias('c', new Memoria(), fazer({ recente: true }), 0)).toBe('esperando');
  });

  it('Designer: faz perfil e banner do canal novo quando há API de imagem', async () => {
    const mem = new Memoria();
    const a = fazer();
    expect(await garantirIdentidade('c', mem, a, 0)).toBe(true);
    expect(await garantirIdentidade('c', mem, a, 60_000)).toBe(false); // não repete logo em seguida
    expect(await garantirIdentidade('d', new Memoria(), fazer({ img: false }), 0)).toBe(false);
    expect(await garantirIdentidade('e', new Memoria(), fazer({ precisa: false }), 0)).toBe(false);
  });
});
