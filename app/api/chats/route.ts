import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { nanoid } from "nanoid";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  if (!projectId) return Response.json({ error: "projectId required" }, { status: 400 });

  const db = getDb();
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(projectId, session.user.id);
  if (!project) return Response.json([], { status: 200 });

  const chats = db
    .prepare("SELECT id, project_id, agent_session_id, title, created_at, updated_at FROM chat_sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT 20")
    .all(projectId);
  return Response.json(chats);
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { projectId, agentSessionId, title } = await request.json();
  if (!projectId) return Response.json({ error: "projectId required" }, { status: 400 });

  const db = getDb();
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(projectId, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const id = nanoid();
  db.prepare(
    "INSERT INTO chat_sessions (id, project_id, agent_session_id, title) VALUES (?, ?, ?, ?)"
  ).run(id, projectId, agentSessionId || null, title || "New chat");

  return Response.json({ id, projectId, agentSessionId, title: title || "New chat" }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id, agentSessionId, title } = await request.json();
  if (!id) return Response.json({ error: "id required" }, { status: 400 });

  const db = getDb();
  if (agentSessionId !== undefined) {
    db.prepare("UPDATE chat_sessions SET agent_session_id = ?, updated_at = datetime('now') WHERE id = ?").run(agentSessionId, id);
  }
  if (title !== undefined) {
    db.prepare("UPDATE chat_sessions SET title = ?, updated_at = datetime('now') WHERE id = ?").run(title, id);
  }
  return Response.json({ ok: true });
}
