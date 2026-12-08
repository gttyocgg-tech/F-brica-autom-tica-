/**
 * Pastas da fábrica de vídeos (servidor).
 *
 *   <raiz>/canais/<canal>/channel.json
 *   <raiz>/canais/<canal>/_lixeira/                  (o Mordomo guarda aqui por 7 dias)
 *   <raiz>/canais/<canal>/<video>/manifest.json
 *   <raiz>/canais/<canal>/<video>/01-pauteiro/ ... 07-publicador/
 *
 * As permissões são aplicadas AQUI, não no cliente: cada agente só escreve na própria
 * pasta e só lê as pastas das etapas anteriores. O Mordomo cria pastas e limpa, mas não
 * escreve conteúdo.
 */
import fs from 'node:fs';
import path from 'node:path';

export const ROLES = ['pauteiro', 'roteirista', 'narrador', 'designer', 'editor', 'auditor', 'publicador', 'mordomo'] as const;
export type Role = (typeof ROLES)[number];

/** Pastas de agente, na ordem do fluxo. O Mordomo não tem pasta de conteúdo. */
export const AGENT_FOLDERS: Record<Exclude<Role, 'mordomo'>, string> = {
  pauteiro: '01-pauteiro',
  roteirista: '02-roteirista',
  narrador: '03-narrador',
  designer: '04-designer',
  editor: '05-editor',
  auditor: '06-auditor',
  publicador: '07-publicador',
};

type ContentRole = Exclude<Role, 'mordomo'>;

/** Quem pode ler a pasta de quem (além da própria). */
const READS: Record<ContentRole, ContentRole[]> = {
  pauteiro: [],
  roteirista: ['pauteiro'],
  narrador: ['roteirista'],
  designer: ['pauteiro', 'roteirista'],
  editor: ['roteirista', 'narrador', 'designer'],
  auditor: ['pauteiro', 'roteirista', 'narrador', 'designer', 'editor', 'publicador'],
  publicador: ['pauteiro', 'roteirista', 'narrador', 'designer', 'editor', 'auditor'],
};

export const TRASH_DAYS = 7;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const DAY_MS = 86_400_000;

export class FactoryError extends Error {
  constructor(
    public readonly code: 'bad_request' | 'forbidden' | 'not_found' | 'conflict' | 'too_large',
    message: string,
  ) {
    super(message);
  }
}

export interface ChannelMeta {
  id: string;
  name: string;
  origin: 'novo' | 'importado';
  niche: string;
  language: string;
  format: 'longo' | 'shorts' | 'ambos';
  referenceChannels: string;
  referenceThumbs: string;
  editingIdea: string;
  createdAt: number;
  /** Id do mesmo canal no banco do painel (para ligar pastas e agentes). */
  painelId?: string;
  /** Duração-alvo dos vídeos, em minutos. */
  minutos?: number;
}

/** Pasta fixa do canal (identidade, voz, referências). Fica em canais/<canal>/_canal/. */
export const AREA_PASTAS = ['perfil', 'banner', 'titulos-e-capas', 'referencias', 'voz'] as const;
export type AreaPasta = (typeof AREA_PASTAS)[number];
export type Aprovacao = 'pendente' | 'aprovado' | 'recusado';
export interface AreaEstado {
  perfil: Aprovacao;
  banner: Aprovacao;
  voz: Aprovacao;
  /** Amostras de voz geradas (a aprovada vira a voz do canal). */
  amostras: { arquivo: string; voiceId: string; nome: string }[];
  vozAprovada?: { voiceId: string; nome: string };
}
export interface AreaArquivo { name: string; size: number; at: number; pasta: AreaPasta }

export type StageStatus = 'pendente' | 'trabalhando' | 'revisao' | 'aprovado' | 'devolvido';

export interface VideoManifest {
  id: string;
  channel: string;
  title: string;
  createdAt: number;
  stages: Record<ContentRole, { status: StageStatus; note?: string; updatedAt: number }>;
  files: { path: string; size: number; role: ContentRole; at: number }[];
}

export function slugify(input: string, max = 40): string {
  const s = input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return s || 'item';
}

/** Valida um caminho relativo vindo de fora. Só segmentos simples, sem "..", sem "/" inicial. */
export function safeRelative(rel: string): string[] {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 200 || rel.includes('\0') || rel.includes('\\')) {
    throw new FactoryError('bad_request', 'caminho inválido');
  }
  const parts = rel.split('/');
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..' || p.startsWith('.') || p.length > 100) throw new FactoryError('bad_request', 'caminho inválido');
  }
  return parts;
}

function isRole(v: string): v is Role {
  return (ROLES as readonly string[]).includes(v);
}

export class FactoryStore {
  readonly root: string;
  private readonly channelsDir: string;

