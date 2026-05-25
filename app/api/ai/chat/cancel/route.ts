import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const messageId = url.searchParams.get("messageId");
  if (!messageId) return Response.json({ error: "messageId required" }, { status: 400 });

  const db = getDb();
  const row = db
    .prepare(
      `SELECT m.id, m.status FROM chat_messages m
       JOIN chat_sessions s ON s.id = m.chat_session_id
       JOIN projects p ON p.id = s.project_id
       WHERE m.id = ? AND p.user_id = ?`
    )
    .get(messageId, session.user.id) as { id: string; status: string } | undefined;

  if (!row) return Response.json({ error: "Not found" }, { status: 404 });
  if (row.status !== "pending" && row.status !== "running") {
    return Response.json({ ok: true, status: row.status });
  }

  db.prepare(
    "UPDATE chat_messages SET cancel_requested = 1, updated_at = datetime('now') WHERE id = ?"
  ).run(messageId);
  return Response.json({ ok: true });
}
