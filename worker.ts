// Background worker: consumes chat_messages queue, runs the agent,
// writes chat_events rows. Runs as its own PM2 process.

import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { nanoid } from "nanoid";
import { getDb } from "./lib/db.ts";

const CONCURRENCY = parseInt(process.env.REDLINE_WORKER_CONCURRENCY || "3", 10);
const POLL_MS = 500;
const CANCEL_POLL_MS = 1000;
const PAGE_W = 1280;

const db = getDb();
const inFlight = new Map<string, AbortController>();
let shuttingDown = false;

// --- Design token extraction (same as before) ---
function extractDesignTokens(css: string, html: string): string {
  const tokens: string[] = [];
  const styleParts: string[] = [css];
  const styleTagR = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleTagR.exec(html)) !== null) styleParts.push(sm[1]);
  const allCss = styleParts.join("\n");

  const vars: string[] = [];
  const varRegex = /--([\w-]+)\s*:\s*([^;}\n]+)/g;
  let m: RegExpExecArray | null;
  while ((m = varRegex.exec(allCss)) !== null) vars.push(`--${m[1]}: ${m[2].trim()}`);
  if (vars.length) tokens.push("Variables: " + vars.slice(0, 20).join(", "));

  const colors = new Set<string>();
  const hexR = /#(?:[0-9a-fA-F]{3,4}){1,2}\b/g;
  while ((m = hexR.exec(allCss)) !== null) {
    const c = m[0].toLowerCase();
    if (c !== "#fff" && c !== "#000" && c !== "#ffffff" && c !== "#000000") colors.add(c);
  }
  const fnR = /(?:rgba?|hsla?)\([^)]+\)/gi;
  while ((m = fnR.exec(allCss)) !== null) colors.add(m[0].replace(/\s+/g, ""));
  if (colors.size) tokens.push("Colors: " + Array.from(colors).slice(0, 15).join(", "));

  const fonts = new Set<string>();
  const fontR = /font-family\s*:\s*([^;}\n]+)/gi;
  while ((m = fontR.exec(allCss)) !== null) {
    const f = m[1].trim().replace(/['"]/g, "").split(",")[0].trim();
    if (f && !f.startsWith("var(") && f.length < 40) fonts.add(f);
  }
  if (fonts.size) tokens.push("Fonts: " + Array.from(fonts).slice(0, 6).join(", "));

  return tokens.join("\n") || "No design tokens extracted";
}

// --- Orphan recovery: reset rows stuck as running on a previous crash ---
function recoverOrphans() {
  const res = db
    .prepare(
      `UPDATE chat_messages
       SET status = 'error', error_text = 'Worker restarted before job finished',
           completed_at = datetime('now'), updated_at = datetime('now')
       WHERE status = 'running'`
    )
    .run();
  if (res.changes > 0) console.log(`[worker] recovered ${res.changes} orphaned running job(s)`);
}

interface ChatMessageRow {
  id: string;
  chat_session_id: string;
  role: string;
  input_json: string | null;
  status: string;
}

interface ChatSessionRow {
  id: string;
  project_id: string;
  agent_session_id: string | null;
}

type JobInput = {
  projectId: string | null;
  pageId: string | null;
  selector: string | null;
  elementHtml: string | null;
  elementContext: string | null;
  message: string;
  mentionedPageIds: string[];
};

function nextSeq(messageId: string): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM chat_events WHERE message_id = ?")
    .get(messageId) as { s: number };
  return row.s + 1;
}

function writeEvent(messageId: string, type: string, data: unknown) {
  const seq = nextSeq(messageId);
  db.prepare(
    "INSERT INTO chat_events (message_id, seq, type, data) VALUES (?, ?, ?, ?)"
  ).run(messageId, seq, type, JSON.stringify(data));
}

