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
  const version = db.prepare("SELECT * FROM page_versions WHERE id = ?").get(id) as
    | { id: string; page_id: string; html: string; label: string; created_at: string }
    | undefined;
  if (!version) return Response.json({ error: "Not found" }, { status: 404 });

  // Verify ownership via version -> page -> project -> user
  const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(version.page_id) as
    | { project_id: string } | undefined;
  if (!page) return Response.json({ error: "Not found" }, { status: 404 });
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(page.project_id, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  return Response.json(version);
}
