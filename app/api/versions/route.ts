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

  const db = getDb();

  // Verify ownership via page -> project -> user
  const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(pageId) as
    | { project_id: string } | undefined;
  if (!page) return Response.json([], { status: 200 });
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(page.project_id, session.user.id);
  if (!project) return Response.json([], { status: 200 });

  // Return metadata only (no HTML blob in list)
  const versions = db
    .prepare(
      "SELECT id, page_id, label, created_at FROM page_versions WHERE page_id = ? ORDER BY created_at DESC LIMIT 50"
    )
    .all(pageId);
  return Response.json(versions);
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { pageId, html, label } = await request.json();
  if (!pageId || !html) {
    return Response.json({ error: "pageId and html required" }, { status: 400 });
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
    "INSERT INTO page_versions (id, page_id, html, label) VALUES (?, ?, ?, ?)"
  ).run(id, pageId, html, label || "Manual save");

  // Keep only last 30 versions per page
  db.prepare(
    `DELETE FROM page_versions WHERE page_id = ? AND id NOT IN (
      SELECT id FROM page_versions WHERE page_id = ? ORDER BY created_at DESC LIMIT 30
    )`
  ).run(pageId, pageId);

  return Response.json({ id }, { status: 201 });
}
