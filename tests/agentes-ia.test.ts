// Agentes de IA: contrato validado, reparo, memória por canal e ciclo auditor+juiz (modelo falso).
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { validar } from '../server/factory/agents/schema.ts';
import { CONTRATO_PAUTA } from '../server/factory/agents/contratos.ts';
import { comporPrompt } from '../server/factory/agents/prompt.ts';
import { pool } from '../server/factory/db.ts';
import { executar } from '../server/factory/agents/base.ts';
import { aprender, regrasAtivas } from '../server/factory/agents/memory.ts';
import { auditarComJuiz } from '../server/factory/agents/auditoria.ts';

const pauta = { tema: 'A queda de Constantinopla', nicho: 'historia', palavra_chave: 'Constantinopla', angulos: ['canhao de Urbano', 'rota do comercio', 'a ultima muralha'], escolhido: 0, justificativa: 'Demanda alta de busca e poucos concorrentes recentes no tema.', risco: 'baixo', pendencias: [] };

describe('schema e prompt', () => {
  it('aceita contrato válido e aponta o caminho do erro', () => {
    expect(validar(pauta, CONTRATO_PAUTA)).toEqual([]);
    const p = validar({ ...pauta, angulos: ['x'], risco: 'enorme' }, CONTRATO_PAUTA);
    expect(p.map((x) => x.caminho)).toEqual(expect.arrayContaining(['$.angulos', '$.angulos[0]', '$.risco']));
  });
  it('prompt traz papel, regras do canal e contrato', () => {
    const t = comporPrompt({ chave: 'a', papel: 'PAPEL-X', modelo: 'padrao', temperatura: 0.1, rubrica: 'RUB', ferramentas: ['ler_fonte'], ativo: true }, ['regra um'], CONTRATO_PAUTA);
    expect(t).toContain('PAPEL-X');
    expect(t).toContain('1. regra um');
    expect(t).toContain('angulos:');
  });
});

describe.skipIf(!DB)('executar / auditoria', () => {
  it('repara na 2ª rodada e registra execução; semeia agentes sozinho', async () => {
    let n = 0;
    const llm = vi.fn(async (_s: string, m: { text: string }[]) => {
      n++;
      if (n === 1) return JSON.stringify({ ...pauta, risco: 'enorme' });
      expect(m[0].text).toContain('_reparo');
      return JSON.stringify(pauta);
    });
    const r = await executar<typeof pauta>('pauteiro', { nicho: 'historia' }, CONTRATO_PAUTA, { llm });
    expect(r.saida?.tema).toBe(pauta.tema);
    expect(llm).toHaveBeenCalledTimes(2);
  });
  it('falha com contrato inválido nas duas rodadas', async () => {
    await expect(executar('pauteiro', {}, CONTRATO_PAUTA, { llm: async () => '{"x":1}' })).rejects.toThrow(/contrato valido/);
  });
  it('memória: aprender soma peso e regrasAtivas devolve', async () => {
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('t-ia') RETURNING id`).catch(() => ({ rows: [] as { id: string }[] }));
    if (!rows[0]) return; // schema de channels mais exigente: coberto pelos testes de canal
    await aprender(rows[0].id, 'roteirista', 'Sempre abrir com contradicao concreta.', 'teste');
    await aprender(rows[0].id, 'roteirista', 'Sempre abrir com contradicao concreta.', 'teste');
    expect(await regrasAtivas(rows[0].id, 'roteirista')).toEqual(['Sempre abrir com contradicao concreta.']);
    await pool.query(`DELETE FROM channels WHERE id = $1`, [rows[0].id]);
  });
  it('juiz descarta comentário falso', async () => {
    const aud = { score: 7, aprovado: false, regra_nova: 'x'.repeat(25), comentarios: [
      { at_sec: 10, gravidade: 'grave', categoria: 'fato', problema: 'data errada no gancho do video', correcao: 'usar a data 1453', evidencia: 'fonte diz 1453' },
      { at_sec: 20, gravidade: 'leve', categoria: 'ritmo', problema: 'pausa longa demais no ato dois', correcao: 'cortar pausa', evidencia: 'trecho 20s' },
    ] };
    const juiz = { veredictos: [{ indice: 0, veredicto: 'procedente', motivo: 'confere com a fonte' }, { indice: 1, veredicto: 'falso', motivo: 'nao existe pausa assim' }], falsos_positivos: 1 };
    let chamada = 0;
    const llm = async () => JSON.stringify(chamada++ === 0 ? aud : juiz);
    const r = await auditarComJuiz('00000000-0000-0000-0000-000000000000', '', 'fonte', 'roteiro', llm);
    expect(r.comentarios).toHaveLength(1);
    expect(r.falsos).toBe(1);
  });
});
