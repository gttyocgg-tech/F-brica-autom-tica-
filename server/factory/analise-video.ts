// ============================================================
// server/factory/analise-video.ts — mede um vídeo de referência enviado pelo dono (arquivo mp4/mov/webm)
//
// - cortes (troca de cena) e cortes por minuto, duração média de cada plano
// - quanto do vídeo é imagem parada (ilustração) e quanto é movimento
// - som: volume da voz x volume do fundo (música), efeitos/eventos sonoros (ElevenLabs Speech-to-Text)
// - fala: transcrição, palavras por minuto, frases por minuto
// - quadros: um por plano (até MAX_QUADROS), para a Modelagem olhar com a IA que enxerga
// ============================================================
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chaveElevenLabs } from './chaves.ts';

const run = promisify(execFile);
const MAX_QUADROS = 24;

export interface Medidas {
  arquivo: string;
  duracaoSeg: number;
  cortes: number;
  cortesPorMin: number;
  planoMedioSeg: number;
  paradoPct: number;
  audio: { vozDb: number | null; fundoDb: number | null; diferencaDb: number | null; eventos: Record<string, number> } | null;
  fala: { palavras: number; wpm: number; frasesPorMin: number; transcricao: string; inicio: string } | null;
  quadros: { t: number; caminho: string }[];
  avisos: string[];
}

export async function temFfmpeg(): Promise<boolean> {
  try { await run('ffmpeg', ['-version'], { timeout: 10_000 }); return true; } catch { return false; }
}

async function ff(args: string[], timeout = 15 * 60_000): Promise<string> {
  // ffmpeg escreve o relatório (showinfo, freezedetect) no stderr
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', ...args], { timeout, maxBuffer: 64 * 1024 * 1024 }).catch((e: { stderr?: string; message: string }) => {
    if (e.stderr) return { stdout: '', stderr: e.stderr };
    throw e;
  });
  return `${r.stdout}\n${r.stderr}`;
}

async function duracao(arquivo: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', arquivo], { timeout: 60_000 });
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error('não consegui ler a duração do vídeo');
  return d;
}

