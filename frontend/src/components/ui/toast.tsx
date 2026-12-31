import { CheckCircle2, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * Toasts for actions whose result is not visible on the screen that fired them
 * (recording a pattern, for one: the card does not change, the library does).
 * Deliberately small — a queue of announcements, not a notification system — and
 * every toast can be dismissed, because one that cannot be is a lie about time.
 */
export interface ToastInput {
  title: string;
  description?: ReactNode;
  tone?: "success" | "error";
}

interface Toast extends ToastInput {
  id: number;
}

interface ToastContextValue {
  pushToast: (toast: ToastInput) => void;
}

const ToastContext = createContext<ToastContextValue>({ pushToast: () => {} });

const TOAST_TTL_MS = 6000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      setToasts((current) => [...current.slice(-2), { ...toast, id }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), TOAST_TTL_MS),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const value = useMemo(() => ({ pushToast }), [pushToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
      >
        {toasts.map((toast) => (
          <div
            className={[
              "pointer-events-auto flex items-start gap-2 rounded-md border bg-white px-3 py-2 shadow-[0_4px_16px_rgba(28,25,23,0.12)]",
              toast.tone === "error" ? "border-red-200" : "border-stone-200",
            ].join(" ")}
            key={toast.id}
            role="status"
          >
            <CheckCircle2
              aria-hidden="true"
              className={[
                "mt-0.5 size-3.5 shrink-0",
                toast.tone === "error" ? "text-red-600" : "text-emerald-600",
              ].join(" ")}
            />
            <div className="min-w-0 flex-1">
              <p className="text-[12px] font-semibold text-stone-900">{toast.title}</p>
              {toast.description ? (
                <p className="mt-0.5 text-[11px] leading-relaxed text-stone-600">
                  {toast.description}
                </p>
              ) : null}
            </div>
            <button
              aria-label="Dismiss notification"
              className="rounded-sm p-0.5 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-700"
              onClick={() => dismiss(toast.id)}
              type="button"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
