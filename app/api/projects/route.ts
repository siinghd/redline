import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { nanoid } from "nanoid";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  const projects = db
    .prepare(
      `SELECT p.*, COUNT(pg.id) as page_count
       FROM projects p
       LEFT JOIN pages pg ON pg.project_id = p.id
       WHERE p.user_id = ?
       GROUP BY p.id
       ORDER BY p.updated_at DESC`
    )
    .all(session.user.id);
  return Response.json(projects);
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { name } = await request.json();
  if (!name?.trim()) {
    return Response.json({ error: "Name is required" }, { status: 400 });
  }
  const db = getDb();
  const id = nanoid();
  db.prepare(
    "INSERT INTO projects (id, name, user_id) VALUES (?, ?, ?)"
  ).run(id, name.trim(), session.user.id);
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
  return Response.json(project, { status: 201 });
}
