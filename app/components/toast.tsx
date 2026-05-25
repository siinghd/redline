"use client";

import { useState, useCallback, createContext, useContext, ReactNode } from "react";

interface Toast {
  id: number;
  message: string;
  type: "success" | "error" | "info";
}

interface ToastCtx {
  toast: (message: string, type?: Toast["type"]) => void;
}

const ToastContext = createContext<ToastCtx>({ toast: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

let nextId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((message: string, type: Toast["type"] = "info") => {
    const id = nextId++;
    setToasts((t) => [...t, { id, message, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), type === "error" ? 8000 : 4000);
  }, []);

  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed bottom-5 right-5 z-[9999] flex flex-col gap-2 max-w-sm">
        {toasts.map((t) => (
          <div
            key={t.id}
            onClick={() => dismiss(t.id)}
            className={`px-4 py-3 rounded-xl text-[13px] font-medium shadow-2xl cursor-pointer animate-[slideIn_0.2s_ease-out] backdrop-blur-sm ${
              t.type === "success"
                ? "bg-emerald-950/90 text-emerald-200 border border-emerald-800/50"
                : t.type === "error"
                  ? "bg-red-950/90 text-red-200 border border-red-800/50"
                  : "bg-zinc-900/90 border border-zinc-700/50 text-zinc-200"
            }`}
          >
            <div className="flex items-center gap-2">
              {t.type === "success" && <span className="text-emerald-400">&#10003;</span>}
              {t.type === "error" && <span className="text-red-400">&#10005;</span>}
              <span>{t.message}</span>
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
