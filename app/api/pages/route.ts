import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { nanoid } from "nanoid";
import { generateStylesheetHtml } from "@/lib/stylesheet";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  if (!projectId) {
    return Response.json({ error: "projectId required" }, { status: 400 });
  }

  const db = getDb();
  // Verify ownership
  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(projectId, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const pages = db
    .prepare(
      "SELECT id, project_id, url, title, type, canvas_x, canvas_y, created_at, updated_at FROM pages WHERE project_id = ? ORDER BY created_at ASC"
    )
    .all(projectId);
  return Response.json(pages);
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { projectId, url, title, html, extractedCss } = await request.json();
  if (!projectId || !html) {
    return Response.json(
      { error: "projectId and html are required" },
      { status: 400 }
    );
  }
  const db = getDb();
  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(projectId, session.user.id);
  if (!project) {
    return Response.json({ error: "Project not found" }, { status: 404 });
  }
  const id = nanoid();
  db.prepare(
    "INSERT INTO pages (id, project_id, url, title, html, extracted_css) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, projectId, url || "", title || "Untitled", html, extractedCss || "");
  db.prepare(
    "UPDATE projects SET updated_at = datetime('now') WHERE id = ?"
  ).run(projectId);

  // Auto-generate stylesheet page on first import
  const pageCount = (db.prepare("SELECT COUNT(*) as c FROM pages WHERE project_id = ?").get(projectId) as { c: number }).c;
  if (pageCount === 1) {
    const stylesheetHtml = generateStylesheetHtml(extractedCss || "", html, title || "Untitled");
    const ssId = nanoid();
    db.prepare(
      "INSERT INTO pages (id, project_id, url, title, html, extracted_css, canvas_x, canvas_y) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(ssId, projectId, "generated://stylesheet", "Design System", stylesheetHtml, "", -1400, 0);
  }

  return Response.json({ id, projectId, url, title }, { status: 201 });
}
