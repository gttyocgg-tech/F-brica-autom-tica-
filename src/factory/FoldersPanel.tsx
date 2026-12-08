import { useEffect, useMemo, useState } from 'react';
import { cx } from '../app/ui.tsx';
import { DEMO_FOLDER_VIDEOS, formatSize, matchesKind, tidySummary, visibleFolders, type FileKind, type FolderVideo } from './folders.ts';
import { downloadUrl, fetchCanaisPastas, fetchServerFolders, tidyChannel, type CanalPastas } from './foldersApi.ts';
import { getAdminToken } from './keysApi.ts';
import { ChannelFolder } from './ChannelFolder.tsx';
import { ROLES } from './roles.ts';

const FILTERS: { id: FileKind | 'todos'; label: string }[] = [
  { id: 'todos', label: 'Tudo' },
  { id: 'imagem', label: 'Imagens' },
  { id: 'video', label: 'Vídeos' },
  { id: 'texto', label: 'Roteiros' },
  { id: 'audio', label: 'Áudio' },
];

const statusText = { pendente: 'aguardando', trabalhando: 'trabalhando', revisao: 'em revisão', aprovado: 'aprovado', devolvido: 'devolvido' } as const;

export function FoldersPanel({ mode, onClose }: { mode: 'live' | 'demo'; onClose: () => void }) {
  const [videos, setVideos] = useState<FolderVideo[] | null>(mode === 'demo' ? DEMO_FOLDER_VIDEOS : null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<FileKind | 'todos'>('todos');
  const [channel, setChannel] = useState<string | null>(null);
  const [tidyMsg, setTidyMsg] = useState('');
  const [tidying, setTidying] = useState(false);
  const [canais, setCanais] = useState<CanalPastas[]>([]);
  const demo = mode === 'demo';
  const admin = Boolean(getAdminToken());

  useEffect(() => {
    if (demo) return;
    let off = false;
    fetchCanaisPastas()
      .then((c) => !off && setCanais(c))
      .catch(() => undefined);
    fetchServerFolders()
      .then((v) => !off && setVideos(v))
      .catch(() => !off && setError('Não consegui ler as pastas do servidor.'));
    return () => {
      off = true;
    };
  }, [demo]);

  const channels = useMemo(() => [...new Map([...canais.map((c) => [c.id, c.name] as const), ...(videos ?? []).map((v) => [v.channelId, v.channelName] as const)]).entries()], [videos, canais]);
  const shown = (videos ?? []).filter((v) => !channel || v.channelId === channel);

  const tidy = async () => {
    if (demo) return setTidyMsg('Mordomo (exemplo): tudo certo, não tinha nada para ajeitar. No modo Ao vivo eu confiro as pastas de verdade.');
    setTidying(true);
    try {
      const ids = channel ? [channel] : channels.map(([id]) => id);
      const total = { repaired: [] as string[], purged: [] as string[] };
      for (const id of ids) {
        const r = await tidyChannel(id);
        total.repaired.push(...r.repaired);
        total.purged.push(...r.purged);
      }
      setTidyMsg(tidySummary(total));
      setVideos(await fetchServerFolders());
    } catch (e) {
      setTidyMsg(e instanceof Error ? e.message : 'O Mordomo não conseguiu ajeitar agora.');
    } finally {
      setTidying(false);
    }
  };

  return (
    <div className="absolute inset-0 z-[65] flex flex-col bg-ink-950/95" role="dialog" aria-modal="true" aria-label="Pastas dos agentes">
      <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-2.5">
        <h2 className="font-mono text-xs tracking-wide text-brand">&gt; pastas</h2>
        <button type="button" onClick={() => void tidy()} disabled={tidying} className="ml-auto rounded-md border border-brand/60 bg-brand/10 px-2.5 py-1 text-xs text-brand hover:bg-brand/20 disabled:opacity-50">
          {tidying ? 'Ajeitando…' : 'Ajeitar'}
        </button>
        <button type="button" onClick={onClose} aria-label="Fechar pastas" className="rounded rounded px-2 py-1 text-sm text-ink-300 hover:text-ink-100">
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {demo && (
          <p className="mb-2 rounded border border-dashed border-state-waiting/60 px-2 py-1 font-mono text-[10px] text-state-waiting">
            SIMULADO · exemplo de como as pastas aparecem. O download só funciona no modo Ao vivo, com arquivos de verdade.
          </p>
        )}
        {tidyMsg && (
          <p role="status" className="mb-2 rounded border border-brand/40 bg-brand/10 px-2 py-1.5 text-[11px] text-ink-100">
            {tidyMsg}
          </p>
        )}
        <p className="mb-3 text-[11px] leading-snug text-ink-400">
          Cada canal tem uma pasta fixa (perfil, banner, voz, títulos e capas, DNA). Cada vídeo tem a sua pasta, com uma subpasta por agente.
        </p>

        <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Tipo de arquivo">
          {FILTERS.map((f) => (
            <Chip key={f.id} on={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
            </Chip>
          ))}
        </div>
        {channels.length > 1 && (
          <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Canal">
            <Chip on={channel === null} onClick={() => setChannel(null)}>
              Todos os canais
            </Chip>
            {channels.map(([id, name]) => (
              <Chip key={id} on={channel === id} onClick={() => setChannel(id)}>
                {name}
              </Chip>
            ))}
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-state-error">
            {error}
          </p>
        )}
        {videos === null && !error && <p className="font-mono text-xs text-ink-400">carregando...</p>}
        {videos?.length === 0 && canais.length === 0 && <p className="text-sm text-ink-300">Ainda não há vídeos. Quando um trabalho começar, a pasta aparece aqui.</p>}

        {canais.filter((c) => !channel || c.id === channel).map((c) => (
          <ChannelFolder key={c.id} canal={c} admin={admin} />
        ))}

        {shown.map((v) => (
          <section key={`${v.channelId}/${v.videoId}`} className="mb-4 rounded-md border border-ink-800 bg-ink-850/60" aria-label={v.title}>
            <header className="border-b border-ink-800 px-3 py-2">
              <p className="text-sm font-semibold text-ink-100">{v.title}</p>
              <p className="font-mono text-[10px] text-ink-400">
                {v.channelName} · pasta criada pelo Mordomo · {v.videoId}
              </p>
            </header>
            <ul className="divide-y divide-ink-800">
              {visibleFolders(v.folders).map((f) => {
                const files = f.files.filter((x) => matchesKind(x, filter));
                const color = ROLES.find((r) => r.id === f.role)?.color;
                return (
                  <li key={f.folder} className="px-3 py-2">
                    <p className="flex items-center gap-2 text-xs">
                      <span aria-hidden="true" className="size-2.5 rounded-sm" style={{ background: color }} />
                      <span className="font-medium text-ink-100">{f.label}</span>
                      <span className="ml-auto font-mono text-[10px] text-ink-400">{statusText[f.status]}</span>
                    </p>
                    {files.length === 0 ? (
                      <p className="mt-1 pl-4 font-mono text-[11px] text-ink-500">{f.files.length === 0 ? 'sem arquivos ainda' : 'nenhum arquivo deste tipo'}</p>
                    ) : (
                      <ul className="mt-1 space-y-1 pl-4">
                        {files.map((file) => (
                          <li key={file.path} className="flex items-center gap-2 font-mono text-[11px] text-ink-200">
                            <span className="min-w-0 flex-1 truncate">{file.name}</span>
                            <span className="shrink-0 text-ink-400">{formatSize(file.size)}</span>
                            {demo ? (
                              <button type="button" disabled title="Só no modo Ao vivo" className="shrink-0 rounded border border-ink-700 px-2 py-0.5 text-ink-400 opacity-50">
                                Baixar
                              </button>
                            ) : (
                              <a
                                href={downloadUrl(v.channelId, v.videoId, file.path)}
                                download={file.name}
                                className="shrink-0 rounded border border-brand/50 px-2 py-0.5 text-brand hover:bg-brand/10"
                              >
                                Baixar
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cx('rounded-full border px-2.5 py-1 text-[11px]', on ? 'border-brand/60 bg-brand/10 text-brand' : 'border-ink-700 text-ink-300 hover:text-ink-100')}
    >
      {children}
    </button>
  );
}
