import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KeyVault } from '../server/factory/vault.ts';
import { YouTubeAccounts } from '../server/factory/youtube.ts';

const REDIRECT = 'https://office.example/api/fabrica/youtube/retorno';

function setup() {
  const vault = new KeyVault(fs.mkdtempSync(path.join(os.tmpdir(), 'yt-')), 'segredo');
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (url.includes('oauth2.googleapis.com')) return { ok: true, json: async () => ({ refresh_token: 'refresh-token-abc', access_token: 'acc' }) };
    return { ok: true, json: async () => ({ items: [{ snippet: { title: 'Canal Carros BR' } }] }) };
  };
  return { vault, yt: new YouTubeAccounts(vault, fetchImpl), calls };
}

describe('YouTubeAccounts', () => {
  it('needs the Google app configured first', () => {
    const { yt } = setup();
    expect(() => yt.connectUrl('carros', REDIRECT)).toThrow(/cadastre/);
  });

  it('connects a channel with a one-time state and keeps the token only in the vault', async () => {
    const { vault, yt } = setup();
    vault.set('youtube-client-id', 'client-id-123456');
    vault.set('youtube-client-secret', 'client-secret-123456');
    const url = new URL(yt.connectUrl('carros', REDIRECT));
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('scope')).toContain('youtube.upload');
    const state = url.searchParams.get('state')!;
    await expect(yt.finish('codigo', 'state-falso')).rejects.toThrow();
    const acc = await yt.finish('codigo', state);
    expect(acc).toMatchObject({ canalId: 'carros', canalYoutube: 'Canal Carros BR' });
    expect(vault.get('yt-carros')).toBe('refresh-token-abc');
    expect(yt.list().map((a) => a.canalId)).toEqual(['carros']);
    expect(vault.list().some((k) => k.id.startsWith('yt-'))).toBe(false);
    await expect(yt.finish('codigo', state)).rejects.toThrow();
    yt.disconnect('carros');
    expect(yt.list()).toEqual([]);
  });

  it('rejects bad channel ids', () => {
    const { vault, yt } = setup();
    vault.set('youtube-client-id', 'client-id-123456');
    vault.set('youtube-client-secret', 'client-secret-123456');
    expect(() => yt.connectUrl('../x', REDIRECT)).toThrow();
  });
});
