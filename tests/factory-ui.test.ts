import { beforeEach, describe, expect, it } from 'vitest';
import { tidySummary, DEMO_FOLDER_VIDEOS, kindOf, manifestToVideo, matchesKind, visibleFolders } from '../src/factory/folders.ts';
import { factoryProfiles, roleOfKey } from '../src/factory/roles.ts';
import { replyFor, resetChat, getMessages, sendMessage } from '../src/factory/chat.ts';
import { clearSchedule, formatSchedule, getSchedules, resetSchedules, setSchedule, uploadAt } from '../src/factory/schedule.ts';

describe('schedule', () => {
  beforeEach(() => resetSchedules());

  it('saves, formats and clears a schedule', () => {
    expect(setSchedule('v1', { date: '2026-12-12', time: '18:00', visibility: 'publico' })).toBe(true);
    expect(formatSchedule(getSchedules().v1)).toBe('12/12 · 18:00');
    clearSchedule('v1');
    expect(getSchedules().v1).toBeUndefined();
  });

  it('uploads one hour before the premiere, across midnight too', () => {
    expect(uploadAt({ date: '2026-12-12', time: '11:00' })).toEqual({ date: '2026-12-12', time: '10:00' });
    expect(uploadAt({ date: '2026-12-12', time: '00:30' })).toEqual({ date: '2026-12-11', time: '23:30' });
  });

  it('rejects invalid visibility', () => {
    expect(setSchedule('v1', { date: '2026-12-12', time: '18:00', visibility: 'secreto' as never })).toBe(false);
  });

  it('rejects invalid dates and times', () => {
    expect(setSchedule('v1', { date: '12/12/2026', time: '18:00', visibility: 'publico' })).toBe(false);
    expect(setSchedule('v1', { date: '2026-12-12', time: '6pm', visibility: 'publico' })).toBe(false);
    expect(Object.keys(getSchedules())).toHaveLength(0);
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
