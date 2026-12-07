// ============================================================
// server/factory/compliance.ts  (3)
// ============================================================
import { pool } from './db.ts';
import { unlicensedAssets } from './assets.ts';
import { checkDuplicates, NEAR_DUP } from './duplicate.ts';

export interface Meta {
  title: string;
  description: string;
  tags: string[];
  durationSec: number;
  hasNarration: boolean;
  thumbnail: { contrast: number; inkCoverage: number; smallLegibility: number };
  synthetic: boolean;
  language: string;
  script: string;
}

export interface CheckResult {
  id: string;
  severity: 'block' | 'warn';
  ok: boolean;
  detail?: string;
}

const CHECKS: { id: string; severity: 'block' | 'warn'; run: (v: string, m: Meta) => Promise<CheckResult> }[] = [
  {
    id: 'licencas',
    severity: 'block',
    run: async (v) => {
      const falta = await unlicensedAssets(v);
      return { id: 'licencas', severity: 'block', ok: falta.length === 0, detail: `${falta.length} asset(s) sem licença` };
    },
  },
  {
    id: 'titulo',
    severity: 'block',
    run: async (_v, m) => ({ id: 'titulo', severity: 'block', ok: m.title.trim().length >= 8 && m.title.length <= 100 }),
  },
  {
    id: 'descricao',
    severity: 'block',
    run: async (_v, m) => ({
      id: 'descricao',
      severity: 'block',
      ok: m.description.trim().length >= 60 && /fonte|cr[eé]dito|licen/i.test(m.description),
    }),
  },
  {
    id: 'narracao',
    severity: 'block',
    run: async (_v, m) => ({ id: 'narracao', severity: 'block', ok: m.hasNarration }),
  },
  {
    id: 'duracao',
    severity: 'block',
    run: async (_v, m) => ({ id: 'duracao', severity: 'block', ok: m.durationSec >= 60 && m.durationSec <= 1800 }),
  },
  {
    id: 'capa_contraste',
    severity: 'block',
    run: async (_v, m) => ({ id: 'capa_contraste', severity: 'block', ok: m.thumbnail.contrast >= 4.5, detail: `contraste ${m.thumbnail.contrast.toFixed(2)}` }),
  },
  {
    id: 'capa_area',
    severity: 'warn',
    run: async (_v, m) => ({ id: 'capa_area', severity: 'warn', ok: m.thumbnail.inkCoverage <= 0.4, detail: `texto em ${(m.thumbnail.inkCoverage * 100).toFixed(0)}% da área` }),
  },
  {
    id: 'capa_miniatura',
    severity: 'block',
    run: async (_v, m) => ({ id: 'capa_miniatura', severity: 'block', ok: m.thumbnail.smallLegibility >= 0.5 }),
  },
  {
    id: 'ia_declarada',
    severity: 'block',
    run: async (_v, m) => ({ id: 'ia_declarada', severity: 'block', ok: m.synthetic === true }),
  },
  {
    id: 'idioma',
    severity: 'block',
    run: async (_v, m) => ({ id: 'idioma', severity: 'block', ok: /^[a-z]{2}(-[A-Z]{2})?$/.test(m.language) }),
  },
  {
    id: 'tags',
    severity: 'warn',
    run: async (_v, m) => ({ id: 'tags', severity: 'warn', ok: m.tags.length >= 3 && m.tags.length <= 30 }),
  },
  {
    id: 'duplicata',
    severity: 'warn',
    run: async (v, m) => {
      const { rows } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM content_fingerprints WHERE video_id = $1`, [v]);
      const hits = await checkDuplicates(rows[0]?.channel_id ?? '', m.script);
      const grave = hits.filter((h) => h.distance <= NEAR_DUP / 2);
      return { id: 'duplicata', severity: 'warn', ok: grave.length === 0, detail: `${grave.length} quase-idêntico(s)` };
    },
  },
];

export async function runCompliance(videoId: string, meta: Meta) {
  const results: CheckResult[] = [];
  for (const c of CHECKS) {
    try {
      results.push(await c.run(videoId, meta));
    } catch (e) {
      results.push({ id: c.id, severity: c.severity, ok: false, detail: (e as Error).message });
    }
  }
  const passed = results.every((r) => r.ok || r.severity === 'warn');
  await pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,$2,$3)`, [videoId, passed, JSON.stringify(results)]);
  return { passed, results };
}

export async function assertCompliance(videoId: string, meta: Meta): Promise<void> {
  const r = await runCompliance(videoId, meta);
  if (!r.passed) {
    const fails = r.results.filter((x) => !x.ok && x.severity === 'block').map((x) => `${x.id}${x.detail ? ` (${x.detail})` : ''}`);
    throw new Error(`compliance reprovado: ${fails.join(', ')}`);
  }
}
