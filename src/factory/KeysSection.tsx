import { useCallback, useEffect, useState } from 'react';
import { customId, getAdminToken, KeysError, listKeys, removeKey, saveKey, setAdminToken, type KeyStatus } from './keysApi.ts';

const input = 'w-full rounded-md border border-ink-700 bg-ink-850 px-2 py-1.5 text-xs text-ink-100 focus:border-brand focus:outline-none';
const btn = 'rounded-md border px-2.5 py-1.5 text-xs';

export function KeysSection() {
  const [admin, setAdmin] = useState(getAdminToken());
  const [pass, setPass] = useState('');
  const [keys, setKeys] = useState<KeyStatus[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e: unknown) => {
    if (e instanceof KeysError && e.kind === 'senha') {
      setAdminToken('');
      setAdmin('');
    }
    setError(e instanceof Error ? e.message : 'Algo deu errado.');
  }, []);

  const reload = useCallback(() => {
    listKeys()
      .then((k) => {
        setKeys(k);
        setError('');
      })
      .catch(fail);
  }, [fail]);

  useEffect(() => {
    if (admin) reload();
  }, [admin, reload]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setEditing(null);
      setValue('');
      setNewName('');
      reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (!admin) {
    return (
      <form
        className="mt-1 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pass.trim()) return;
          setAdminToken(pass.trim());
          setAdmin(pass.trim());
          setPass('');
        }}
      >
        <p className="text-[11px] leading-snug text-ink-400">Para ver ou trocar as chaves, entre como administrador (o token principal do servidor). Ele fica só nesta aba.</p>
        <input type="password" autoComplete="off" aria-label="Senha de administrador" placeholder="Senha de administrador" className={input} value={pass} onChange={(e) => setPass(e.target.value)} />
        {error && <p role="alert" className="text-[11px] text-state-error">{error}</p>}
        <button type="submit" className={`${btn} w-full border-brand/60 bg-brand/10 text-brand`}>Entrar</button>
      </form>
    );
  }

  const customEditing = editing === 'nova';
  return (
    <div className="space-y-1.5">
      {error && <p role="alert" className="text-[11px] text-state-error">{error}</p>}
      <ul className="grid gap-2">
        {(keys ?? []).map((k) => (
          <li key={k.id} className="text-xs text-ink-300">
            <div className="flex items-center justify-between gap-2">
              <span>{k.nome}</span>
              <span className={k.definida || k.externa ? 'font-mono text-[11px] text-state-available' : 'font-mono text-[11px] text-ink-400'}>
                {k.externa && !k.definida ? 'conectada na Railway' : k.definida ? `••••${k.final ?? ''}` : 'sem chave'}
              </span>
            </div>
            {editing === k.id ? (
              <KeyForm
                busy={busy}
                value={value}
                setValue={setValue}
                onSave={() => run(() => saveKey(k.id, value))}
                onCancel={() => setEditing(null)}
                onRemove={k.definida ? () => run(() => removeKey(k.id)) : undefined}
              />
            ) : (
              <button type="button" onClick={() => { setEditing(k.id); setValue(''); }} className={`${btn} mt-1 border-ink-700 text-ink-300 hover:text-ink-100`}>
                {k.definida ? 'Trocar chave' : k.externa ? 'Usar outra chave' : 'Adicionar chave'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {customEditing ? (
        <div className="space-y-1.5 pt-1">
          <input className={input} placeholder="Nome da API (ex.: Pexels)" aria-label="Nome da API" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <KeyForm
            busy={busy}
            value={value}
            setValue={setValue}
            onSave={() => {
              const id = customId(newName);
              if (!id) return setError('Dê um nome para a API.');
              void run(() => saveKey(id, value, newName));
            }}
            onCancel={() => setEditing(null)}
          />
        </div>
      ) : (
        <button type="button" onClick={() => { setEditing('nova'); setValue(''); }} className={`${btn} w-full border-ink-700 text-ink-300 hover:text-ink-100`}>
          + Adicionar outra API
        </button>
      )}
      <button type="button" onClick={() => { setAdminToken(''); setAdmin(''); setKeys(null); }} className="w-full text-[11px] text-ink-400 underline">
        Sair do modo administrador
      </button>
    </div>
  );
}

function KeyForm({ value, setValue, onSave, onCancel, onRemove, busy }: { value: string; setValue: (v: string) => void; onSave: () => void; onCancel: () => void; onRemove?: () => void; busy: boolean }) {
  return (
    <form
      className="mt-1 space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <input type="password" autoComplete="off" aria-label="Valor da chave" placeholder="Cole a chave aqui" className={input} value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="flex gap-1.5">
        <button type="submit" disabled={busy || value.trim().length < 8} className={`${btn} flex-1 border-brand/60 bg-brand/10 text-brand disabled:opacity-40`}>
          Salvar
        </button>
        <button type="button" onClick={onCancel} className={`${btn} border-ink-700 text-ink-300`}>
          Cancelar
        </button>
        {onRemove && (
          <button type="button" disabled={busy} onClick={onRemove} className={`${btn} border-state-error/50 text-state-error`}>
            Remover
          </button>
        )}
      </div>
    </form>
  );
}
