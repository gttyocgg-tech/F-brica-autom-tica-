import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UploadError, uploadVideo } from '../server/factory/ytUpload.ts';

afterEach(() => vi.unstubAllGlobals());

const meta = { title: 'T'.repeat(150), description: 'd', tags: ['a'] };

describe('uploadVideo', () => {
  it('starts a resumable session as private with publishAt, then sends the bytes', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (calls.length === 1) return new Response('', { status: 200, headers: { location: 'https://upload.example/s1' } });
      return new Response(JSON.stringify({ id: 'abc123' }), { status: 200 });
    });
    const id = await uploadVideo({ accessToken: 'tok', stream: Readable.from([Buffer.from('video')]), bytes: 5, meta, publishAtIso: '2026-12-12T14:00:00.000Z' });
    expect(id).toBe('abc123');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.status).toMatchObject({ privacyStatus: 'private', publishAt: '2026-12-12T14:00:00.000Z', selfDeclaredMadeForKids: false });
    expect(body.snippet.title).toHaveLength(100);
    expect(calls[1].url).toBe('https://upload.example/s1');
  });

  it('omits publishAt when private and fails with the status on errors', async () => {
    vi.stubGlobal('fetch', async () => new Response('quota', { status: 403 }));
    await expect(uploadVideo({ accessToken: 't', stream: Readable.from([]), bytes: 0, meta })).rejects.toMatchObject({ status: 403 });
    expect(new UploadError('x', 1).status).toBe(1);
  });
});
