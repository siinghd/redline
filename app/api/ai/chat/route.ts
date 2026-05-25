import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { nanoid } from "nanoid";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const {
    projectId,
    pageId,
    selector,
    elementHtml,
    elementContext,
    message,
    mentionedPageIds,
    chatId,
  } = await request.json();

  if (!message?.trim()) return Response.json({ error: "Message required" }, { status: 400 });

  const db = getDb();

  // Resolve project ownership through pageId or projectId
  let ownerProjectId: string;
  if (pageId) {
    const page = db.prepare("SELECT project_id FROM pages WHERE id = ?").get(pageId) as
      | { project_id: string }
      | undefined;
    if (!page) return Response.json({ error: "Page not found" }, { status: 404 });
    ownerProjectId = page.project_id;
  } else if (projectId) {
    ownerProjectId = projectId;
  } else {
    return Response.json({ error: "projectId or pageId required" }, { status: 400 });
  }
  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(ownerProjectId, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  // Auto-create chat session if needed
  let sessionId = chatId as string | undefined;
  if (!sessionId) {
    sessionId = nanoid();
    db.prepare(
      "INSERT INTO chat_sessions (id, project_id, title) VALUES (?, ?, ?)"
    ).run(sessionId, ownerProjectId, message.trim().slice(0, 60));
  } else {
    const chat = db
      .prepare("SELECT id FROM chat_sessions WHERE id = ? AND project_id = ?")
      .get(sessionId, ownerProjectId);
    if (!chat) return Response.json({ error: "Chat not found" }, { status: 404 });
  }

  const userMessageId = nanoid();
  const assistantMessageId = nanoid();

  const input = {
    projectId: ownerProjectId,
    pageId: pageId || null,
    selector: selector || null,
    elementHtml: elementHtml || null,
    elementContext: elementContext || null,
    message: message.trim(),
    mentionedPageIds: Array.isArray(mentionedPageIds) ? mentionedPageIds : [],
  };

  const insertUser = db.prepare(
    `INSERT INTO chat_messages (id, chat_session_id, role, content, status, completed_at)
     VALUES (?, ?, 'user', ?, 'done', datetime('now'))`
  );
  const insertAssistant = db.prepare(
    `INSERT INTO chat_messages (id, chat_session_id, role, input_json, status)
     VALUES (?, ?, 'assistant', ?, 'pending')`
  );
  const bumpSession = db.prepare(
    "UPDATE chat_sessions SET updated_at = datetime('now') WHERE id = ?"
  );
  const insertInitialEvent = db.prepare(
    "INSERT INTO chat_events (message_id, seq, type, data) VALUES (?, 1, 'status', ?)"
  );

  const txn = db.transaction(() => {
    insertUser.run(userMessageId, sessionId!, input.message);
    insertAssistant.run(assistantMessageId, sessionId!, JSON.stringify(input));
    insertInitialEvent.run(assistantMessageId, JSON.stringify({ text: "Queued..." }));
    bumpSession.run(sessionId!);
  });
  txn();

  return Response.json(
    {
      chatId: sessionId,
      userMessage: {
        id: userMessageId,
        role: "user",
        content: input.message,
        status: "done",
      },
      assistantMessage: {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        status: "pending",
      },
    },
    { status: 202 }
  );
}
