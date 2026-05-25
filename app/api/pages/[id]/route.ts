import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getDb();
  const page = db.prepare("SELECT * FROM pages WHERE id = ?").get(id) as
    | Record<string, string>
    | undefined;
  if (!page) return Response.json({ error: "Not found" }, { status: 404 });

  // Verify ownership
  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(page.project_id, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  return Response.json(page);
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const { html, canvasX, canvasY } = await request.json();
  const db = getDb();

  const page = db.prepare("SELECT * FROM pages WHERE id = ?").get(id) as
    | Record<string, string>
    | undefined;
  if (!page) return Response.json({ error: "Not found" }, { status: 404 });

  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(page.project_id, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  if (html !== undefined) {
    db.prepare(
      "UPDATE pages SET html = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(html, id);
    db.prepare(
      "UPDATE projects SET updated_at = datetime('now') WHERE id = ?"
    ).run(page.project_id);
  }
  if (canvasX !== undefined && canvasY !== undefined) {
    db.prepare("UPDATE pages SET canvas_x = ?, canvas_y = ? WHERE id = ?").run(canvasX, canvasY, id);
  }
  return Response.json({ ok: true });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getDb();

  const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(id) as
    | { project_id: string }
    | undefined;
  if (page) {
    const project = db
      .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
      .get(page.project_id, session.user.id);
    if (!project) return Response.json({ error: "Not found" }, { status: 404 });
  }

  db.prepare("DELETE FROM pages WHERE id = ?").run(id);
  return Response.json({ ok: true });
}
