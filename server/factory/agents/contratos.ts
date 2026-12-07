import type { Campo } from './schema.ts';

export const CONTRATO_PAUTA: Campo = {
  t: 'obj', campos: {
    tema: { t: 'str', min: 8, max: 120 },
    angulos: { t: 'lista', de: { t: 'str', min: 15, max: 200 }, min: 3, max: 3 },
    escolhido: { t: 'int', min: 0, max: 2 },
    justificativa: { t: 'str', min: 40, max: 500 },
    risco: { t: 'enum', valores: ['baixo', 'medio', 'alto'] },
    pendencias: { t: 'lista', de: { t: 'str' }, max: 5 },
  },
};

export const CONTRATO_ROTEIRO: Campo = {
  t: 'obj', campos: {
    texto: { t: 'str', min: 800, max: 14000 },
    duracao_estimada: { t: 'int', min: 300, max: 900 },
    proprio_pct: { t: 'num', min: 0, max: 1 },
    dados_novos: { t: 'lista', de: { t: 'str' }, min: 0, max: 12 },
    score: { t: 'num', min: 0, max: 10 },
    pendencias: { t: 'lista', de: { t: 'str' }, max: 8 },
  },
};

export const CONTRATO_AUDITORIA: Campo = {
  t: 'obj', campos: {
    score: { t: 'num', min: 0, max: 10 },
    aprovado: { t: 'bool' },
    comentarios: {
      t: 'lista', max: 20,
      de: { t: 'obj', campos: {
        at_sec: { t: 'int', min: 0, max: 1800 },
        gravidade: { t: 'enum', valores: ['grave', 'medio', 'leve'] },
        categoria: { t: 'enum', valores: ['fato', 'licenca', 'audio', 'legenda', 'capa', 'diretriz', 'originalidade', 'ritmo'] },
        problema: { t: 'str', min: 15, max: 300 },
        correcao: { t: 'str', min: 10, max: 300 },
        evidencia: { t: 'str', min: 5, max: 400 },
      } },
    },
    regra_nova: { t: 'str', min: 20, max: 200 },
  },
};

export const CONTRATO_JUIZ: Campo = {
  t: 'obj', campos: {
    veredictos: {
      t: 'lista', max: 20,
      de: { t: 'obj', campos: {
        indice: { t: 'int', min: 0, max: 19 },
        veredicto: { t: 'enum', valores: ['procedente', 'exagerado', 'falso'] },
        motivo: { t: 'str', min: 10, max: 200 },
      } },
    },
    falsos_positivos: { t: 'int', min: 0, max: 20 },
  },
};
