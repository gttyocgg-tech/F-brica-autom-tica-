// ============================================================
// tests/originality.test.ts
// ============================================================
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
});
import { analyze } from '../server/factory/originality.ts';

const FONTE = `
O motor V8 nasceu nos anos 1930 e se popularizou nos Estados Unidos.
A produção cresceu durante os anos 1950 e 1960.
A crise do petróleo de 1973 reduziu o consumo de combustível.
Fabricantes europeus adotaram motores menores na mesma época.
O V8 sobreviveu em picapes e carros esportivos.
`;

const COPIADO = `
O motor V8 nasceu nos anos 1930 e se popularizou nos Estados Unidos.
A produção cresceu durante os anos 1950 e 1960.
A crise do petróleo de 1973 reduziu o consumo de combustível.
O V8 sobreviveu em picapes e carros esportivos.
`;

const ORIGINAL = `
Por que o V8 insiste em não morrer? Porque a conta nunca fechou do lado de quem manda.
O que explica a sobrevida é a margem: um V8 de 5.7 litros rende 12 mil dólares de lucro por unidade
contra 2 mil de um quatro-cilindros equivalente.
No entanto, a Europa olhou para o mesmo problema e escolheu o caminho oposto,
o que empurrou o bloco pequeno para o padrão do continente.
Na prática, o V8 virou artigo de nicho e o nicho paga caro.
`;

describe('analyze', () => {
  it('reprova roteiro que só reformula a fonte', () => {
    const r = analyze(FONTE, COPIADO);
    expect(r.passed).toBe(false);
    expect(r.literalRatio).toBeGreaterThan(0.8);
    expect(r.ownRatio).toBeLessThan(0.25);
    expect(r.score).toBeLessThan(5);
  });

  it('aprova roteiro com análise e dado novo', () => {
    const r = analyze(FONTE, ORIGINAL);
    expect(r.passed).toBe(true);
    expect(r.ownRatio).toBeGreaterThanOrEqual(0.25);
    expect(r.score).toBeGreaterThan(6);
  });

  it('conta apenas números que a fonte não traz', () => {
    expect(analyze(FONTE, COPIADO).factsAdded).toBe(0);
    expect(analyze(FONTE, ORIGINAL).factsAdded).toBeGreaterThan(0);
  });

  it('marca frases copiadas e devolve briefing de reescrita', () => {
    const r = analyze(FONTE, COPIADO);
    expect(r.sentences.every((s) => s.verdict === 'literal')).toBe(true);
    expect(r.sentences[0].matchedGram).toBeTruthy();
  });

  it('trata fonte vazia sem explodir', () => {
    const r = analyze('', COPIADO);
    expect(r.literalRatio).toBe(0);
    expect(r.passed).toBe(true);
  });

  it('não considera frase curta isolada como cópia', () => {
    const r = analyze('O V8 morreu.', 'Ele parou. Fim. Virou lenda de garagem.');
    expect(r.sentences.some((s) => s.verdict !== 'literal')).toBe(true);
  });

  it('é determinístico', () => {
    expect(analyze(FONTE, ORIGINAL)).toEqual(analyze(FONTE, ORIGINAL));
  });
});