import { useEffect, useRef, useState } from "react";
import { cx } from "../app/ui.tsx";
import { seedChat, sendMessage, useMessages, type ChatTarget } from "./chat.ts";
import { ROLES } from "./roles.ts";
import { LiveChat } from "./LiveChat.tsx";

export function ChatPanel({
  mode,
  onClose,
}: {
  mode: "live" | "demo";
  onClose: () => void;
}) {
  const messages = useMessages();
  const [target, setTarget] = useState<ChatTarget>("todos");
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode === "demo") seedChat();
  }, [mode]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length]);

  const roleName = (id: string) => ROLES.find((r) => r.id === id)?.name ?? id;
  const roleColor = (id: string) =>
    ROLES.find((r) => r.id === id)?.color ?? "#8FA3B8";

  return (
    <div
      className="absolute inset-0 z-[65] flex flex-col bg-ink-950/95"
      role="dialog"
      aria-modal="true"
      aria-label="Conversa com os agentes"
    >
      <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-2.5">
        <p className="flex-1 font-mono text-sm text-brand">&gt; conversa</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar conversa"
          className="rounded-md px-2 py-1 text-ink-300 hover:text-ink-100"
        >
          ✕
        </button>
      </div>
      {mode === "live" ? (
        <LiveChat />
      ) : (
        <>
          {
            <p className="mx-3 mt-2 rounded border border-dashed border-state-waiting/60 px-2 py-1.5 font-mono text-[11px] text-state-waiting">
              SIMULADO · as respostas são de exemplo. Os agentes de verdade
              respondem quando o servidor estiver ligado.
            </p>
          }
          <div
            className="flex gap-1.5 overflow-x-auto px-3 py-2"
            role="radiogroup"
            aria-label="Falar com"
          >
            {(["todos", ...ROLES.map((r) => r.id)] as ChatTarget[]).map(
              (id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={target === id}
                  onClick={() => setTarget(id)}
                  className={cx(
                    "shrink-0 rounded-full border px-3 py-1.5 text-xs",
                    target === id
                      ? "border-brand/60 bg-brand/10 text-brand"
                      : "border-ink-700 text-ink-300",
                  )}
                >
                  {id === "todos" ? "Todos" : roleName(id)}
                </button>
              ),
            )}
          </div>
          <div
            className="flex-1 space-y-2 overflow-y-auto px-3 py-2"
            aria-live="polite"
          >
            {messages.length === 0 && (
              <p className="text-sm text-ink-400">
                Escolha com quem falar e escreva o comando. Ex.: Publicador,
                programe os vídeos da próxima semana.
              </p>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={cx(
                  "max-w-[88%] rounded-lg px-3 py-2 text-sm",
                  m.from === "voce"
                    ? "ml-auto bg-brand/15 text-ink-100"
                    : m.alert
                      ? "border border-state-waiting/60 bg-ink-900 text-state-waiting"
                      : "bg-ink-800 text-ink-100",
                )}
              >
                <p
                  className="mb-0.5 font-mono text-[10px] uppercase"
                  style={{
                    color: m.from === "voce" ? undefined : roleColor(m.from),
                  }}
                >
                  {m.from === "voce"
                    ? `você → ${m.to === "todos" ? "todos" : roleName(m.to ?? "")}`
                    : `${m.alert ? "⚠ " : ""}${roleName(m.from)}`}
                </p>
                <p className="whitespace-pre-wrap">{m.text}</p>
              </div>
            ))}
            <div ref={end} />
          </div>
          <form
            className="flex gap-2 border-t border-ink-700 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (sendMessage(target, text)) setText("");
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={`Escreva para ${target === "todos" ? "todos os agentes" : roleName(target)}`}
              aria-label="Mensagem"
              className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-850 px-3 py-2 text-sm text-ink-100 focus:border-brand focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-md border border-brand/60 bg-brand/10 px-4 py-2 text-sm font-medium text-brand hover:bg-brand/20"
            >
              Enviar
            </button>
          </form>
        </>
      )}
    </div>
  );
}
