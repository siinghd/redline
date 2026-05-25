import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const db = getDb();
  const share = db
    .prepare("SELECT * FROM share_links WHERE token = ?")
    .get(token) as Record<string, string | null> | undefined;

  if (!share) {
    return Response.json({ error: "Link not found" }, { status: 404 });
  }

  if (share.expires_at && new Date(share.expires_at) < new Date()) {
    return Response.json({ error: "expired", label: share.label }, { status: 410 });
  }

  const project = share.project_id
    ? db.prepare("SELECT * FROM projects WHERE id = ?").get(share.project_id)
    : null;

  if (share.page_id) {
    const page = db.prepare("SELECT * FROM pages WHERE id = ?").get(share.page_id);
    return Response.json({ type: "page", share, project, page });
  } else {
    const pages = db
      .prepare(
        "SELECT id, project_id, url, title, html, created_at FROM pages WHERE project_id = ? ORDER BY created_at ASC"
      )
      .all(share.project_id);
    return Response.json({ type: "project", share, project, pages });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { token } = await params;
  const db = getDb();
  const share = db.prepare("SELECT * FROM share_links WHERE token = ?").get(token) as
    | Record<string, string | null>
    | undefined;
  if (!share) return Response.json({ error: "Not found" }, { status: 404 });

  // Verify ownership
  if (share.project_id) {
    const project = db
      .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
      .get(share.project_id, session.user.id);
    if (!project) return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  db.prepare("DELETE FROM share_links WHERE token = ?").run(token);
  return Response.json({ ok: true });
}