async function runJob(messageId: string, ac: AbortController) {
  const row = db
    .prepare("SELECT * FROM chat_messages WHERE id = ?")
    .get(messageId) as ChatMessageRow | undefined;
  if (!row) return;

  const session = db
    .prepare("SELECT id, project_id, agent_session_id FROM chat_sessions WHERE id = ?")
    .get(row.chat_session_id) as ChatSessionRow | undefined;
  if (!session) {
    db.prepare(
      `UPDATE chat_messages SET status='error', error_text='Chat session missing',
       completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
    ).run(messageId);
    return;
  }

  let input: JobInput;
  try {
    input = JSON.parse(row.input_json || "{}") as JobInput;
  } catch {
    db.prepare(
      `UPDATE chat_messages SET status='error', error_text='Invalid job input',
       completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
    ).run(messageId);
    return;
  }

  const ownerProjectId = session.project_id;
  const currentPageId = input.pageId;
  const selector = input.selector;

  let appliedHtml: string | null = null;
  let createdPageId: string | null = null;

  // --- Aggregate design tokens ---
  const projectPages = db
    .prepare(
      "SELECT html, extracted_css FROM pages WHERE project_id = ? ORDER BY updated_at DESC LIMIT 5"
    )
    .all(ownerProjectId) as { html: string; extracted_css: string }[];
  const allTokens = projectPages
    .map((p) => extractDesignTokens(p.extracted_css || "", p.html || ""))
    .filter((t) => t !== "No design tokens extracted");
  const designTokens = allTokens.length > 0 ? allTokens[0] : "No design tokens yet";

  // --- MCP tools ---
  const getElementContext = tool(
    "get_element_context",
    "Get an element's HTML and surrounding context (parent subtree, siblings, matching CSS rules). Pass a CSS selector.",
    { selector: z.string().describe("CSS selector") },
    async ({ selector: sel }) => {
      if (!currentPageId) return { content: [{ type: "text" as const, text: "No active page" }] };
      const p = db
        .prepare("SELECT html, extracted_css FROM pages WHERE id = ?")
        .get(currentPageId) as { html: string; extracted_css: string } | undefined;
      if (!p) return { content: [{ type: "text" as const, text: "Page not found" }] };
      const classMatches = sel.match(/\.([\w-]+)/g) || [];
      const classes = classMatches.map((c: string) => c.slice(1));
      const relevantCss: string[] = [];
      if (p.extracted_css) {
        const rules = p.extracted_css.split(/(?<=\})\s*/);
        for (const rule of rules) {
          if (classes.some((c: string) => rule.includes(c))) relevantCss.push(rule.trim());
        }
      }
      let result = `Selector: ${sel}\n`;
      if (relevantCss.length) result += `\nCSS rules:\n${relevantCss.slice(0, 15).join("\n")}\n`;
      result += `\nPage (first 5000 chars):\n${p.html.slice(0, 5000)}`;
      return { content: [{ type: "text" as const, text: result.slice(0, 8000) }] };
    },
    { annotations: { readOnlyHint: true } }
  );

  const getFullPage = tool(
    "get_full_page_html",
    "Get FULL page HTML. Expensive — only call when structural context is essential; prefer get_element_context.",
    { page_id: z.string().optional().describe("Page ID (omit for active page)") },
    async ({ page_id }) => {
      const pid = page_id || currentPageId;
      if (!pid) return { content: [{ type: "text" as const, text: "No page specified" }] };
      const p = db
        .prepare("SELECT html FROM pages WHERE id = ? AND project_id = ?")
        .get(pid, ownerProjectId) as { html: string } | undefined;
      return { content: [{ type: "text" as const, text: p ? p.html.slice(0, 10000) : "Not found" }] };
    },
    { annotations: { readOnlyHint: true } }
  );

  const applyHtmlChange = tool(
    "apply_html_change",
    "Apply replacement HTML for the selected element. Only for editing existing elements.",
    { html: z.string().describe("Replacement HTML") },
    async ({ html }) => {
      appliedHtml = html;
      return { content: [{ type: "text" as const, text: "Applied." }] };
    }
  );

  const createPageOrComponent = tool(
    "create_page_or_component",
    "Create a NEW page or component on the canvas. Use 'page' for full layouts (landing, pricing, dashboard). Use 'component' for reusable pieces (navbar, card, footer, hero). Always generate a complete HTML document with <!DOCTYPE html>, <head> with <style>, and <body>. Use the project's design tokens for visual consistency.",
    {
      title: z.string().describe("Name for the page/component"),
      type: z.enum(["page", "component"]).describe("'page' for full layouts, 'component' for reusable pieces"),
      html: z.string().describe("Complete HTML document"),
    },
    async ({ title, type, html }) => {
      const id = nanoid();
      const rightmost = db
        .prepare("SELECT canvas_x FROM pages WHERE project_id = ? ORDER BY canvas_x DESC LIMIT 1")
        .get(ownerProjectId) as { canvas_x: number } | undefined;
      const newX = (rightmost?.canvas_x ?? 0) + PAGE_W + 100;
      db.prepare(
        "INSERT INTO pages (id, project_id, url, title, type, html, extracted_css, canvas_x, canvas_y) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(id, ownerProjectId, "ai://created", title, type, html, "", newX, 0);
      db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(ownerProjectId);
      createdPageId = id;
      return { content: [{ type: "text" as const, text: `Created ${type} "${title}" (id: ${id})` }] };
    }
  );

  const redlineMcp = createSdkMcpServer({
    name: "redline",
    tools: [getElementContext, getFullPage, applyHtmlChange, createPageOrComponent],
  });

  const isEditMode = !!selector;
  const systemPrompt = `You are a UI design assistant for Redline, a live design review tool.

Project design system:
${designTokens}

${
  isEditMode
    ? `You are EDITING an existing element. The user selected: ${selector}

Workflow:
1. Element HTML and computed styles are provided upfront
2. Call get_element_context if you need more context
3. Call apply_html_change with replacement HTML for the selected element
4. Explain what you changed briefly`
    : `You are CREATING new content. No element is selected.

Workflow:
1. Call get_full_page_html on referenced pages if you need design reference
2. Call create_page_or_component with a complete HTML document
3. Use the design tokens above for visual consistency
4. Include all styles inline or in a <style> block — the page must be self-contained`
}

Rules:
- Use the project's design tokens for consistency
- For CSS-heavy edits, delegate to the css-editor agent
- For structural edits, delegate to the html-editor agent
- When creating, generate complete, self-contained HTML documents
- Keep responses concise`;

  // --- Enriched user message ---
  let enrichedMessage = input.message.trim();
  const resuming = !!session.agent_session_id;
  if (!resuming && isEditMode) {
    const contextParts = [`[Selected: ${selector}]`];
    if (input.elementHtml) contextParts.push(`\`\`\`html\n${input.elementHtml.slice(0, 8000)}\n\`\`\``);
    if (input.elementContext) contextParts.push(input.elementContext);
    enrichedMessage = contextParts.join("\n") + "\n\n" + enrichedMessage;
  }

  const mentionedIds = Array.isArray(input.mentionedPageIds) ? input.mentionedPageIds : [];
  if (mentionedIds.length > 0) {
    const mentioned = mentionedIds
      .slice(0, 3)
      .map(
        (id) =>
          db
            .prepare("SELECT id, title, html, extracted_css FROM pages WHERE id = ? AND project_id = ?")
            .get(id, ownerProjectId) as
            | { id: string; title: string; html: string; extracted_css: string }
            | undefined
      )
      .filter(Boolean);
    for (const mp of mentioned) {
      if (mp) {
        const tokens = extractDesignTokens(mp.extracted_css || "", mp.html || "");
        enrichedMessage += `\n\n[Page "${mp.title}" design tokens]\n${tokens}`;
      }
    }
  }

  const agents = {
    "css-editor": {
      description:
        "CSS and styling specialist. Use for color, spacing, typography, layout, animations, and responsive design changes.",
      prompt: `You are a CSS specialist.${selector ? ` Selected element: ${selector}` : ""}\nUse get_element_context for context, then apply_html_change or create_page_or_component.\nPrefer inline styles. Use design tokens for consistency.`,
      tools: [
        "mcp__redline__get_element_context",
        "mcp__redline__get_full_page_html",
        "mcp__redline__apply_html_change",
        "mcp__redline__create_page_or_component",
      ],
      model: "opus" as const,
    },
    "html-editor": {
      description:
        "HTML structure specialist. Use for adding/removing elements, changing content, restructuring, and creating new pages/components.",
      prompt: `You are an HTML specialist.${selector ? ` Selected element: ${selector}` : ""}\nUse get_element_context for context, then apply_html_change or create_page_or_component.\nPreserve existing styles. Maintain semantic HTML.`,
      tools: [
        "mcp__redline__get_element_context",
        "mcp__redline__get_full_page_html",
        "mcp__redline__apply_html_change",
        "mcp__redline__create_page_or_component",
      ],
      model: "opus" as const,
    },
  };

  const options: Record<string, unknown> = {
    systemPrompt,
    allowedTools: [
      "Agent",
      "mcp__redline__get_element_context",
      "mcp__redline__get_full_page_html",
      "mcp__redline__apply_html_change",
      "mcp__redline__create_page_or_component",
    ],
    mcpServers: { redline: redlineMcp },
    agents,
    model: "sonnet",
    effort: "high",
    permissionMode: "bypassPermissions",
    persistSession: true,
    cwd: process.cwd(),
    abortController: ac,
  };
  if (session.agent_session_id) options.resume = session.agent_session_id;

  let resultText = "";
  let newSessionId: string | undefined;

  const cancelPoller = setInterval(() => {
    const r = db
      .prepare("SELECT cancel_requested FROM chat_messages WHERE id = ?")
      .get(messageId) as { cancel_requested: number } | undefined;
    if (r?.cancel_requested && !ac.signal.aborted) ac.abort();
  }, CANCEL_POLL_MS);

  try {
    writeEvent(messageId, "status", { text: isEditMode ? "Analyzing..." : "Creating..." });

    for await (const msg of query({
      prompt: enrichedMessage,
      options: options as Parameters<typeof query>[0]["options"],
    })) {
      if ("session_id" in msg && typeof msg.session_id === "string") newSessionId = msg.session_id;

      if (msg.type === "assistant" && msg.message?.content) {
        for (const block of msg.message.content) {
          if (block.type === "tool_use") {
            const name = block.name;
            if (name === "Agent") {
              const sub = (block.input as Record<string, string>)?.subagent_type || "agent";
              writeEvent(messageId, "status", { text: `Delegating to ${sub}...` });
            } else if (name?.includes("get_element_context")) writeEvent(messageId, "status", { text: "Analyzing element..." });
            else if (name?.includes("get_full_page")) writeEvent(messageId, "status", { text: "Reading page..." });
            else if (name?.includes("apply_html_change")) writeEvent(messageId, "status", { text: "Applying changes..." });
            else if (name?.includes("create_page_or_component")) writeEvent(messageId, "status", { text: "Creating..." });
            else if (name === "ToolSearch") writeEvent(messageId, "status", { text: "Loading tools..." });
            else writeEvent(messageId, "status", { text: `${name}...` });
          }
        }
      }

      const anyMsg = msg as Record<string, unknown>;
      if (anyMsg.parent_tool_use_id && msg.type === "assistant") {
        const content = (msg as { message?: { content?: { type: string; name?: string }[] } }).message?.content;
        if (content) {
          for (const block of content) {
            if (block.type === "tool_use") {
              if (block.name?.includes("apply_html_change")) writeEvent(messageId, "status", { text: "Applying..." });
              else if (block.name?.includes("create_page")) writeEvent(messageId, "status", { text: "Creating..." });
              else if (block.name?.includes("get_element")) writeEvent(messageId, "status", { text: "Analyzing..." });
            }
          }
        }
      }

      if ("result" in msg && typeof msg.result === "string") resultText = msg.result;
    }

    if (newSessionId) {
      db.prepare(
        "UPDATE chat_sessions SET agent_session_id = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(newSessionId, session.id);
    }

    if (ac.signal.aborted) {
      const reason = "Cancelled by user";
      writeEvent(messageId, "cancelled", { reason });
      db.prepare(
        `UPDATE chat_messages SET status='cancelled', content=?, error_text=?,
         completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
      ).run(resultText || "Cancelled.", reason, messageId);
    } else {
      const reply = resultText || "Done.";
      writeEvent(messageId, "done", { reply, html: appliedHtml, createdPageId, sessionId: newSessionId });
      db.prepare(
        `UPDATE chat_messages SET status='done', content=?, applied_html=?, created_page_id=?,
         completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
      ).run(reply, appliedHtml, createdPageId, messageId);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Agent request failed";
    if (newSessionId) {
      db.prepare(
        "UPDATE chat_sessions SET agent_session_id = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(newSessionId, session.id);
    }
    if (ac.signal.aborted) {
      const reason = "Cancelled by user";
      writeEvent(messageId, "cancelled", { reason });
      db.prepare(
        `UPDATE chat_messages SET status='cancelled', content=?, error_text=?,
         completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
      ).run(resultText || "Cancelled.", reason, messageId);
    } else if (appliedHtml || resultText || createdPageId) {
      console.error(`[worker] job ${messageId} error (partial):`, errMsg);
      writeEvent(messageId, "done", {
        reply: resultText || "Done (with errors).",
        html: appliedHtml,
        createdPageId,
        sessionId: newSessionId,
      });
      db.prepare(
        `UPDATE chat_messages SET status='done', content=?, applied_html=?, created_page_id=?,
         completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
      ).run(resultText || "Done (with errors).", appliedHtml, createdPageId, messageId);
    } else {
      console.error(`[worker] job ${messageId} error:`, errMsg);
      writeEvent(messageId, "error", { error: errMsg });
      db.prepare(
        `UPDATE chat_messages SET status='error', error_text=?,
         completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
      ).run(errMsg, messageId);
    }
  } finally {
    clearInterval(cancelPoller);
  }
}

// --- Claim loop ---
function tick() {
  if (shuttingDown) return;
  const slots = CONCURRENCY - inFlight.size;
  if (slots <= 0) return;

  const candidates = db
    .prepare(
      `SELECT id FROM chat_messages m
       WHERE m.status = 'pending' AND m.role = 'assistant'
         AND NOT EXISTS (
           SELECT 1 FROM chat_messages m2
           WHERE m2.chat_session_id = m.chat_session_id
             AND m2.status = 'running'
         )
       ORDER BY m.created_at
       LIMIT ?`
    )
    .all(slots) as { id: string }[];

  for (const { id } of candidates) {
    if (shuttingDown || inFlight.size >= CONCURRENCY) break;
    const res = db
      .prepare(
        `UPDATE chat_messages SET status='running', claimed_at=datetime('now'), updated_at=datetime('now')
         WHERE id=? AND status='pending'`
      )
      .run(id);
    if (res.changes !== 1) continue;
    const ac = new AbortController();
    inFlight.set(id, ac);
    runJob(id, ac).finally(() => inFlight.delete(id));
  }
}

function startShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] received ${signal}, draining ${inFlight.size} job(s)...`);
  const deadline = Date.now() + 30_000;
  const wait = setInterval(() => {
    if (inFlight.size === 0) {
      clearInterval(wait);
      console.log("[worker] drained, exiting");
      process.exit(0);
    } else if (Date.now() > deadline) {
      clearInterval(wait);
      console.log(`[worker] drain timeout, aborting ${inFlight.size} job(s)`);
      for (const ac of inFlight.values()) ac.abort();
      setTimeout(() => process.exit(0), 2000).unref();
    }
  }, 500);
}

process.on("SIGTERM", () => startShutdown("SIGTERM"));
process.on("SIGINT", () => startShutdown("SIGINT"));

recoverOrphans();
console.log(`[worker] starting, concurrency=${CONCURRENCY}`);
setInterval(tick, POLL_MS);
tick();
