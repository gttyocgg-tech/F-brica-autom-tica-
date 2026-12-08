import { useState } from 'react';
import { cx } from '../app/ui.tsx';
import { addChannel, getChannels, LANGUAGES, type ChannelFormat, type ChannelOrigin } from './channelStore.ts';
import { getAdminToken } from './keysApi.ts';
import { useOfficeStore } from '../state/store.ts';
import { criarCanal, PainelError } from './productionApi.ts';

const field = 'w-full rounded-md border border-ink-700 bg-ink-850 px-2.5 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus:border-brand focus:outline-none';
const lab = 'mb-1 block font-mono text-[10px] tracking-wide text-ink-400 uppercase';

export function NewChannelDialog({ onClose }: { onClose: () => void }) {
  const [origin, setOrigin] = useState<ChannelOrigin | null>(null);
  const [name, setName] = useState('');
  const [niche, setNiche] = useState('');
  const [language, setLanguage] = useState<string>(LANGUAGES[0]);
  const [format, setFormat] = useState<ChannelFormat>('longo');
  const [ref, setRef] = useState('');
  const [thumbs, setThumbs] = useState('');
  const [idea, setIdea] = useState('');
  const [voz, setVoz] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState('');
  const live = useOfficeStore((st) => st.connection.mode === 'live');

  const save = async () => {
    if (!origin || saving) return;
    if (!name.trim()) return setError('Escreva o nome do canal.');
    if (getChannels().some((c) => c.name.toLowerCase() === name.trim().toLowerCase())) return setError('Já existe um canal com esse nome.');
    // ao vivo, o canal precisa nascer no servidor: é ele que roda os agentes
    let aviso = '';
    if (live && !getAdminToken()) {
      return setError('Antes, entre como administrador em Configurações → Ferramentas (cole a AGENT_OFFICE_TOKEN). Sem isso os agentes não conseguem trabalhar neste canal.');
    }
    if (getAdminToken()) {
      setSaving(true);
      try {
        const r = await criarCanal(name.trim(), voz.trim(), niche.trim());
        aviso = r.pauteiro === 'iniciado'
          ? 'O Pauteiro já começou a buscar as 10 primeiras ideias. Veja no escritório e, em alguns segundos, no chat (balão à direita).'
          : r.pauteiro === 'sem_ia'
            ? 'Canal criado. Para os agentes trabalharem, falta colocar a chave de IA no Railway (ANTHROPIC_API_KEY ou GEMINI_API_KEY).'
            : 'Canal já existia no servidor; usei o que estava lá.';
      } catch (e) {
        setSaving(false);
        return setError(e instanceof PainelError ? e.message : 'Não consegui criar o canal no servidor.');
      }
      setSaving(false);
    }
    const ch = addChannel({
      name,
      origin,
      niche: niche.trim(),
      language,
      format,
      referenceChannels: ref.trim(),
      referenceThumbs: thumbs.trim(),
      editingIdea: idea.trim(),
    });
    if (!ch) return setError('Já existe um canal com esse nome.');
    if (aviso) return setDone(aviso);
    onClose();
  };

  return (
    <div className="absolute inset-0 z-[70] flex items-end justify-center bg-ink-950/80 sm:items-center" role="dialog" aria-modal="true" aria-label="Novo canal">
      <div className="max-h-[92%] w-full max-w-md overflow-y-auto rounded-t-xl border border-ink-700 bg-ink-900 p-4 shadow-2xl sm:rounded-xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-mono text-xs tracking-wide text-brand">&gt; novo canal</h2>
          <button type="button" onClick={onClose} className="rounded px-2 py-1 text-sm text-ink-300 hover:text-ink-100" aria-label="Fechar">
            ✕
          </button>
        </div>

        {done ? (
          <div className="grid gap-3">
            <p role="status" className="text-sm text-ink-100">{done}</p>
            <button type="button" onClick={onClose} className="rounded-md border border-brand/60 bg-brand/10 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/20">
              Entendi
            </button>
          </div>
        ) : !origin ? (
          <div className="grid gap-2">
            <Choice title="Criar um canal do zero" text="Você define o nicho, o idioma e o estilo. Os agentes montam a produção." onClick={() => setOrigin('novo')} />
            <Choice title="Importar um canal que já existe" text="Informe o link do canal. A conexão com o YouTube vem numa etapa futura." onClick={() => setOrigin('importado')} />
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <p className="text-xs text-ink-300">{origin === 'novo' ? 'Criar um canal do zero' : 'Importar um canal que já existe'}</p>
            <label>
              <span className={lab}>Nome do canal *</span>
              <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Canal de Carros" maxLength={60} autoFocus />
            </label>
            <label>
              <span className={lab}>Nicho</span>
              <input className={field} value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="Ex.: carros raros, guerra, finanças" />
            </label>
            <label>
              <span className={lab}>ID da voz no ElevenLabs</span>
              <input className={field} value={voz} onChange={(e) => setVoz(e.target.value)} placeholder="Pode deixar vazio e colocar depois" />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className={lab}>Idioma</span>
                <select className={field} value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className={lab}>Formato</span>
                <select className={field} value={format} onChange={(e) => setFormat(e.target.value as ChannelFormat)}>
                  <option value="longo">Vídeo longo</option>
                  <option value="shorts">Shorts</option>
                  <option value="ambos">Os dois</option>
                </select>
              </label>
            </div>
            <label>
              <span className={lab}>{origin === 'importado' ? 'Link do canal' : 'Canais de referência (um por linha)'}</span>
              <textarea className={cx(field, 'min-h-16')} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="https://youtube.com/@..." />
            </label>
            <label>
              <span className={lab}>Thumbnails de referência (links, um por linha)</span>
              <textarea className={cx(field, 'min-h-14')} value={thumbs} onChange={(e) => setThumbs(e.target.value)} placeholder="Link da pasta do Drive ou da imagem" />
            </label>
            <label>
              <span className={lab}>Ideia de edição</span>
              <textarea className={cx(field, 'min-h-16')} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Ritmo, estilo de corte, cores, tipo de narração..." />
            </label>
            <p className="text-[11px] leading-snug text-ink-400">
              A capa, o banner e a descrição do canal você mesmo cria: o Designer só deixa as imagens salvas na pasta para você baixar.
            </p>
            {error && (
              <p role="alert" className="text-xs text-state-error">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <button type="button" onClick={() => setOrigin(null)} className="rounded-md border border-ink-700 px-3 py-2 text-sm text-ink-300 hover:text-ink-100">
                Voltar
              </button>
              <button type="submit" disabled={saving} className="flex-1 rounded-md border border-brand/60 bg-brand/10 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/20 disabled:opacity-50">
                {saving ? 'Criando...' : 'Criar canal'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Choice({ title, text, onClick }: { title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-3 text-left hover:border-brand/60">
      <span className="block text-sm font-semibold text-ink-100">{title}</span>
      <span className="mt-0.5 block text-xs text-ink-300">{text}</span>
    </button>
  );
}
