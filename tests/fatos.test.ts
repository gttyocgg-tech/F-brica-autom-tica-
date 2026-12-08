import { describe, expect, it, vi } from 'vitest';
import { checarFatos, problemasDosFatos, relatorioDosFatos, verificarComWikipedia, type Verificador } from '../server/factory/fatos.ts';
import type { Llm } from '../server/factory/llm.ts';

const fatosLlm = (fatos: unknown[]): Llm => async (system) =>
  /separa FATOS/.test(system) ? JSON.stringify({ fatos }) : JSON.stringify({ fatos: [] });

const doisFatos = [
  { parte: 1, trecho: 'O muro caiu em 1991.', afirmacao: 'O Muro de Berlim caiu em 1991', busca: 'Muro de Berlim queda' },
  { parte: 2, trecho: 'A Paulista tem 2,8 km.', afirmacao: 'A Avenida Paulista tem 2,8 km', busca: 'Avenida Paulista extensão' },
];

describe('checagem de fatos do roteiro', () => {
  it('ficção sem fato real: nada para checar, nenhum problema', async () => {
    const r = await checarFatos(['Beto acordou no dia 37 com fome.'], fatosLlm([]), []);
    expect(r.fatos).toEqual([]);
    expect(problemasDosFatos(r)).toEqual([]);
  });

  it('fato errado vira problema grave com o dado certo e a fonte', async () => {
    const v: Verificador = async () => ({ nome: 'teste', resultado: [
      { status: 'errado', correcao: 'caiu em 1989', fontes: ['https://pt.wikipedia.org/wiki/Muro_de_Berlim'] },
      { status: 'confirmado', correcao: '', fontes: ['https://x.org'] },
    ] });
    const r = await checarFatos(['O muro caiu em 1991.', 'A Paulista tem 2,8 km.'], fatosLlm(doisFatos), [v]);
    const p = problemasDosFatos(r);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ parte: 1, gravidade: 'grave', trecho: 'O muro caiu em 1991.' });
    expect(p[0].correcao).toContain('1989');
    expect(relatorioDosFatos(r)).toContain('❌');
  });

  it('se a primeira fonte falha, tenta a próxima; se todas falham, nada é confirmado (sai do roteiro)', async () => {
    const quebra: Verificador = async () => { throw new Error('Gemini 500'); };
    const ok: Verificador = vi.fn(async () => ({ nome: 'segunda', resultado: [{ status: 'confirmado' as const, fontes: ['https://a'] }, { status: 'confirmado' as const, fontes: ['https://b'] }] }));
    const r = await checarFatos(['a', 'b'], fatosLlm(doisFatos), [quebra, ok]);
    expect(r.fonte).toBe('segunda');
    expect(r.avisos).toEqual(['Gemini 500']);
    expect(problemasDosFatos(r)).toEqual([]);

    const nada = await checarFatos(['a', 'b'], fatosLlm(doisFatos), [quebra]);
    expect(problemasDosFatos(nada)).toHaveLength(2);
    expect(problemasDosFatos(nada).every((p) => p.gravidade === 'grave')).toBe(true);
  });

  it('Wikipédia: a IA só pode usar o trecho achado; "confirmado" sem link não vale', async () => {
    const buscar = vi.fn(async (t: string) => (/Muro/.test(t) ? [{ url: 'https://pt.wikipedia.org/wiki/Muro_de_Berlim', texto: 'O muro caiu em 9 de novembro de 1989.' }] : []));
    const juiz: Llm = async (system, msgs) => {
      if (/separa FATOS/.test(system)) return JSON.stringify({ fatos: doisFatos });
      expect(msgs[0].text).toContain('caiu em 9 de novembro de 1989');
      return JSON.stringify({ fatos: [{ indice: 0, status: 'errado', correcao: '1989', fonte: 'https://pt.wikipedia.org/wiki/Muro_de_Berlim' }, { indice: 1, status: 'confirmado', fonte: '' }] });
    };
    const r = await checarFatos(['a', 'b'], juiz, [verificarComWikipedia(buscar)]);
    expect(r.fatos.map((f) => f.status)).toEqual(['errado', 'sem_fonte']);
  }, 10_000);
});
