import { getDb } from "@/lib/db";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const db = getDb();
  const page = db.prepare("SELECT html FROM pages WHERE id = ?").get(id) as
    | { html: string }
    | undefined;
  if (!page) return new Response("Not found", { status: 404 });
  return new Response(page.html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
