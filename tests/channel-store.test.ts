import { beforeEach, describe, expect, it } from 'vitest';
import { addChannel, getChannels, removeChannel, resetChannels } from '../src/factory/channelStore.ts';

const base = { origin: 'novo' as const, niche: '', language: 'Português', format: 'longo' as const, referenceChannels: '', referenceThumbs: '', editingIdea: '' };

describe('channelStore', () => {
  beforeEach(() => resetChannels());

  it('adds a channel with an id and a color', () => {
    const c = addChannel({ ...base, name: '  Canal de Carros ' }, 1000);
    expect(c?.name).toBe('Canal de Carros');
    expect(c?.color).toMatch(/^#[0-9A-F]{6}$/i);
    expect(getChannels()).toHaveLength(1);
  });

  it('rejects empty and duplicate names (case-insensitive)', () => {
    expect(addChannel({ ...base, name: '   ' })).toBeNull();
    addChannel({ ...base, name: 'História' });
    expect(addChannel({ ...base, name: 'história' })).toBeNull();
    expect(getChannels()).toHaveLength(1);
  });

  it('removes a channel', () => {
    const c = addChannel({ ...base, name: 'A' })!;
    removeChannel(c.id);
    expect(getChannels()).toHaveLength(0);
  });
});
