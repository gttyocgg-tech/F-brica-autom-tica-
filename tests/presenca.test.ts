// Presença: agentes do servidor aparecem trabalhando no motor do escritório e terminam junto com o trabalho.
import { afterEach, describe, expect, it } from 'vitest';
import { OfficeEngine } from '../shared/engine.ts';
import { ligar, trabalhando } from '../server/presenca.ts';

afterEach(() => ligar(null));

describe('presença dos agentes do servidor', () => {
  it('sem ligar(): só roda a função', async () => {
    expect(await trabalhando('pauteiro', 'Canal X', 'tarefa', async () => 42)).toBe(42);
  });

  it('aparece trabalhando durante a tarefa e passa a "done" depois', async () => {
    const engine = new OfficeEngine();
    ligar((e) => engine.ingest(e));
    let solta!: () => void;
    const espera = new Promise<void>((r) => { solta = r; });

    const p = trabalhando('pauteiro', 'Apocalipse Zumbi', 'Buscando ideias', async () => { await espera; return 'ok'; });
    const durante = engine.snapshot().agents.find((a) => a.name === 'Pauteiro');
    expect(durante).toMatchObject({ state: 'working', projectName: 'Apocalipse Zumbi', role: 'Pesquisa · Pauta' });
    expect(durante!.stateSince).toBeGreaterThan(0);

    solta();
    expect(await p).toBe('ok');
    expect(engine.snapshot().agents.find((a) => a.name === 'Pauteiro')?.state).toBe('done');
  });

  it('erro da tarefa passa adiante e o agente não fica preso em "trabalhando"', async () => {
    const engine = new OfficeEngine();
    ligar((e) => engine.ingest(e));
    await expect(trabalhando('roteirista', 'Canal Y', 't', async () => { throw new Error('falhou'); })).rejects.toThrow('falhou');
    expect(engine.snapshot().agents.find((a) => a.name === 'Roteirista')?.state).not.toBe('working');
  });

  it('um canal e um papel = um personagem (não duplica a cada tarefa)', async () => {
    const engine = new OfficeEngine();
    ligar((e) => engine.ingest(e));
    for (let i = 0; i < 3; i++) await trabalhando('narrador', 'Canal Z', 'n', async () => i);
    expect(engine.snapshot().agents.filter((a) => a.name === 'Narrador')).toHaveLength(1);
  });

  it('erro dentro do motor não derruba o trabalho', async () => {
    ligar(() => { throw new Error('motor quebrou'); });
    expect(await trabalhando('auditor', 'C', 't', async () => 7)).toBe(7);
  });
});
