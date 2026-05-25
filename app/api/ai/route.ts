import Anthropic from "@anthropic-ai/sdk";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";

const client = new Anthropic();

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { pageId, selector, elementHtml, instruction, messages } = await request.json();
  if (!pageId || !selector || !elementHtml) {
    return Response.json({ error: "Missing required fields" }, { status: 400 });
  }

  const db = getDb();
  const page = db.prepare("SELECT * FROM pages WHERE id = ?").get(pageId) as
    | Record<string, string>
    | undefined;
  if (!page) {
    return Response.json({ error: "Page not found" }, { status: 404 });
  }

  // Verify ownership
  const project = db
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(page.project_id, session.user.id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  // Gather CSS context from all pages in the same project
  const projectPages = db
    .prepare("SELECT extracted_css FROM pages WHERE project_id = ?")
    .all(page.project_id) as { extracted_css: string }[];
  const designSystemCss = projectPages
    .map((p) => p.extracted_css)
    .filter(Boolean)
    .join("\n\n");

  const systemPrompt = `You are a UI design assistant. You modify HTML elements based on user instructions.
You receive the current element HTML, its CSS selector, the full page HTML for context, and the project's shared CSS/design system.
Return ONLY the replacement HTML for the element. No explanation, no markdown fences, no commentary. Just raw HTML.
Preserve the element's tag structure and any important attributes (ids, classes) unless the user specifically asks to change them.
Make sure your output is valid HTML that can directly replace the selected element.
When the user sends follow-up messages, they are refining the same element. Your previous responses show what you changed it to. Build on those changes.`;

  // Build the context block (only included in the first user message)
  let contextBlock = `## Selected Element (${selector})
\`\`\`html
${elementHtml}
\`\`\`

## Full Page HTML (for context)
\`\`\`html
${page.html.slice(0, 50000)}
\`\`\``;

  if (designSystemCss) {
    contextBlock += `\n\n## Design System CSS (shared across project pages)\n\`\`\`css\n${designSystemCss.slice(0, 30000)}\n\`\`\``;
  }

  // Build messages array for Claude
  const chatMessages: ChatMessage[] = (messages as ChatMessage[]) || [];
  const claudeMessages: { role: "user" | "assistant"; content: string }[] = [];

  if (chatMessages.length > 0) {
    // Multi-turn: first user message gets context prepended
    for (let i = 0; i < chatMessages.length; i++) {
      const msg = chatMessages[i];
      if (i === 0 && msg.role === "user") {
        claudeMessages.push({
          role: "user",
          content: `${contextBlock}\n\n## User Instruction\n${msg.content}`,
        });
      } else {
        claudeMessages.push({ role: msg.role, content: msg.content });
      }
    }
  } else if (instruction) {
    // Legacy single-shot mode
    claudeMessages.push({
      role: "user",
      content: `${contextBlock}\n\n## User Instruction\n${instruction}`,
    });
  } else {
    return Response.json({ error: "No instruction provided" }, { status: 400 });
  }

  try {
    const response = await client.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 4096,
      system: systemPrompt,
      messages: claudeMessages,
    });

    const text =
      response.content[0].type === "text" ? response.content[0].text : "";

    return Response.json({ html: text.trim() });
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI request failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
