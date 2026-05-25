import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { nanoid } from "nanoid";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const pageId = searchParams.get("pageId");
  if (!pageId) return Response.json({ error: "pageId required" }, { status: 400 });

  // Verify ownership via page -> project -> user
  const db = getDb();
  const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(pageId) as
    | { project_id: string } | undefined;
  if (!page) return Response.json([], { status: 200 });
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(page.project_id, session.user.id);
  if (!project) return Response.json([], { status: 200 });

  const annotations = db
    .prepare("SELECT * FROM annotations WHERE page_id = ? ORDER BY created_at ASC")
    .all(pageId);
  return Response.json(annotations);
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { pageId, xPct, yPct, content } = await request.json();
  if (!pageId || xPct == null || yPct == null || !content?.trim()) {
    return Response.json({ error: "Missing fields" }, { status: 400 });
  }

  const db = getDb();

  // Verify ownership via page -> project -> user
  const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(pageId) as
    | { project_id: string } | undefined;
  if (!page) return Response.json({ error: "Page not found" }, { status: 404 });
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(page.project_id, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const id = nanoid();
  db.prepare(
    "INSERT INTO annotations (id, page_id, user_id, user_name, x_pct, y_pct, content) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, pageId, session.user.id, session.user.name, xPct, yPct, content.trim());

  const annotation = db.prepare("SELECT * FROM annotations WHERE id = ?").get(id);
  return Response.json(annotation, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id, resolved } = await request.json();
  if (!id) return Response.json({ error: "id required" }, { status: 400 });

  const db = getDb();
  // Verify the annotation belongs to a page in a project the user owns
  const ann = db.prepare("SELECT page_id FROM annotations WHERE id = ?").get(id) as
    | { page_id: string } | undefined;
  if (!ann) return Response.json({ error: "Not found" }, { status: 404 });
  const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(ann.page_id) as
    | { project_id: string } | undefined;
  if (page) {
    const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(page.project_id, session.user.id);
    if (!project) return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  if (resolved !== undefined) {
    db.prepare("UPDATE annotations SET resolved = ? WHERE id = ?").run(resolved ? 1 : 0, id);
  }
  return Response.json({ ok: true });
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) return Response.json({ error: "id required" }, { status: 400 });

  const db = getDb();
  db.prepare("DELETE FROM annotations WHERE id = ? AND user_id = ?").run(id, session.user.id);
  return Response.json({ ok: true });
}
