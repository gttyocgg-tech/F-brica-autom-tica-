// ============================================================
// server/factory/gates.ts — portão único antes do render
// ============================================================
import { assertOriginality } from './originality.ts';
import { assertBudget } from './budget.ts';
import { assertAssetsApproved } from './preflight.ts';
import { assertCompliance } from './compliance.ts';
import { assertCta, ctaSpec } from './cta.ts';

export async function preRenderGate(videoId: string, meta: Parameters<typeof assertCompliance>[1], durationSec: number) {
  await assertOriginality(videoId);
  await assertAssetsApproved(videoId);
  await assertCta(ctaSpec({ fontFamily: 'Inter', fontSize: 64 }), durationSec);
  await assertBudget(videoId);
  await assertCompliance(videoId, meta);
}
