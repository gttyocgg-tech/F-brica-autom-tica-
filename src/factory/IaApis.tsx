// Tela "APIs de IA": cadastre qualquer API (revendas com vários modelos, Claude, GPT, Gemini…) com
// nome, descrição (o que é e quais modelos tem), formato, endereço, chave e modelos. Os agentes usam
// todas, na ordem da lista, e trocam sozinhos quando uma falha. A chave nunca volta para a tela.
import { useEffect, useState } from 'react';
import { apagarIa, listarIas, PainelError, salvarIa, subirIa, testarIa, type IaApi, type IaDoAmbiente, type IaFormato, type IaSalvar } from './productionApi.ts';

const FORMATO: Record<IaFormato, string> = {
  openai: 'OpenAI / compatível (a maioria das revendas)',
  anthropic: 'Claude (formato Anthropic)',
  gemini: 'Gemini (formato Google)',
};
const vazio: IaSalvar = { nome: '', descricao: '', formato: 'openai', url: '', chave: '', modelos: '', ativa: true };
const campo = 'mt-0.5 w-full rounded border border-ink-700 bg-ink-950 px-2 py-1 text-xs text-ink-100 placeholder:text-ink-500 focus:border-brand focus:outline-none';
const msgErro = (e: unknown) => (e instanceof PainelError ? e.message : 'Não consegui falar com o servidor.');

