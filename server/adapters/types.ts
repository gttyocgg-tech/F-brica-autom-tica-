/**
 * Provider adapter contract. An adapter converts what a provider's integration
 * POSTs to the local service (POST /api/events/:provider) into NormalizedEvents.
 *
 * Adapters MUST:
 *  - validate every field (types, lengths, charset) and drop anything unexpected,
 *  - never forward prompts, file contents, command lines or tool arguments,
 *  - return [] for payloads they cannot understand (never throw on bad input).
 */
import type { NormalizedEvent, ProviderId } from '../../shared/protocol.ts';

export interface ProviderAdapter {
  id: ProviderId;
  displayName: string;
  /** Whether this adapter is implemented and enabled in this version. */
  implemented: boolean;
  /**
   * @param body       parsed JSON body of the request (untrusted)
   * @param receivedAt epoch ms when the service received it
   */
  normalize(body: unknown, receivedAt: number): NormalizedEvent[];
}

/**
 * Envelope POSTed by integrations (e.g. integrations/claude-code/hook.mjs):
 *   { v: 1, source: 'hook' | 'simulator', ts: <epoch ms>, payload: { ...sanitized provider fields } }
 * source === 'simulator' MUST produce events with simulated: true.
 */
export interface IngestEnvelope {
  v: 1;
  source: 'hook' | 'simulator';
  ts: number;
  payload: Record<string, unknown>;
}
