/**
 * Contas do YouTube dos canais (login do Google, OAuth 2.0).
 * O ID e o segredo do app Google ficam no cofre (youtube-client-id / youtube-client-secret).
 * O token de acesso de cada canal também fica no cofre, criptografado (id "yt-<canal>").
 * Nada disso chega ao painel: ele só vê "conectada" e o nome do canal.
 */
import { randomBytes } from 'node:crypto';
import { FactoryError } from './store.ts';
import type { KeyVault } from './vault.ts';

export const YT_CLIENT_ID = 'youtube-client-id';
export const YT_CLIENT_SECRET = 'youtube-client-secret';
const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const STATE_TTL_MS = 10 * 60_000;
const CHANNEL_RE = /^[a-z0-9][a-z0-9-]{0,35}$/;

export interface YouTubeAccount {
  canalId: string;
  canalYoutube: string;
  conectadaEm: number;
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export class YouTubeAccounts {
  private readonly pending = new Map<string, { canalId: string; redirectUri: string; at: number }>();

  constructor(
    private readonly vault: KeyVault,
    private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i),
    private readonly now: () => number = Date.now,
  ) {}

  /** Monta o endereço do Google para o usuário autorizar a conta. */
  connectUrl(canalId: string, redirectUri: string): string {
    if (!CHANNEL_RE.test(canalId)) throw new FactoryError('bad_request', 'canal inválido');
    const clientId = this.vault.get(YT_CLIENT_ID);
    if (!clientId || !this.vault.get(YT_CLIENT_SECRET)) throw new FactoryError('conflict', 'cadastre antes o ID e o segredo do app Google');
    for (const [s, v] of this.pending) if (this.now() - v.at > STATE_TTL_MS) this.pending.delete(s);
    const state = randomBytes(24).toString('base64url');
    this.pending.set(state, { canalId, redirectUri, at: this.now() });
    const q = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent select_account',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }

  /** Volta do Google: troca o código pelo token e guarda no cofre. */
  async finish(code: string, state: string): Promise<YouTubeAccount> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || this.now() - p.at > STATE_TTL_MS) throw new FactoryError('forbidden', 'pedido expirado, tente conectar de novo');
    const clientId = this.vault.get(YT_CLIENT_ID);
    const secret = this.vault.get(YT_CLIENT_SECRET);
    if (!clientId || !secret) throw new FactoryError('conflict', 'app Google não configurado');
    const tok = (await (await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: secret, redirect_uri: p.redirectUri, grant_type: 'authorization_code' }).toString(),
    })).json()) as { refresh_token?: string; access_token?: string };
    if (!tok.refresh_token || !tok.access_token) throw new FactoryError('bad_request', 'o Google não liberou o acesso');
    let title = 'Canal do YouTube';
    try {
      const r = (await (await this.fetchImpl('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${tok.access_token}` } })).json()) as { items?: { snippet?: { title?: string } }[] };
      title = (r.items?.[0]?.snippet?.title ?? title).slice(0, 40);
    } catch {
      /* o nome é só informativo */
    }
    this.vault.set(`yt-${p.canalId}`, tok.refresh_token, title);
    return { canalId: p.canalId, canalYoutube: title, conectadaEm: this.now() };
  }

  list(): YouTubeAccount[] {
    return this.vault.accounts('yt-').map((a) => ({ canalId: a.id.slice(3), canalYoutube: a.nome, conectadaEm: a.at }));
  }

  disconnect(canalId: string): void {
    if (!CHANNEL_RE.test(canalId)) throw new FactoryError('bad_request', 'canal inválido');
    this.vault.remove(`yt-${canalId}`);
  }
}