export function IaApis({ onClose }: { onClose: () => void }) {
  const [apis, setApis] = useState<IaApi[]>([]);
  const [amb, setAmb] = useState<IaDoAmbiente[]>([]);
  const [erro, setErro] = useState('');
  const [form, setForm] = useState<IaSalvar | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [teste, setTeste] = useState<Record<string, string>>({});

  const carregar = async () => {
    setErro('');
    try {
      const r = await listarIas();
      setApis(r.apis);
      setAmb(r.doAmbiente);
    } catch (e) {
      setErro(msgErro(e));
    }
  };
  useEffect(() => { void carregar(); }, []);

  const salvar = async () => {
    if (!form) return;
    setSalvando(true);
    setErro('');
    try {
      await salvarIa(form);
      setForm(null);
      await carregar();
    } catch (e) {
      setErro(msgErro(e));
    }
    setSalvando(false);
  };
  const acao = async (fn: () => Promise<unknown>) => {
    setErro('');
    try { await fn(); await carregar(); } catch (e) { setErro(msgErro(e)); }
  };
  const testar = async (id: string) => {
    setTeste((t) => ({ ...t, [id]: 'testando…' }));
    try {
      const r = await testarIa(id);
      setTeste((t) => ({ ...t, [id]: r.resultados.map((x) => `${x.ok ? '✅' : '❌'} ${x.modelo || '(modelo padrão)'}: ${x.detalhe}`).join('\n') }));
    } catch (e) {
      setTeste((t) => ({ ...t, [id]: `❌ ${msgErro(e)}` }));
    }
  };
  const set = (k: keyof IaSalvar, v: string | boolean) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="mt-2 rounded-md border border-ink-700 bg-ink-900 p-3 text-xs" role="region" aria-label="APIs de IA">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-brand">&gt; APIs de IA</span>
        <button type="button" onClick={onClose} className="text-ink-400 hover:text-ink-100" aria-label="Fechar APIs de IA">✕</button>
      </div>
      <p className="mb-2 text-ink-400">
        Cadastre qualquer API de IA, de qualquer site. Os agentes usam todas, de cima para baixo: se uma falhar ou ficar sem saldo, passam para a próxima sozinhos.
      </p>
      {erro && <p role="alert" className="mb-2 text-state-error">{erro}</p>}

      <ul className="space-y-2">
        {apis.map((a, i) => (
          <li key={a.id} className={`rounded border p-2 ${a.ativa ? 'border-ink-700' : 'border-ink-800 opacity-60'}`}>
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-ink-100">{i + 1}. {a.nome}{!a.ativa && ' (desligada)'}</span>
              <span className="flex shrink-0 gap-2 text-ink-400">
                {i > 0 && <button type="button" className="underline hover:text-brand" onClick={() => void acao(() => subirIa(a.id))} aria-label={`Subir ${a.nome}`}>↑ subir</button>}
                <button type="button" className="underline hover:text-brand" onClick={() => void testar(a.id)}>testar</button>
                <button type="button" className="underline hover:text-brand"
                  onClick={() => setForm({ id: a.id, nome: a.nome, descricao: a.descricao, formato: a.formato, url: a.url, chave: '', modelos: a.modelos.join('\n'), ativa: a.ativa })}>editar</button>
                <button type="button" className="text-state-error underline"
                  onClick={() => { if (window.confirm(`Apagar a API "${a.nome}"?`)) void acao(() => apagarIa(a.id)); }}>apagar</button>
              </span>
            </div>
            {a.descricao && <p className="mt-1 whitespace-pre-wrap text-ink-300">{a.descricao}</p>}
            <p className="mt-1 text-ink-400">Modelos: {a.modelos.length ? a.modelos.join(', ') : 'o padrão da API'}</p>
            <p className="text-ink-500">{FORMATO[a.formato]} · {a.url} · chave …{a.chaveFim}</p>
            {!a.chaveOk && <p className="text-state-error">A senha do servidor mudou: edite e cole a chave de novo.</p>}
            {teste[a.id] && <pre className="mt-1 whitespace-pre-wrap font-mono text-[10px] text-ink-300">{teste[a.id]}</pre>}
          </li>
        ))}
      </ul>
      {apis.length === 0 && !form && <p className="text-amber-400">Nenhuma API cadastrada aqui ainda.</p>}

      {amb.length > 0 && (
        <p className="mt-2 text-ink-400">Também ligadas pelas variáveis da Railway (usadas depois destas): {amb.map((x) => x.nome).join(', ')}.</p>
      )}

      {form ? (
        <div className="mt-3 space-y-2 rounded border border-brand/40 p-2">
          <label className="block text-ink-300">Nome
            <input className={campo} value={form.nome} onChange={(e) => set('nome', e.target.value)} placeholder="ex.: Minha revenda de IA" maxLength={80} />
          </label>
          <label className="block text-ink-300">Descrição: o que é esta API e quais modelos tem
            <textarea className={campo} rows={3} value={form.descricao} onChange={(e) => set('descricao', e.target.value)}
              placeholder="ex.: Revenda com Claude, GPT e Gemini numa chave só. Tem claude-sonnet, gpt-4.1, gemini-2.5-pro…" maxLength={2000} />
          </label>
          <label className="block text-ink-300">Formato (está na documentação do site)
            <select className={campo} value={form.formato} onChange={(e) => set('formato', e.target.value)}>
              {(Object.keys(FORMATO) as IaFormato[]).map((f) => <option key={f} value={f}>{FORMATO[f]}</option>)}
            </select>
          </label>
          <label className="block text-ink-300">Endereço da API (base URL)
            <input className={campo} value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="ex.: https://api.site-da-ia.com/v1" inputMode="url" />
          </label>
          <label className="block text-ink-300">Chave da API {form.id && <span className="text-ink-500">(deixe vazio para manter a atual)</span>}
            <input className={campo} type="password" autoComplete="off" value={form.chave} onChange={(e) => set('chave', e.target.value)} placeholder="cole a chave aqui" />
          </label>
          <label className="block text-ink-300">Modelos que os agentes vão usar (um por linha, o primeiro é o preferido)
            <textarea className={campo} rows={3} value={form.modelos} onChange={(e) => set('modelos', e.target.value)} placeholder={'ex.:\nclaude-sonnet-4-5\ngpt-4.1\ngemini-2.5-pro'} />
          </label>
          <label className="flex items-center gap-2 text-ink-300">
            <input type="checkbox" checked={form.ativa} onChange={(e) => set('ativa', e.target.checked)} /> Ligada (os agentes podem usar)
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={salvando} onClick={() => void salvar()} className="rounded bg-brand px-3 py-1 font-medium text-ink-950 disabled:opacity-50">
              {salvando ? 'Salvando…' : 'Salvar'}
            </button>
            <button type="button" onClick={() => setForm(null)} className="rounded border border-ink-700 px-3 py-1 text-ink-300">Cancelar</button>
          </div>
          <p className="text-ink-500">A chave fica guardada cifrada no servidor e não aparece mais na tela, só os 4 últimos dígitos.</p>
        </div>
      ) : (
        <button type="button" onClick={() => setForm({ ...vazio })}
          className="mt-3 w-full rounded-md border border-dashed border-brand/60 px-3 py-1.5 text-brand hover:bg-brand/10">+ Adicionar API</button>
      )}
    </div>
  );
}