  constructor(root: string, private readonly now: () => number = Date.now) {
    this.root = path.resolve(root);
    this.channelsDir = path.join(this.root, 'canais');
    fs.mkdirSync(this.channelsDir, { recursive: true });
  }

  /* -------------------------------- canais -------------------------------- */

  createChannel(input: Omit<ChannelMeta, 'id' | 'createdAt'>): ChannelMeta {
    const name = String(input.name ?? '').trim().slice(0, 60);
    if (!name) throw new FactoryError('bad_request', 'nome do canal obrigatório');
    const id = this.uniqueName(this.channelsDir, slugify(name));
    const meta: ChannelMeta = {
      id,
      name,
      origin: input.origin === 'importado' ? 'importado' : 'novo',
      niche: clip(input.niche),
      language: clip(input.language, 30),
      format: input.format === 'shorts' || input.format === 'ambos' ? input.format : 'longo',
      referenceChannels: clip(input.referenceChannels, 2000),
      referenceThumbs: clip(input.referenceThumbs, 2000),
      editingIdea: clip(input.editingIdea, 2000),
      createdAt: this.now(),
      ...(input.painelId ? { painelId: clip(input.painelId, 64) } : {}),
      ...(Number.isInteger(input.minutos) && input.minutos! > 0 && input.minutos! <= 180 ? { minutos: input.minutos } : {}),
    };
    const dir = path.join(this.channelsDir, id);
    fs.mkdirSync(path.join(dir, '_lixeira'), { recursive: true });
    for (const p of AREA_PASTAS) fs.mkdirSync(path.join(dir, '_canal', p), { recursive: true });
    this.writeJson(path.join(dir, 'channel.json'), meta);
    return meta;
  }

  /* ---------------------- pasta fixa do canal (_canal) ---------------------- */

  private areaDir(channel: string): string {
    const dir = path.join(this.channelDir(channel), '_canal');
    for (const p of AREA_PASTAS) fs.mkdirSync(path.join(dir, p), { recursive: true });
    return dir;
  }

  /** Guarda um arquivo na pasta fixa do canal (perfil, banner, titulos-e-capas, referencias, voz). */
  writeAreaFile(channel: string, pasta: string, name: string, data: Buffer): AreaArquivo {
    if (!(AREA_PASTAS as readonly string[]).includes(pasta)) throw new FactoryError('bad_request', 'pasta inválida');
    if (data.length > MAX_FILE_BYTES) throw new FactoryError('too_large', 'arquivo grande demais');
    const parts = safeRelative(name);
    if (parts.length !== 1) throw new FactoryError('bad_request', 'nome inválido');
    const base = path.join(this.areaDir(channel), pasta);
    const target = this.inside(base, parts);
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new FactoryError('forbidden', 'caminho não permitido');
    fs.writeFileSync(target, data);
    return { name: parts[0], size: data.length, at: this.now(), pasta: pasta as AreaPasta };
  }

