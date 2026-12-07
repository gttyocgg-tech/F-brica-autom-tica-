/**
 * Pastas dos agentes: modelo, dados de demonstração e leitura do servidor (modo ao vivo).
 * Só aparece uma pasta de agente depois que o trabalho dele começou (ou que ele já tem arquivos).
 */
import { ROLES, type RoleId } from './roles.ts';

export type FileKind = 'imagem' | 'video' | 'audio' | 'texto' | 'outro';
export type StageStatus = 'pendente' | 'trabalhando' | 'revisao' | 'aprovado' | 'devolvido';

export interface FolderFile {
  name: string;
  size: number;
  kind: FileKind;
  /** Caminho relativo ao vídeo, ex.: 02-roteirista/roteiro.md */
  path: string;
}

export interface AgentFolder {
  role: RoleId;
  /** Nome da pasta: "02-roteirista" */
  folder: string;
  label: string;
  status: StageStatus;
  files: FolderFile[];
}

export interface FolderVideo {
  channelId: string;
  channelName: string;
  videoId: string;
  title: string;
  folders: AgentFolder[];
}

/** Ordem e nome das pastas (igual ao servidor). */
export const FOLDER_ORDER: { role: Exclude<RoleId, 'mordomo'>; folder: string }[] = [
  { role: 'pauteiro', folder: '01-pauteiro' },
  { role: 'roteirista', folder: '02-roteirista' },
  { role: 'narrador', folder: '03-narrador' },
  { role: 'designer', folder: '04-designer' },
  { role: 'editor', folder: '05-editor' },
  { role: 'auditor', folder: '06-auditor' },
  { role: 'publicador', folder: '07-publicador' },
];

const roleName = (r: RoleId) => ROLES.find((x) => x.id === r)?.name ?? r;

export function kindOf(name: string): FileKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) return 'imagem';
  if (['mp4', 'mov', 'webm', 'mkv'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'm4a', 'ogg'].includes(ext)) return 'audio';
  if (['md', 'txt', 'json', 'srt', 'csv'].includes(ext)) return 'texto';
  return 'outro';
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** Uma pasta só aparece quando o trabalho começou (ou já tem arquivo): é o Mordomo que as cria. */
export function visibleFolders(folders: AgentFolder[]): AgentFolder[] {
  return folders.filter((f) => f.status !== 'pendente' || f.files.length > 0);
}

export function matchesKind(f: FolderFile, filter: FileKind | 'todos'): boolean {
  return filter === 'todos' || f.kind === filter;
}

/* ------------------------------- demonstração ------------------------------ */

function mk(role: Exclude<RoleId, 'mordomo'>, status: StageStatus, files: [string, number][]): AgentFolder {
  const folder = FOLDER_ORDER.find((x) => x.role === role)!.folder;
  return { role, folder, label: `${folder.slice(0, 2)} · ${roleName(role)}`, status, files: files.map(([name, size]) => ({ name, size, kind: kindOf(name), path: `${folder}/${name}` })) };
}

export const DEMO_FOLDER_VIDEOS: FolderVideo[] = [
  {
    channelId: 'carros',
    channelName: 'Canal de Carros',
    videoId: '2026-12-07_por-que-o-motor-v8',
    title: 'Por que o motor V8 ainda não morreu',
    folders: [
      mk('pauteiro', 'aprovado', [['pauta.md', 2_100]]),
      mk('roteirista', 'aprovado', [['roteiro.md', 18_400]]),
      mk('narrador', 'aprovado', [['narracao.mp3', 7_800_000]]),
      mk('designer', 'aprovado', [['capa.jpg', 412_000], ['banner.jpg', 380_000]]),
      mk('editor', 'revisao', [['video.mp4', 182_000_000]]),
      mk('auditor', 'trabalhando', [['relatorio-auditor.md', 3_900]]),
      mk('publicador', 'pendente', []),
    ],
  },
  {
    channelId: 'carros',
    channelName: 'Canal de Carros',
    videoId: '2026-12-08_carros-eletricos',
    title: 'Carros elétricos: vale a pena?',
    folders: [mk('pauteiro', 'trabalhando', [['pauta.md', 900]]), mk('roteirista', 'pendente', [])],
  },
  {
    channelId: 'historia',
    channelName: 'Canal de História',
    videoId: '2026-12-06_a-batalha-que-mudou-a-guerra',
    title: 'A batalha que mudou a Segunda Guerra',
    folders: [mk('pauteiro', 'aprovado', [['pauta.md', 1_700]]), mk('roteirista', 'revisao', [['roteiro.md', 21_200]])],
  },
];

/* ---------------------------------- servidor -------------------------------- */

export interface ServerManifest {
  id: string;
  channel: string;
  title: string;
  stages: Record<string, { status: StageStatus }>;
  files: { path: string; size: number; role: string }[];
}

export function manifestToVideo(channelName: string, m: ServerManifest): FolderVideo {
  const folders = FOLDER_ORDER.map(({ role, folder }) => {
    const files = m.files
      .filter((f) => f.path.startsWith(`${folder}/`))
      .map((f) => {
        const name = f.path.slice(folder.length + 1);
        return { name, size: f.size, kind: kindOf(name), path: f.path };
      });
    return { role, folder, label: `${folder.slice(0, 2)} · ${roleName(role)}`, status: m.stages[role]?.status ?? 'pendente', files } satisfies AgentFolder;
  });
  return { channelId: m.channel, channelName, videoId: m.id, title: m.title, folders };
}

/** Texto do Mordomo depois de "Ajeitar". */
export function tidySummary(r: { repaired: string[]; purged: string[] }): string {
  const parts: string[] = [];
  if (r.repaired.length) parts.push(`recriei ${r.repaired.length} pasta${r.repaired.length > 1 ? 's' : ''} que estava${r.repaired.length > 1 ? 'm' : ''} faltando`);
  if (r.purged.length) parts.push(`esvaziei ${r.purged.length} ${r.purged.length > 1 ? 'itens' : 'item'} da lixeira com mais de 7 dias`);
  return parts.length ? `Mordomo: ${parts.join(' e ')}.` : 'Mordomo: tudo certo, não tinha nada para ajeitar.';
}
