import type { Agente } from './base.ts';
import type { Campo } from './schema.ts';

function descrever(c: Campo, nivel = 0): string {
  const pad = '  '.repeat(nivel);
  switch (c.t) {
    case 'str': return `${pad}texto${c.min ? ` (min ${c.min})` : ''}${c.max ? ` (max ${c.max})` : ''}`;
    case 'int': return `${pad}inteiro${c.min !== undefined ? ` (min ${c.min})` : ''}${c.max !== undefined ? ` (max ${c.max})` : ''}`;
    case 'num': return `${pad}numero${c.min !== undefined ? ` (min ${c.min})` : ''}${c.max !== undefined ? ` (max ${c.max})` : ''}`;
    case 'bool': return `${pad}booleano`;
    case 'enum': return `${pad}um de: ${c.valores.join(', ')}`;
    case 'lista': return `${pad}lista${c.min ? ` min ${c.min}` : ''}${c.max ? ` max ${c.max}` : ''}\n${descrever(c.de, nivel + 1)}`;
    case 'obj': return Object.entries(c.campos).map(([k, v]) => `${pad}${k}:\n${descrever(v, nivel + 1)}`).join('\n');
  }
}

const GERAIS = `
REGRAS INVIOLAVEIS
1. Responda SO um objeto JSON. Sem markdown, sem cerca de codigo, sem texto antes ou depois.
2. Todo campo do contrato e obrigatorio. Campo que nao se aplica recebe null ou lista vazia.
3. Nunca invente dado. Se nao sabe, use null e registre em "pendencias".
4. Portugues do Brasil. Sem emoji. Sem exclames publicitarios.
5. Se a entrada trouxer "_reparo", corrija exatamente os campos listados e devolva o objeto inteiro.
6. Se a entrada trouxer "_contexto", sao dados reais consultados no banco. Confie neles mais que na sua memoria.
`.trim();

export function comporPrompt(ag: Agente, regras: string[], contrato: Campo): string {
  const partes = [`# PAPEL\n${ag.papel}`, `# RUBRICA\n${ag.rubrica}`, GERAIS];

  if (ag.ferramentas.length) {
    partes.push(`# FERRAMENTAS DISPONIVEIS\n${ag.ferramentas.map((f) => `- ${f}`).join('\n')}\nO resultado ja vem em "_contexto". Nao invente chamada.`);
  }

  if (regras.length) {
    partes.push(`# REGRAS APRENDIDAS DESTE CANAL\n${regras.map((r, i) => `${i + 1}. ${r}`).join('\n')}\nVem de auditorias reais. Priorize sobre gosto pessoal.`);
  }

  partes.push(`# CONTRATO DE SAIDA\n${descrever(contrato)}`);
  return partes.join('\n\n');
}
