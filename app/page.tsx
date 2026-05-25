"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { authClient } from "@/lib/auth-client";

interface Project {
  id: string;
  name: string;
  page_count: number;
  created_at: string;
  updated_at: string;
}

export default function Home() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const [projects, setProjects] = useState<Project[]>([]);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

  useEffect(() => {
    if (!isPending && !session) router.push("/login");
  }, [session, isPending, router]);

  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    fetch("/api/projects")
      .then((r) => r.json())
      .then((d) => { if (Array.isArray(d)) setProjects(d); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (session) load();
  }, [session, load]);

  const create = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName.trim() }),
    });
    setNewName("");
    setCreating(false);
    load();
  };

  const rename = async (id: string) => {
    if (!editName.trim()) return;
    await fetch(`/api/projects/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: editName.trim() }),
    });
    setEditingId(null);
    load();
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this project and all its pages?")) return;
    await fetch(`/api/projects/${id}`, { method: "DELETE" });
    load();
  };

  const signOut = async () => {
    await authClient.signOut();
    router.push("/login");
  };

  if (isPending) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted text-sm">Loading...</p>
      </div>
    );
  }

  if (!session) return null;

  return (
    <div className="max-w-4xl mx-auto px-6 py-12">
      <div className="flex items-center gap-3 mb-10">
        <div className="w-8 h-8 bg-gradient-to-br from-red to-rose-600 rounded-lg" />
        <h1 className="text-3xl font-bold tracking-tight">Redline</h1>
        <div className="flex-1" />
        <span className="text-sm text-muted max-w-[200px] truncate">{session.user.email}</span>
        <button
          onClick={signOut}
          className="text-xs text-muted hover:text-foreground ml-2"
        >
          Sign out
        </button>
      </div>

      <div className="flex gap-3 mb-8">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
          placeholder="New project name..."
          className="flex-1 bg-surface border border-border rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-red/50 placeholder:text-muted"
        />
        <button
          onClick={create}
          disabled={creating || !newName.trim()}
          className="bg-red hover:bg-red/90 disabled:opacity-40 text-white px-5 py-2.5 rounded-lg text-sm font-medium transition-colors"
        >
          {creating ? <span className="inline-flex items-center gap-2"><span className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />Creating...</span> : "Create Project"}
        </button>
      </div>

      {loading ? (
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-4 bg-surface border border-border rounded-lg px-5 py-4 animate-pulse">
              <div className="h-4 bg-border rounded w-1/3" />
              <div className="flex-1" />
              <div className="h-3 bg-border rounded w-16" />
            </div>
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="text-center py-16">
          <div className="w-12 h-12 bg-surface border border-border rounded-lg flex items-center justify-center mx-auto mb-4">
            <div className="w-6 h-6 bg-red/30 rounded-sm" />
          </div>
          <p className="text-sm font-medium mb-1">No projects yet</p>
          <p className="text-muted text-xs">Create a project above, then use the Chrome extension to capture pages.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {projects.map((p) => (
            <div
              key={p.id}
              className="flex items-center gap-4 bg-surface border border-border rounded-lg px-5 py-4 hover:bg-surface-hover hover:border-zinc-700/50 transition-colors group"
            >
              {editingId === p.id ? (
                <input
                  autoFocus
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") rename(p.id);
                    if (e.key === "Escape") { e.currentTarget.dataset.cancelled = "1"; setEditingId(null); }
                  }}
                  onBlur={(e) => { if (e.currentTarget.dataset.cancelled !== "1") rename(p.id); }}
                  className="flex-1 bg-transparent border-b border-red/50 text-sm py-1 focus:outline-none"
                />
              ) : (
                <Link href={`/project/${p.id}`} className="flex-1 min-w-0">
                  <span className="text-sm font-medium hover:text-red transition-colors">
                    {p.name}
                  </span>
                  <span className="text-xs text-muted ml-3">
                    {p.page_count} page{p.page_count !== 1 ? "s" : ""}
                  </span>
                </Link>
              )}
              <span className="text-xs text-muted whitespace-nowrap">
                {new Date(p.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
              </span>
              <button
                onClick={() => {
                  setEditingId(p.id);
                  setEditName(p.name);
                }}
                className="text-xs text-muted hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity"
              >
                Rename
              </button>
              <button
                onClick={() => remove(p.id)}
                className="text-xs text-muted hover:text-red opacity-0 group-hover:opacity-100 transition-opacity"
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
