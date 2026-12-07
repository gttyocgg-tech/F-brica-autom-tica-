import { describe, expect, it } from 'vitest';
import { andamento, botoes, type PVideo } from './productionApi.ts';

const base: PVideo = { id: 'v', canalId: 'c', canal: 'C', titulo: 'T', estado: 'roteiro', producao: null, render: null, auditoria_ok: null, problemas: [] };
const v = (o: Partial<PVideo>): PVideo => ({ ...base, ...o });
const acoes = (x: PVideo) => botoes(x).map((b) => b.acao);

describe('botões por estado', () => {
  it('roteiro pronto: produzir (ou reescrever)', () => expect(botoes(v({}))).toEqual([{ acao: 'produzir', texto: 'Produzir vídeo' }, { acao: 'roteiro', texto: 'Reescrever roteiro' }]));
  it('pauta: escrever roteiro', () => expect(acoes(v({ estado: 'pauta' }))).toEqual(['roteiro']));
  it('produção rodando: nenhum botão e frase do passo', () => {
    const x = v({ producao: { status: 'running', passo: 'imagens', erro: null, jobId: null } });
    expect(acoes(x)).toEqual([]);
    expect(andamento(x)).toBe('Gerando as imagens…');
  });
  it('render na fila ou rodando: sem botão, com porcentagem', () => {
    expect(acoes(v({ estado: 'render', render: { status: 'queued', progresso: 0, erro: null } }))).toEqual([]);
    expect(andamento(v({ estado: 'render', render: { status: 'running', progresso: 41.6, erro: null } }))).toBe('Montando o vídeo: 42%');
  });
  it('falhou: mostra o erro e deixa tentar de novo', () => {
    const x = v({ producao: { status: 'failed', passo: 'imagens', erro: 'imagens: GEMINI_API_KEY ausente', jobId: null } });
    expect(andamento(x)).toContain('GEMINI_API_KEY ausente');
    expect(botoes(x)[0].texto).toBe('Produzir de novo');
  });
  it('auditoria, revisão, aprovado', () => {
    expect(acoes(v({ estado: 'auditoria' }))).toEqual(['auditar']);
    expect(acoes(v({ estado: 'revisao' }))).toEqual(['auditar', 'metadados', 'aprovar']);
    expect(acoes(v({ estado: 'aprovado' }))).toEqual(['publicar']);
    expect(acoes(v({ estado: 'publicado' }))).toEqual([]);
  });
});