  listArea(channel: string): AreaArquivo[] {
    const dir = this.areaDir(channel);
    const out: AreaArquivo[] = [];
    for (const pasta of AREA_PASTAS) {
      for (const e of fs.readdirSync(path.join(dir, pasta), { withFileTypes: true })) {
        if (!e.isFile() || e.name.startsWith('.')) continue;
        const st = fs.statSync(path.join(dir, pasta, e.name));
        out.push({ name: e.name, size: st.size, at: st.mtimeMs, pasta });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  readAreaFile(channel: string, pasta: string, name: string): Buffer {
    if (!(AREA_PASTAS as readonly string[]).includes(pasta)) throw new FactoryError('bad_request', 'pasta inválida');
    const parts = safeRelative(name);
    if (parts.length !== 1) throw new FactoryError('bad_request', 'nome inválido');
    const base = path.join(this.areaDir(channel), pasta);
    const target = this.inside(base, parts);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new FactoryError('not_found', 'arquivo não encontrado');
    this.assertInside(base, fs.realpathSync(target));
    return fs.readFileSync(target);
  }

  getAreaState(channel: string): AreaEstado {
    const s = this.readJson<Partial<AreaEstado>>(path.join(this.areaDir(channel), 'estado.json')) ?? {};
    const ap = (v: unknown): Aprovacao => (v === 'aprovado' || v === 'recusado' ? v : 'pendente');
    return {
      perfil: ap(s.perfil), banner: ap(s.banner), voz: ap(s.voz),
      amostras: Array.isArray(s.amostras) ? s.amostras : [],
      ...(s.vozAprovada ? { vozAprovada: s.vozAprovada } : {}),
    };
  }

  setAreaState(channel: string, patch: Partial<AreaEstado>): AreaEstado {
    const next = { ...this.getAreaState(channel), ...patch };
    this.writeJson(path.join(this.areaDir(channel), 'estado.json'), next);
    return next;
  }

  listChannels(): (ChannelMeta & { videos: number })[] {
    const out: (ChannelMeta & { videos: number })[] = [];
    for (const e of fs.readdirSync(this.channelsDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const meta = this.readJson<ChannelMeta>(path.join(this.channelsDir, e.name, 'channel.json'));
      if (meta) out.push({ ...meta, videos: this.listVideos(e.name).length });
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  getChannel(channel: string): ChannelMeta {
    const meta = this.readJson<ChannelMeta>(path.join(this.channelDir(channel), 'channel.json'));
    if (!meta) throw new FactoryError('not_found', 'canal não encontrado');
    return meta;
  }

  /* -------------------------------- vídeos -------------------------------- */

  /** Faz o trabalho do Mordomo: cria a pasta do vídeo e uma pasta por agente, antes de começar. */
  createVideo(channel: string, title: string): VideoManifest {
    this.getChannel(channel);
    const clean = String(title ?? '').trim().slice(0, 120);
    if (!clean) throw new FactoryError('bad_request', 'título obrigatório');
    const date = new Date(this.now()).toISOString().slice(0, 10);
    const base = `${date}_${slugify(clean, 50)}`;
    const id = this.uniqueName(this.channelDir(channel), base);
    const dir = path.join(this.channelDir(channel), id);
    for (const folder of Object.values(AGENT_FOLDERS)) fs.mkdirSync(path.join(dir, folder), { recursive: true });
    const t = this.now();
    const stages = Object.fromEntries(
      (Object.keys(AGENT_FOLDERS) as ContentRole[]).map((r) => [r, { status: 'pendente' as StageStatus, updatedAt: t }]),
    ) as VideoManifest['stages'];
    const manifest: VideoManifest = { id, channel, title: clean, createdAt: t, stages, files: [] };
    this.writeJson(path.join(dir, 'manifest.json'), manifest);
    return manifest;
  }

  listVideos(channel: string): VideoManifest[] {
    const dir = this.channelDir(channel);
    const out: VideoManifest[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('_')) continue;
      const m = this.readJson<VideoManifest>(path.join(dir, e.name, 'manifest.json'));
      if (m) out.push(m);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  getVideo(channel: string, video: string): VideoManifest {
    const m = this.readJson<VideoManifest>(path.join(this.videoDir(channel, video), 'manifest.json'));
    if (!m) throw new FactoryError('not_found', 'vídeo não encontrado');
    return m;
  }

  setStage(role: string, channel: string, video: string, status: StageStatus, note?: string): VideoManifest {
    const r = this.contentRole(role);
    const m = this.getVideo(channel, video);
    m.stages[r] = { status, ...(note ? { note: note.slice(0, 500) } : {}), updatedAt: this.now() };
    this.writeJson(path.join(this.videoDir(channel, video), 'manifest.json'), m);
    return m;
  }

  /* -------------------------------- arquivos ------------------------------- */

  /** O agente só escreve na própria pasta. O Mordomo não escreve conteúdo. */
  writeFile(role: string, channel: string, video: string, rel: string, data: Buffer): VideoManifest {
    const r = this.contentRole(role);
    if (data.length > MAX_FILE_BYTES) throw new FactoryError('too_large', 'arquivo grande demais');
    const parts = safeRelative(rel);
    const base = path.join(this.videoDir(channel, video), AGENT_FOLDERS[r]);
    const target = this.inside(base, parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    this.assertInside(base, fs.realpathSync(path.dirname(target)));
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new FactoryError('forbidden', 'caminho não permitido');
    fs.writeFileSync(target, data);
    const m = this.getVideo(channel, video);
    const key = `${AGENT_FOLDERS[r]}/${parts.join('/')}`;
    m.files = m.files.filter((f) => f.path !== key);
    m.files.push({ path: key, size: data.length, role: r, at: this.now() });
    this.writeJson(path.join(this.videoDir(channel, video), 'manifest.json'), m);
    return m;
  }

  /** Leitura feita por um agente: própria pasta + etapas anteriores permitidas. */
  readFileAs(role: string, channel: string, video: string, rel: string): Buffer {
    const r = this.contentRole(role);
    const parts = safeRelative(rel);
    const owner = (Object.keys(AGENT_FOLDERS) as ContentRole[]).find((k) => AGENT_FOLDERS[k] === parts[0]);
    if (!owner || parts.length < 2) throw new FactoryError('bad_request', 'caminho inválido');
    if (owner !== r && !READS[r].includes(owner)) throw new FactoryError('forbidden', `${r} não pode ler a pasta de ${owner}`);
    return this.readUnder(channel, video, parts);
  }

  /** Leitura pelo painel (dono do painel, com token): qualquer arquivo do vídeo. */
  readFileForPanel(channel: string, video: string, rel: string): Buffer {
    return this.readUnder(channel, video, safeRelative(rel));
  }

  private readUnder(channel: string, video: string, parts: string[]): Buffer {
    const base = this.videoDir(channel, video);
    const target = this.inside(base, parts);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new FactoryError('not_found', 'arquivo não encontrado');
    this.assertInside(base, fs.realpathSync(target));
    return fs.readFileSync(target);
  }

  /* -------------------------------- mordomo -------------------------------- */

  /** Manda um vídeo inteiro para a lixeira do canal (some da lista, volta por 7 dias). */
  trashVideo(channel: string, video: string): string {
    const src = this.videoDir(channel, video);
    if (!fs.existsSync(src)) throw new FactoryError('not_found', 'vídeo não encontrado');
    const dest = path.join(this.channelDir(channel), '_lixeira', `${this.now()}__${video}`);
    fs.renameSync(src, dest);
    return path.basename(dest);
  }

  restoreVideo(channel: string, trashName: string): string {
    const parts = safeRelative(trashName);
    if (parts.length !== 1) throw new FactoryError('bad_request', 'nome inválido');
    const m = /^\d+__(.+)$/.exec(trashName);
    if (!m) throw new FactoryError('bad_request', 'nome inválido');
    const src = path.join(this.channelDir(channel), '_lixeira', trashName);
    if (!fs.existsSync(src)) throw new FactoryError('not_found', 'não está na lixeira');
    const id = this.uniqueName(this.channelDir(channel), m[1]);
    fs.renameSync(src, path.join(this.channelDir(channel), id));
    return id;
  }

  /**
   * "Ajeitar": apaga da lixeira o que passou de 7 dias e recria pastas de agente que faltam.
   * Nunca apaga fora da lixeira.
   */
  tidy(channel: string): { purged: string[]; repaired: string[] } {
    const dir = this.channelDir(channel);
    const trash = path.join(dir, '_lixeira');
    fs.mkdirSync(trash, { recursive: true });
    const purged: string[] = [];
    for (const name of fs.readdirSync(trash)) {
      const m = /^(\d+)__/.exec(name);
      if (m && this.now() - Number(m[1]) >= TRASH_DAYS * DAY_MS) {
        fs.rmSync(path.join(trash, name), { recursive: true, force: true });
        purged.push(name);
      }
    }
    const repaired: string[] = [];
    for (const v of this.listVideos(channel)) {
      for (const folder of Object.values(AGENT_FOLDERS)) {
        const p = path.join(dir, v.id, folder);
        if (!fs.existsSync(p)) {
          fs.mkdirSync(p, { recursive: true });
          repaired.push(`${v.id}/${folder}`);
        }
      }
    }
    return { purged, repaired };
  }

  /* -------------------------------- internos ------------------------------- */

  private contentRole(role: string): ContentRole {
    if (!isRole(role)) throw new FactoryError('bad_request', 'agente desconhecido');
    if (role === 'mordomo') throw new FactoryError('forbidden', 'o Mordomo não escreve conteúdo');
    return role;
  }

  private channelDir(channel: string): string {
    const parts = safeRelative(channel);
    if (parts.length !== 1 || channel.startsWith('_')) throw new FactoryError('bad_request', 'canal inválido');
    const dir = path.join(this.channelsDir, channel);
    if (!fs.existsSync(dir)) throw new FactoryError('not_found', 'canal não encontrado');
    return dir;
  }

  private videoDir(channel: string, video: string): string {
    const parts = safeRelative(video);
    if (parts.length !== 1 || video.startsWith('_')) throw new FactoryError('bad_request', 'vídeo inválido');
    const dir = path.join(this.channelDir(channel), video);
    if (!fs.existsSync(dir)) throw new FactoryError('not_found', 'vídeo não encontrado');
    return dir;
  }

  private inside(base: string, parts: string[]): string {
    const target = path.resolve(base, ...parts);
    const b = path.resolve(base);
    if (target !== b && !target.startsWith(b + path.sep)) throw new FactoryError('forbidden', 'caminho fora da pasta');
    return target;
  }

  /** Depois de resolver links simbólicos, o destino ainda tem de estar dentro da pasta base. */
  private assertInside(base: string, realTarget: string): void {
    const b = fs.realpathSync(base);
    if (realTarget !== b && !realTarget.startsWith(b + path.sep)) throw new FactoryError('forbidden', 'caminho fora da pasta');
  }

  private uniqueName(dir: string, base: string): string {
    let name = base;
    for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${base}-${n}`;
    return name;
  }

  private readJson<T>(file: string): T | null {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  private writeJson(file: string, value: unknown): void {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, file);
  }
}

function clip(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
