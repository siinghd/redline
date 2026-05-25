import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const POLL_MS = 400;
const PING_MS = 20_000;

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });

  const url = new URL(request.url);
  const messageId = url.searchParams.get("messageId");
  if (!messageId) return new Response("messageId required", { status: 400 });

  const db = getDb();
  const owned = db
    .prepare(
      `SELECT m.id FROM chat_messages m
       JOIN chat_sessions s ON s.id = m.chat_session_id
       JOIN projects p ON p.id = s.project_id
       WHERE m.id = ? AND p.user_id = ?`
    )
    .get(messageId, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });

  const lastEventId = request.headers.get("last-event-id");
  let afterSeq = lastEventId ? parseInt(lastEventId, 10) || 0 : 0;

  const encoder = new TextEncoder();
  const getEvents = db.prepare(
    "SELECT seq, type, data FROM chat_events WHERE message_id = ? AND seq > ? ORDER BY seq"
  );
  const getStatus = db.prepare("SELECT status FROM chat_messages WHERE id = ?");

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let pingTimer: ReturnType<typeof setInterval> | null = null;

      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };

      const sendEvent = (seq: number, event: string, dataJson: string) => {
        const frame = `id: ${seq}\nevent: ${event}\ndata: ${dataJson}\n\n`;
        safeEnqueue(encoder.encode(frame));
      };

      const closeAll = () => {
        if (closed) return;
        closed = true;
        if (pollTimer) clearInterval(pollTimer);
        if (pingTimer) clearInterval(pingTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const poll = () => {
        if (closed) return;
        try {
          const rows = getEvents.all(messageId, afterSeq) as {
            seq: number;
            type: string;
            data: string;
          }[];
          for (const r of rows) {
            sendEvent(r.seq, r.type, r.data);
            afterSeq = r.seq;
          }
          const s = getStatus.get(messageId) as { status: string } | undefined;
          if (s && (s.status === "done" || s.status === "error" || s.status === "cancelled")) {
            // Drain any last-moment events written between the loop above and now
            const tail = getEvents.all(messageId, afterSeq) as {
              seq: number;
              type: string;
              data: string;
            }[];
            for (const r of tail) {
              sendEvent(r.seq, r.type, r.data);
              afterSeq = r.seq;
            }
            closeAll();
          }
        } catch (err) {
          console.error("[chat/events] poll error:", err);
          closeAll();
        }
      };

      // Send retry hint so EventSource reconnects quickly
      safeEnqueue(encoder.encode("retry: 2000\n\n"));

      poll();
      if (!closed) {
        pollTimer = setInterval(poll, POLL_MS);
        pingTimer = setInterval(() => safeEnqueue(encoder.encode(": ping\n\n")), PING_MS);
      }

      request.signal.addEventListener("abort", closeAll);
    },
    cancel() {
      // runs when consumer disconnects
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
