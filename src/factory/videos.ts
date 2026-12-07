/** Vídeos prontos de demonstração (SIMULADOS) para a aba "Prontos". */

export type ReadyState = 'programado' | 'aguardando' | 'publicado';

export interface AuditIssue {
  sev: 'grave' | 'medio' | 'leve';
  /** Minuto no vídeo (mm:ss). */
  at: string;
  text: string;
}

export interface DemoVideo {
  id: string;
  channel: string;
  title: string;
  description: string;
  tags: string[];
  /** Nota do Auditor de 0 a 10. Aprovado a partir de 9,9 sem erro grave. */
  score: number;
  rounds: number;
  parts: { label: string; score: number }[];
  issues: AuditIssue[];
  state: ReadyState;
  /** Data e hora da postagem (texto pronto). */
  publishAt?: string;
}

export const AUDIT_PASS = 9.9;

export function isApproved(v: DemoVideo): boolean {
  return v.score >= AUDIT_PASS && !v.issues.some((i) => i.sev === 'grave');
}

export const DEMO_VIDEOS: readonly DemoVideo[] = [
  {
    id: 'v1',
    channel: 'Canal de Carros',
    title: 'Por que o motor V8 ainda não morreu',
    description: 'A história do V8, de onde veio e por que ele resiste.\n\nFontes: Wikimedia Commons (domínio público).',
    tags: ['v8', 'motor', 'carros'],
    score: 9.9,
    rounds: 4,
    parts: [
      { label: 'Roteiro', score: 10 },
      { label: 'Narração', score: 9.9 },
      { label: 'Edição', score: 9.9 },
      { label: 'Capa e texto', score: 10 },
      { label: 'Diretrizes YT', score: 10 },
    ],
    issues: [],
    state: 'programado',
    publishAt: '12/12 · 11:00',
  },
  {
    id: 'v2',
    channel: 'Canal de Carros',
    title: 'Os carros mais raros do mundo',
    description: 'Lista dos carros mais raros já produzidos.',
    tags: ['raros', 'carros'],
    score: 9.4,
    rounds: 10,
    parts: [
      { label: 'Roteiro', score: 9.2 },
      { label: 'Narração', score: 9.8 },
      { label: 'Edição', score: 9.5 },
      { label: 'Capa e texto', score: 10 },
      { label: 'Diretrizes YT', score: 9 },
    ],
    issues: [
      { sev: 'grave', at: '02:14', text: 'Data errada: diz "1943", a fonte diz "1944".' },
      { sev: 'grave', at: '05:37', text: 'Imagem sem licença registrada (cena 12).' },
      { sev: 'medio', at: '07:02', text: 'Áudio da narração corta no fim da frase.' },
      { sev: 'leve', at: '09:45', text: 'Legenda 0,4 s atrasada.' },
    ],
    state: 'aguardando',
  },
  {
    id: 'v3',
    channel: 'Canal de História',
    title: 'A batalha que mudou a Segunda Guerra',
    description: 'Resumo da batalha, com mapas e fontes.\n\nCréditos: Biblioteca do Congresso (domínio público).',
    tags: ['história', 'guerra'],
    score: 9.9,
    rounds: 3,
    parts: [
      { label: 'Roteiro', score: 9.9 },
      { label: 'Narração', score: 10 },
      { label: 'Edição', score: 9.9 },
      { label: 'Capa e texto', score: 10 },
      { label: 'Diretrizes YT', score: 10 },
    ],
    issues: [],
    state: 'programado',
    publishAt: '13/12 · 11:00',
  },
];
