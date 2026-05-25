import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id: chatId } = await params;
  const db = getDb();

  const chat = db
    .prepare(
      `SELECT s.id FROM chat_sessions s
       JOIN projects p ON p.id = s.project_id
       WHERE s.id = ? AND p.user_id = ?`
    )
    .get(chatId, session.user.id);
  if (!chat) return Response.json({ error: "Not found" }, { status: 404 });

  const rows = db
    .prepare(
      `SELECT id, role, content, status, error_text, applied_html, created_page_id, created_at
       FROM chat_messages WHERE chat_session_id = ? ORDER BY created_at`
    )
    .all(chatId);

  return Response.json(rows);
}
