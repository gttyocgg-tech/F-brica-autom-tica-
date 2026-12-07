import { beforeEach, describe, expect, it } from 'vitest';
import { tidySummary, DEMO_FOLDER_VIDEOS, kindOf, manifestToVideo, matchesKind, visibleFolders } from '../src/factory/folders.ts';
import { factoryProfiles, roleOfKey } from '../src/factory/roles.ts';
import { replyFor, resetChat, getMessages, sendMessage } from '../src/factory/chat.ts';
import { clearSchedule, formatSchedule, getSchedules, resetSchedules, setSchedule, toInstant, uploadAt } from '../src/factory/schedule.ts';

describe('schedule', () => {
  beforeEach(() => resetSchedules());
  const NOW = new Date(2026, 11, 7, 9, 0).getTime(); // 07/12/2026 09:00 local
  const ok = { channelId: 'carros', visibility: 'publico' as const };

  it('saves with absolute instants, formats and clears', () => {
    const r = setSchedule('v1', { date: '2026-12-12', time: '11:00', ...ok }, { now: NOW });
    expect(r).toEqual({ ok: true });
    const s = getSchedules().v1;
    expect(formatSchedule(s)).toBe('12/12 · 11:00');
    expect(Date.parse(s.publishAtIso) - Date.parse(s.uploadAtIso)).toBe(60 * 60_000);
    expect(s.publishAtIso).toBe(toInstant('2026-12-12', '11:00').toISOString());
    clearSchedule('v1');
    expect(getSchedules().v1).toBeUndefined();
  });

  it('private uploads at the chosen time', () => {
    setSchedule('v1', { date: '2026-12-12', time: '11:00', channelId: 'carros', visibility: 'privado' }, { now: NOW });
    expect(getSchedules().v1.uploadAtIso).toBe(getSchedules().v1.publishAtIso);
  });

  it('uploads one hour before the premiere, across midnight too', () => {
    expect(uploadAt({ date: '2026-12-12', time: '11:00' })).toEqual({ date: '2026-12-12', time: '10:00' });
    expect(uploadAt({ date: '2026-12-12', time: '00:30' })).toEqual({ date: '2026-12-11', time: '23:30' });
  });

  it('rejects fake dates, bad times, no channel, bad visibility', () => {
    const t = (i: object, opts = {}) => setSchedule('v1', { date: '2026-12-12', time: '11:00', ...ok, ...i }, { now: NOW, ...opts });
    expect(t({ date: '2026-02-31' }).error).toMatch(/inexistente/);
    expect(t({ date: '12/12/2026' }).ok).toBe(false);
    expect(t({ time: '25:00' }).error).toMatch(/Horário/);
    expect(t({ time: '6pm' }).ok).toBe(false);
    expect(t({ channelId: undefined }).error).toMatch(/canal/);
    expect(t({ visibility: 'secreto' as never }).ok).toBe(false);
    expect(Object.keys(getSchedules())).toHaveLength(0);
  });

  it('enforces the lead time, the 90-day limit, grave issues and connection', () => {
    expect(setSchedule('v1', { date: '2026-12-07', time: '10:00', ...ok }, { now: NOW }).error).toMatch(/70 min/);
    expect(setSchedule('v1', { date: '2026-12-07', time: '10:10', ...ok }, { now: NOW }).ok).toBe(true);
    resetSchedules();
    expect(setSchedule('v1', { date: '2027-04-01', time: '11:00', ...ok }, { now: NOW }).error).toMatch(/90 dias/);
    expect(setSchedule('v1', { date: '2026-12-12', time: '11:00', ...ok }, { now: NOW, hasGraveIssue: true }).error).toMatch(/graves/);
    expect(setSchedule('v1', { date: '2026-12-12', time: '11:00', ...ok }, { now: NOW, channelConnected: () => false }).error).toMatch(/conectado/);
  });

  it('keeps at least 30 minutes between videos of the same channel only', () => {
    setSchedule('v1', { date: '2026-12-12', time: '11:00', ...ok }, { now: NOW });
    expect(setSchedule('v2', { date: '2026-12-12', time: '11:20', ...ok }, { now: NOW }).error).toMatch(/v1/);
    expect(setSchedule('v2', { date: '2026-12-12', time: '11:30', ...ok }, { now: NOW }).ok).toBe(true);
    expect(setSchedule('v3', { date: '2026-12-12', time: '11:10', channelId: 'historia', visibility: 'publico' }, { now: NOW }).ok).toBe(true);
    expect(setSchedule('v1', { date: '2026-12-12', time: '11:05', ...ok }, { now: NOW }).error).toMatch(/v2|30 min/);
  });
});

describe('folders', () => {
  it('classifies files by extension', () => {
    expect(kindOf('capa.JPG')).toBe('imagem');
    expect(kindOf('video.mp4')).toBe('video');
    expect(kindOf('roteiro.md')).toBe('texto');
    expect(kindOf('narracao.mp3')).toBe('audio');
    expect(kindOf('x.bin')).toBe('outro');
    expect(matchesKind({ name: 'a.jpg', size: 1, kind: 'imagem', path: 'x/a.jpg' }, 'video')).toBe(false);
  });

  it('only shows agent folders after the work started', () => {
    const novo = DEMO_FOLDER_VIDEOS.find((v) => v.videoId.includes('eletricos'))!;
    expect(visibleFolders(novo.folders).map((f) => f.role)).toEqual(['pauteiro']);
  });

  it('maps a server manifest to agent folders with paths', () => {
    const v = manifestToVideo('Canal', {
      id: 'v', channel: 'c', title: 'T',
      stages: { roteirista: { status: 'aprovado' } },
      files: [{ path: '02-roteirista/roteiro.md', size: 5, role: 'roteirista' }],
    });
    const f = visibleFolders(v.folders);
    expect(f).toHaveLength(1);
    expect(f[0].files[0]).toMatchObject({ name: 'roteiro.md', kind: 'texto', path: '02-roteirista/roteiro.md' });
  });
});

describe('factory roles', () => {
  it('fits the 10 desks of the house and knows the Publicador', () => {
    const profiles = factoryProfiles();
    expect(profiles.length).toBeLessThanOrEqual(10);
    expect(profiles.some((p) => p.agentName === 'Publicador')).toBe(true);
    expect(roleOfKey('demo:fab-carros-publicador')).toBe('publicador');
  });
});

describe('chat', () => {
  it('stores the command and gets an answer from the chosen agent', () => {
    resetChat();
    expect(sendMessage('publicador', 'programe os vídeos de uma semana')).toBe(true);
    const [mine, answer] = getMessages();
    expect(mine.from).toBe('voce');
    expect(answer.from).toBe('publicador');
    expect(answer.text).toContain('7 dias');
    expect(sendMessage('todos', '   ')).toBe(false);
    expect(replyFor('publicador', 'a api do youtube falhou').alert).toBe(true);
    resetChat();
  });
});

describe('tidySummary', () => {
  it('describes what the Mordomo did', () => {
    expect(tidySummary({ repaired: [], purged: [] })).toContain('tudo certo');
    expect(tidySummary({ repaired: ['a/b'], purged: ['1__x', '2__y'] })).toBe('Mordomo: recriei 1 pasta que estava faltando e esvaziei 2 itens da lixeira com mais de 7 dias.');
  });
});