/** Instantes (s) em que a cena muda. */
export async function cortes(arquivo: string, limiar = 0.32): Promise<number[]> {
  const out = await ff(['-i', arquivo, '-an', '-vf', `scale=320:-2,select='gt(scene,${limiar})',showinfo`, '-f', 'null', '-']);
  return [...out.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter((x) => Number.isFinite(x));
}

/** Soma do tempo com a imagem parada (ilustração sem movimento). */
export async function tempoParado(arquivo: string, dur: number): Promise<number> {
  const out = await ff(['-i', arquivo, '-an', '-vf', 'scale=320:-2,freezedetect=n=0.004:d=1.2', '-f', 'null', '-']);
  const ini = [...out.matchAll(/freeze_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  const fim = [...out.matchAll(/freeze_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  // parada que vai até o fim do vídeo não tem "freeze_end"
  return ini.reduce((s, a, i) => s + Math.max(0, (fim[i] ?? dur) - a), 0);
}

/** Volume (dB RMS) em janelas de 0,5 s. */
export async function volumes(arquivo: string): Promise<{ t: number; db: number }[]> {
  const out = await ff(['-i', arquivo, '-vn', '-af', 'aresample=16000,asetnsamples=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level', '-f', 'null', '-']);
  const res: { t: number; db: number }[] = [];
  let t = 0;
  for (const linha of out.split('\n')) {
    const mt = /pts_time:([\d.]+)/.exec(linha);
    if (mt) t = Number(mt[1]);
    const mv = /RMS_level=(-?[\d.]+|-inf)/.exec(linha);
    if (mv && mv[1] !== '-inf') res.push({ t, db: Number(mv[1]) });
  }
  return res;
}

interface Palavra { text: string; start: number; end: number; type: string }

/** Transcrição com tempos e eventos sonoros (música, explosão, risada...) pelo ElevenLabs. */
export async function transcrever(audioMp3: string): Promise<{ texto: string; palavras: Palavra[] } | null> {
  const chave = chaveElevenLabs();
  if (!chave) return null;
  const fd = new FormData();
  fd.append('model_id', 'scribe_v1');
  fd.append('tag_audio_events', 'true');
  fd.append('timestamps_granularity', 'word');
  fd.append('file', new Blob([fs.readFileSync(audioMp3)], { type: 'audio/mpeg' }), 'audio.mp3');
  const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': chave }, body: fd, signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok) throw new Error(`transcrição recusada (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { text?: string; words?: Palavra[] };
  return { texto: j.text ?? '', palavras: j.words ?? [] };
}

const media = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Mede tudo. `pastaQuadros` recebe os quadros extraídos (jpg). */
export async function medirVideo(arquivo: string, pastaQuadros: string, opcoes: { transcrever?: boolean } = {}): Promise<Medidas> {
  const avisos: string[] = [];
  const dur = await duracao(arquivo);
  const cs = await cortes(arquivo);
  const parado = await tempoParado(arquivo, dur).catch(() => 0);
  const planos = [0, ...cs, dur].map((t, i, a) => (i ? t - a[i - 1] : 0)).slice(1).filter((x) => x > 0.05);

  // quadros: o meio de cada plano, espalhados pelo vídeo todo
  fs.mkdirSync(pastaQuadros, { recursive: true });
  const meios = [0, ...cs].map((ini, i) => (ini + ([...cs, dur][i] ?? dur)) / 2);
  const passo = Math.max(1, Math.ceil(meios.length / MAX_QUADROS));
  const escolhidos = meios.filter((_, i) => i % passo === 0).slice(0, MAX_QUADROS);
  const quadros: Medidas['quadros'] = [];
  for (const [i, t] of escolhidos.entries()) {
    const caminho = path.join(pastaQuadros, `quadro-${String(i + 1).padStart(2, '0')}-${Math.round(t)}s.jpg`);
    await ff(['-y', '-ss', t.toFixed(2), '-i', arquivo, '-frames:v', '1', '-vf', 'scale=768:-2', '-q:v', '4', caminho], 60_000).catch(() => '');
    if (fs.existsSync(caminho)) quadros.push({ t: r1(t), caminho });
  }

  // som e fala
  let audio: Medidas['audio'] = null;
  let fala: Medidas['fala'] = null;
  const vols = await volumes(arquivo).catch(() => []);
  let trans: Awaited<ReturnType<typeof transcrever>> = null;
  if (opcoes.transcrever !== false) {
    const tmp = path.join(os.tmpdir(), `ref-${Date.now()}.mp3`);
    try {
      await ff(['-y', '-i', arquivo, '-vn', '-ac', '1', '-ar', '22050', '-b:a', '48k', '-t', '1800', tmp]);
      trans = await transcrever(tmp);
      if (!trans) avisos.push('sem chave da ElevenLabs: não deu para transcrever a fala nem achar os efeitos sonoros');
    } catch (e) {
      avisos.push(`transcrição falhou: ${(e as Error).message.slice(0, 160)}`);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  if (trans) {
    const ws = trans.palavras.filter((w) => w.type === 'word');
    const tempoFala = ws.reduce((s, w) => s + Math.max(0, w.end - w.start), 0) || dur;
    const eventos: Record<string, number> = {};
    for (const e of trans.palavras.filter((w) => w.type === 'audio_event')) {
      const k = e.text.replace(/[()[\]]/g, '').trim().toLowerCase();
      if (k) eventos[k] = (eventos[k] ?? 0) + 1;
    }
    // janela com fala x sem fala: diferença de volume ≈ quão baixo fica o fundo (música)
    const fala1 = (t: number) => ws.some((w) => t >= w.start - 0.1 && t <= w.end + 0.1);
    const comVoz = media(vols.filter((v) => fala1(v.t)).map((v) => v.db));
    const semVoz = media(vols.filter((v) => !fala1(v.t) && v.db > -70).map((v) => v.db));
    audio = { vozDb: comVoz === null ? null : r1(comVoz), fundoDb: semVoz === null ? null : r1(semVoz), diferencaDb: comVoz !== null && semVoz !== null ? r1(comVoz - semVoz) : null, eventos };
    const frases = (trans.texto.match(/[.!?…]+/g) ?? []).length;
    fala = {
      palavras: ws.length, wpm: Math.round(ws.length / (Math.min(tempoFala * 1.15, dur) / 60)), frasesPorMin: r1(frases / (dur / 60)),
      transcricao: trans.texto.slice(0, 12_000), inicio: trans.texto.slice(0, 900),
    };
  } else if (vols.length) {
    audio = { vozDb: null, fundoDb: null, diferencaDb: null, eventos: {} };
  }

  return {
    arquivo: path.basename(arquivo), duracaoSeg: r1(dur), cortes: cs.length, cortesPorMin: r1(cs.length / (dur / 60)),
    planoMedioSeg: r1(media(planos) ?? dur), paradoPct: Math.round((parado / dur) * 100), audio, fala, quadros, avisos,
  };
}
