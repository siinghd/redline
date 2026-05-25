import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { nanoid } from "nanoid";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  const pageId = searchParams.get("pageId");

  const db = getDb();
  let shares: unknown[];
  if (pageId) {
    // Verify ownership via page -> project -> user
    const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(pageId) as
      | { project_id: string } | undefined;
    if (!page) return Response.json([], { status: 200 });
    const proj = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(page.project_id, session.user.id);
    if (!proj) return Response.json([], { status: 200 });
    shares = db
      .prepare("SELECT * FROM share_links WHERE page_id = ? ORDER BY created_at DESC")
      .all(pageId);
  } else if (projectId) {
    // Verify ownership
    const project = db
      .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
      .get(projectId, session.user.id);
    if (!project) return Response.json({ error: "Not found" }, { status: 404 });
    shares = db
      .prepare(
        "SELECT * FROM share_links WHERE project_id = ? AND page_id IS NULL ORDER BY created_at DESC"
      )
      .all(projectId);
  } else {
    shares = [];
  }
  return Response.json(shares);
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { projectId, pageId, label, expiresAt } = await request.json();
  if (!projectId && !pageId) {
    return Response.json(
      { error: "projectId or pageId required" },
      { status: 400 }
    );
  }
  const db = getDb();
  const id = nanoid();
  const token = nanoid(10);

  // Resolve and verify ownership
  let resolvedProjectId = projectId;
  if (pageId && !projectId) {
    const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(pageId) as
      | { project_id: string }
      | undefined;
    if (!page) return Response.json({ error: "Page not found" }, { status: 404 });
    resolvedProjectId = page.project_id;
  }

  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(resolvedProjectId, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  db.prepare(
    "INSERT INTO share_links (id, token, project_id, page_id, label, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, token, resolvedProjectId || null, pageId || null, label || null, expiresAt || null);

  const share = db.prepare("SELECT * FROM share_links WHERE id = ?").get(id);
  return Response.json(share, { status: 201 });
}
