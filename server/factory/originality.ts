// ============================================================
// server/factory/originality.ts
// ============================================================
import { pool } from './db.ts';

const TOKEN = /[a-zà-ú0-9]+/gi;
const GRAM = 4;
const ANALYSIS = /\b(porque|por isso|o que explica|no entanto|diferente de|ao contr[áa]rio|na pr[áa]tica|o problema [ée]|o que poucos|ironicamente|na verdade)\b/i;
const NUMBER = /\b\d[\d.,]*\b/g;

function words(s: string): string[] {
  return s.toLowerCase().match(TOKEN) ?? [];
}

function grams(tokens: string[], n = GRAM): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= tokens.length; i++) out.add(tokens.slice(i, i + n).join(' '));
  if (out.size === 0 && tokens.length) out.add(tokens.join(' '));
  return out;
}

function sentences(s: string): string[] {
  return s
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

export type Verdict = 'literal' | 'proprio' | 'analise';

export interface SentenceAudit {
  text: string;
  verdict: Verdict;
  matchedGram?: string;
}

export interface OriginalityReport {
  score: number;
  ownRatio: number;
  literalRatio: number;
  passed: boolean;
  sentences: SentenceAudit[];
  factsAdded: number;
}

/** Determinístico: mede cópia literal, conteúdo próprio e análise. */
export function analyze(source: string, script: string): OriginalityReport {
  const srcGrams = grams(words(source));
  const nums = new Set(source.match(NUMBER) ?? []);

  const audited: SentenceAudit[] = sentences(script).map((text) => {
    const g = grams(words(text));
    for (const gram of g) {
      if (srcGrams.has(gram)) return { text, verdict: 'literal', matchedGram: gram };
    }
    if (ANALYSIS.test(text)) return { text, verdict: 'analise' };
    return { text, verdict: 'proprio' };
  });

  const total = Math.max(1, audited.length);
  const literal = audited.filter((a) => a.verdict === 'literal').length;
  const own = audited.filter((a) => a.verdict !== 'literal').length;
  const analise = audited.filter((a) => a.verdict === 'analise').length;

  const ownRatio = own / total;
  const literalRatio = literal / total;
  const factsAdded = (script.match(NUMBER) ?? []).filter((n) => !nums.has(n)).length;

  // 60% conteúdo próprio, 25% análise explícita, 15% dado novo
  const score = ownRatio * 6 + Math.min(1, analise / Math.max(1, total * 0.2)) * 2.5 + Math.min(1, factsAdded / 3) * 1.5;

  return {
    score: +Math.min(10, score).toFixed(2),
    ownRatio: +ownRatio.toFixed(4),
    literalRatio: +literalRatio.toFixed(4),
    passed: ownRatio >= 0.25,
    sentences: audited,
    factsAdded,
  };
}

/** Refino opcional por LLM: só reclassifica, nunca inventa. */
export async function refine(script: string, report: OriginalityReport) {
  void script;
  const url = process.env.LLM_URL;
  const key = process.env.LLM_KEY;
  if (!url || !key) return null;

  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.LLM_MODEL ?? 'gpt-4o-mini',
      temperature: 0,
      messages: [
        {
          role: 'system',
          content:
            'Classifique cada frase como "copia" (reformula a fonte sem acrescentar), ' +
            '"analise" (explica causa, consequência, compara ou interpreta) ou ' +
            '"proprio" (traz informação que não está na fonte). Responda só JSON ' +
            '{"items":[{"i":0,"classe":"..."}],"notas":["..."]}.',
        },
        { role: 'user', content: `FONTE:\n${report.sentences.map((s) => s.text).join('\n')}` },
      ],
      response_format: { type: 'json_object' },
    }),
  });
  if (!r.ok) return null;
  return ((await r.json()) as { choices: { message: { content: string } }[] }).choices[0].message.content;
}

export async function runOriginality(videoId: string) {
  const { rows } = await pool.query<{ source_text: string | null }>(`SELECT source_text FROM videos WHERE id = $1`, [videoId]);
  const { rows: s } = await pool.query<{ texto: string }>(`SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  const source = rows[0]?.source_text;
  const script = s[0]?.texto;
  if (!source || !script) throw new Error('fonte ou roteiro ausente');

  const rep = analyze(source, script);
  const notes = await refine(script, rep).catch(() => null);

  await pool.query(
    `INSERT INTO originality_runs (video_id, own_ratio, literal_ratio, score, passed, sentences, llm_notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [videoId, rep.ownRatio, rep.literalRatio, rep.score, rep.passed, JSON.stringify(rep.sentences), notes],
  );
  return rep;
}

export async function assertOriginality(videoId: string) {
  const { rows } = await pool.query<{ value: boolean }>(`SELECT value FROM settings WHERE key = 'originality_block'`);
  if (rows[0]?.value === false) return;

  const { rows: min } = await pool.query<{ value: number }>(`SELECT value FROM settings WHERE key = 'originality_min'`);
  const floor = Number(min[0]?.value ?? 0.25);

  const { rows: last } = await pool.query<{ own_ratio: string; passed: boolean }>(`SELECT own_ratio, passed FROM originality_runs WHERE video_id = $1 ORDER BY created_at DESC LIMIT 1`, [videoId]);
  if (!last[0]) throw new Error('sem medição de originalidade');
  if (!last[0].passed || Number(last[0].own_ratio) < floor) {
    throw new Error(`originalidade ${(Number(last[0].own_ratio) * 100).toFixed(0)}% abaixo de ${(floor * 100).toFixed(0)}%`);
  }
}

/** Devolve ao Roteirista as frases marcadas como cópia. */
export async function rewriteBrief(videoId: string): Promise<string> {
  const { rows } = await pool.query<{ sentences: SentenceAudit[] }>(`SELECT sentences FROM originality_runs WHERE video_id = $1 ORDER BY created_at DESC LIMIT 1`, [videoId]);
  const ruins = (rows[0]?.sentences ?? []).filter((s) => s.verdict === 'literal');
  if (!ruins.length) return '';
  return [
    'Reescreva estas frases sem repetir a estrutura da fonte. Cada uma precisa',
    'trazer causa, consequência ou dado que a fonte não traz:',
    ...ruins.map((s) => `- ${s.text}`),
  ].join('\n');
}
