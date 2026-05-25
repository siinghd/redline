"use client";

import { useEffect, useState, useRef } from "react";
import { useParams } from "next/navigation";

interface ShareData {
  type: "project" | "page";
  share: {
    token: string;
    label: string | null;
    expires_at: string | null;
  };
  project: { id: string; name: string } | null;
  page?: { id: string; title: string; url: string; html: string };
  pages?: { id: string; title: string; url: string; html: string }[];
}

export default function SharePage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<ShareData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [expiredLabel, setExpiredLabel] = useState<string | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    fetch(`/api/shares/${token}`)
      .then(async (r) => {
        if (r.status === 410) {
          const d = await r.json();
          setExpired(true);
          setExpiredLabel(d.label || null);
          return;
        }
        if (!r.ok) throw new Error("Not found");
        return r.json();
      })
      .then((d) => d && setData(d))
      .catch(() => setError("Share link not found."));
  }, [token]);

  // Get current page HTML
  const currentHtml =
    data?.type === "page"
      ? data.page?.html
      : data?.pages?.[activeIdx]?.html;

  const currentTitle =
    data?.type === "page"
      ? data.page?.title
      : data?.pages?.[activeIdx]?.title;

  useEffect(() => {
    if (!iframeRef.current || !currentHtml) return;
    const blob = new Blob([currentHtml], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    iframeRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [currentHtml]);

  if (expired) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center max-w-md">
          <div className="w-12 h-12 bg-red/20 rounded-full flex items-center justify-center mx-auto mb-4">
            <div className="w-6 h-6 bg-red rounded-sm" />
          </div>
          <h1 className="text-xl font-semibold mb-2">Link Expired</h1>
          {expiredLabel && (
            <p className="text-muted text-sm mb-2">&ldquo;{expiredLabel}&rdquo;</p>
          )}
          <p className="text-muted text-sm">
            This share link has expired. Ask the project owner for a new link.
          </p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-xl font-semibold mb-2">Not Found</h1>
          <p className="text-muted text-sm">{error}</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted text-sm">Loading...</p>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col">
      {/* Header */}
      <header className="flex items-center gap-3 px-4 h-12 border-b border-border/50 bg-surface shrink-0">
        <div className="w-[18px] h-[18px] bg-gradient-to-br from-red to-rose-600 rounded-[4px]" />
        <span className="text-[13px] font-semibold tracking-tight">Redline</span>
        <div className="w-px h-3.5 bg-border/60" />
        <span className="text-[13px] text-zinc-400">{data.project?.name}</span>
        {data.share.label && (
          <>
            <div className="w-px h-3.5 bg-border/60" />
            <span className="text-[13px] text-zinc-500">{data.share.label}</span>
          </>
        )}
        {currentTitle && (
          <span className="text-[13px] text-zinc-600">/ {currentTitle}</span>
        )}
      </header>

      {/* Page tabs for project shares */}
      {data.type === "project" && data.pages && data.pages.length > 1 && (
        <div className="flex items-center gap-0.5 px-3 py-1.5 bg-background border-b border-border/50 overflow-x-auto shrink-0">
          {data.pages.map((p, i) => (
            <button
              key={p.id}
              onClick={() => setActiveIdx(i)}
              className={`text-[12px] px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                activeIdx === i
                  ? "bg-white/5 text-foreground font-medium"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {p.title || p.url}
            </button>
          ))}
        </div>
      )}

      {/* Iframe */}
      <iframe
        ref={iframeRef}
        title="Shared page content"
        className="flex-1 w-full bg-white"
        sandbox="allow-scripts"
      />

      {/* Footer */}
      <footer className="flex items-center justify-center gap-2 px-4 py-2 border-t border-border/50 bg-surface text-[11px] text-zinc-600 shrink-0">
        <div className="w-3 h-3 bg-gradient-to-br from-red to-rose-600 rounded-[2px]" />
        Powered by Redline
      </footer>
    </div>
  );
}
