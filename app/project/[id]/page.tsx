"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useToast } from "@/app/components/toast";

interface Page {
  id: string;
  project_id: string;
  url: string;
  title: string;
  type?: string;
  html?: string;
  extracted_css?: string;
  canvas_x?: number;
  canvas_y?: number;
  created_at: string;
}

interface Project { id: string; name: string }
interface HistoryEntry { pageId: string; html: string; label: string }
interface ShareLink {
  id: string; token: string; project_id: string | null;
  page_id: string | null; label: string | null;
  expires_at: string | null; created_at: string;
}
interface Annotation {
  id: string; page_id: string; user_id: string; user_name: string;
  x_pct: number; y_pct: number; content: string; resolved: number; created_at: string;
}
interface Version { id: string; page_id: string; label: string; created_at: string }

// Store loaded HTML per page so we don't re-fetch constantly
interface PageData {
  html: string;
  extractedCss: string;
}

const PAGE_W = 1280;
const PAGE_H = 900;

function formatContext(ctx: { computedStyles?: Record<string, string>; parentChain?: { tag: string; classes: string[]; display: string; flex?: string }[]; siblings?: { tag: string; classes: string[]; selected: boolean }[] }): string {
  const parts: string[] = [];
  if (ctx.computedStyles) {
    parts.push("Styles: " + Object.entries(ctx.computedStyles).map(([k, v]) => `${k}: ${v}`).join("; "));
  }
  if (ctx.parentChain?.length) {
    parts.push("Parents: " + ctx.parentChain.map((p) => `${p.tag}${p.classes.length ? "." + p.classes.join(".") : ""}[${p.display}${p.flex ? "," + p.flex : ""}]`).join(" > "));
  }
  if (ctx.siblings?.length) {
    parts.push("Siblings: " + ctx.siblings.map((s) => `${s.selected ? "**" : ""}${s.tag}${s.classes.length ? "." + s.classes[0] : ""}${s.selected ? "** (this)" : ""}`).join(", "));
  }
  return parts.join("\n");
}

export default function ProjectPage() {
  const { id: projectId } = useParams<{ id: string }>();
  const router = useRouter();
  const { toast } = useToast();

  const [project, setProject] = useState<Project | null>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [pageData, setPageData] = useState<Record<string, PageData>>({});
  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({});

  // Which page is "active" (clicked on)
  const [activePageId, setActivePageId] = useState<string | null>(null);

  // Canvas pan/zoom
  const [zoom, setZoom] = useState(0.4);
  const [offset, setOffset] = useState({ x: 60, y: 60 });
  const panning = useRef(false);
  const [isPanning, setIsPanning] = useState(false);
  const lastMouse = useRef({ x: 0, y: 0 });

  // Dragging page frames
  const dragging = useRef<string | null>(null);
  const dragStart = useRef({ x: 0, y: 0, nx: 0, ny: 0 });

  // Element selection
  const [selecting, setSelecting] = useState(false);
  const [selectedSelector, setSelectedSelector] = useState<string | null>(null);
  const [selectedHtml, setSelectedHtml] = useState<string>("");
  const [selectedContext, setSelectedContext] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [aiStatus, setAiStatus] = useState("");

  // Chat — project-level, persists across page/element switches
  type ChatMsg = {
    id?: string;
    role: "user" | "assistant" | "context";
    content: string;
    status?: "pending" | "running" | "done" | "error" | "cancelled";
    applied_html?: string | null;
    created_page_id?: string | null;
  };
  type StreamCtx = { messageId: string; pageId: string | null; selector: string | null; userMsg: string };
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([]);
  const [chatId, setChatId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return sessionStorage.getItem(`redline:chat:${projectId}`);
  });
  const [streamCtx, setStreamCtx] = useState<StreamCtx | null>(null);
  const [chatList, setChatList] = useState<{ id: string; title: string; agent_session_id: string | null; updated_at: string }[]>([]);
  const [showChatList, setShowChatList] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Derived: there's an active in-flight assistant message iff the last one is not terminal.
  const lastAssistant = [...chatMessages].reverse().find((m) => m.role === "assistant");
  const aiLoading =
    !!streamCtx ||
    (!!lastAssistant && (lastAssistant.status === "pending" || lastAssistant.status === "running"));
  const activeMessageId = aiLoading ? (streamCtx?.messageId ?? lastAssistant?.id ?? null) : null;

  // @ mentions
  const [showMentions, setShowMentions] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionIdx, setMentionIdx] = useState(0);
  const mentionedPageIds = useRef<Set<string>>(new Set());
  const promptRef = useRef<HTMLTextAreaElement>(null);

  // Sidebar
  const [sidebarTab, setSidebarTab] = useState<"chat" | "css" | "annotations" | "versions">("chat");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);

  // Annotations (for active page)
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [annotating, setAnnotating] = useState(false);
  const [newComment, setNewComment] = useState("");
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null);

  // Versions (for active page)
  const [versions, setVersions] = useState<Version[]>([]);
  const [restoringVersion, setRestoringVersion] = useState(false);

  // CSS editor
  const [cssEditorValue, setCssEditorValue] = useState("");
  const [pageCss, setPageCss] = useState("");

  // History — stores per-page snapshots
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const MAX_HISTORY = 30;

  // Share
  const [showShare, setShowShare] = useState(false);
  const [shareTarget, setShareTarget] = useState<"project" | "page">("project");
  const [shareLabel, setShareLabel] = useState("");
  const [shareExpiry, setShareExpiry] = useState("");
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [shareCreating, setShareCreating] = useState(false);

  // ---- Data loading ----
  const fetchedPages = useRef(new Set<string>());

  const loadProject = useCallback(() => {
    fetch(`/api/projects/${projectId}`)
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then(setProject)
      .catch(() => router.push("/"));
  }, [projectId, router]);

  const loadPages = useCallback(() => {
    fetch(`/api/pages?projectId=${projectId}`)
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then((p: Page[]) => {
        setPages(p);
        // Fetch HTML for new pages immediately (not in an effect chain)
        for (const page of p) {
          if (fetchedPages.current.has(page.id)) continue;
          fetchedPages.current.add(page.id);
          fetch(`/api/pages/${page.id}`)
            .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
            .then((d: { html: string; extracted_css?: string }) => {
              setPageData((prev) => ({
                ...prev,
                [page.id]: { html: d.html, extractedCss: d.extracted_css || "" },
              }));
            })
            .catch(() => { fetchedPages.current.delete(page.id); });
        }
      })
      .catch(() => toast("Failed to load pages", "error"));
  }, [projectId, toast]);

  const loadChatList = useCallback(() => {
    fetch(`/api/chats?projectId=${projectId}`).then((r) => r.json()).then((d) => Array.isArray(d) ? setChatList(d) : null).catch(() => {});
  }, [projectId]);

  const loadChatMessages = useCallback(async (id: string): Promise<ChatMsg[]> => {
    try {
      const r = await fetch(`/api/chats/${id}/messages`);
      if (!r.ok) return [];
      const rows = (await r.json()) as Array<{
        id: string;
        role: string;
        content: string;
        status: string;
        error_text: string | null;
        applied_html: string | null;
        created_page_id: string | null;
      }>;
      return rows.map((r) => ({
        id: r.id,
        role: r.role as ChatMsg["role"],
        content: r.role === "assistant" && r.status === "error" ? `Error: ${r.error_text || "failed"}` : r.content,
        status: r.status as ChatMsg["status"],
        applied_html: r.applied_html,
        created_page_id: r.created_page_id,
      }));
    } catch {
      return [];
    }
  }, []);

  const startNewChat = async () => {
    const res = await fetch("/api/chats", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, title: `Chat ${new Date().toLocaleString()}` }),
    });
    const data = await res.json();
    setChatId(data.id);
    setShowChatList(false);
    loadChatList();
  };

  const switchChat = (chat: { id: string }) => {
    setChatId(chat.id);
    setShowChatList(false);
  };

  useEffect(() => {
    loadProject();
    loadPages();
    loadChatList();
  }, [loadProject, loadPages, loadChatList]);

  // Persist chatId so refresh lands on the same chat.
  useEffect(() => {
    if (typeof window === "undefined" || !projectId) return;
    if (chatId) sessionStorage.setItem(`redline:chat:${projectId}`, chatId);
    else sessionStorage.removeItem(`redline:chat:${projectId}`);
  }, [chatId, projectId]);

  // Capture latest page/selector context for a resumed stream without re-firing this effect on every selection change.
  const resumeCtxRef = useRef<{ pageId: string | null; selector: string | null }>({ pageId: null, selector: null });
  resumeCtxRef.current = { pageId: activePageId || null, selector: selectedSelector || null };

  // Load chat history when chatId changes. If the last assistant message is still in-flight,
  // attach the stream by setting streamCtx — the subscription effect handles the rest.
  useEffect(() => {
    if (!chatId) {
      setChatMessages([]);
      setStreamCtx(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const msgs = await loadChatMessages(chatId);
      if (cancelled) return;
      setChatMessages(msgs);
      const last = msgs[msgs.length - 1];
      if (last?.role === "assistant" && last.id && (last.status === "pending" || last.status === "running")) {
        const prior = msgs[msgs.length - 2];
        setStreamCtx({
          messageId: last.id,
          pageId: resumeCtxRef.current.pageId,
          selector: resumeCtxRef.current.selector,
          userMsg: prior?.content || "",
        });
      } else {
        setStreamCtx(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chatId, loadChatMessages]);

  // Track which blob URLs we've written per page, so we only update the changed one
  const blobVersions = useRef<Record<string, string>>({});

  // Write blob URL into iframe only for pages whose HTML actually changed
  const selectingRef = useRef(false);
  selectingRef.current = selecting;
  const annotatingRef = useRef(false);
  annotatingRef.current = annotating;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const activePageRef = useRef(activePageId);
  activePageRef.current = activePageId;

  useEffect(() => {
    for (const page of pages) {
      const data = pageData[page.id];
      const iframe = iframeRefs.current[page.id];
      if (!data || !iframe) continue;
      if (blobVersions.current[page.id] === data.html) continue;
      blobVersions.current[page.id] = data.html;
      const oldUrl = iframe.src;
      const blob = new Blob([data.html], { type: "text/html" });
      iframe.src = URL.createObjectURL(blob);
      if (oldUrl?.startsWith("blob:")) URL.revokeObjectURL(oldUrl);
      // Re-inject scripts/pins after iframe reloads (Bugs D, E)
      const pageId = page.id;
      iframe.onload = () => {
        if (activePageRef.current !== pageId) return;
        if (selectingRef.current) injectSelector(pageId);
        // Re-render annotation pins
        const doc = iframe.contentDocument;
        if (doc?.body) {
          annotationsRef.current.filter((a) => !a.resolved).forEach((a, i) => {
            const pin = doc.createElement("div");
            pin.className = "__redline_pin";
            pin.style.cssText = `position:absolute;left:${a.x_pct}%;top:${a.y_pct}%;width:24px;height:24px;background:#ef4444;border:2px solid #fff;border-radius:50%;color:#fff;font-size:11px;font-weight:bold;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:99999;transform:translate(-50%,-50%);box-shadow:0 2px 8px rgba(0,0,0,.3);`;
            pin.textContent = String(i + 1);
            pin.title = `${a.user_name}: ${a.content}`;
            doc.body.appendChild(pin);
          });
        }
      };
    }
  }, [pageData, pages]); // eslint-disable-line react-hooks/exhaustive-deps — injectSelector and ref-mirrors (selectingRef, annotatingRef, etc.) are stable refs, not reactive deps

  // Cleanup blob URLs on unmount only
  useEffect(() => {
    return () => {
      for (const pid of Object.keys(blobVersions.current)) {
        const f = iframeRefs.current[pid];
        if (f?.src?.startsWith("blob:")) URL.revokeObjectURL(f.src);
      }
    };
  }, []);

  // Fetch annotations + versions for a page (called from event handlers, not effects)
  const fetchPageMeta = (pageId: string) => {
    fetch(`/api/annotations?pageId=${pageId}`)
      .then((r) => r.json())
      .then((d) => Array.isArray(d) ? setAnnotations(d) : null)
      .catch(() => {});
    fetch(`/api/versions?pageId=${pageId}`)
      .then((r) => r.json())
      .then((d) => Array.isArray(d) ? setVersions(d) : null)
      .catch(() => {});
  };

  // Whether the active iframe should receive pointer events (selection or annotation mode)
  const iframeInteractive = (selecting || annotating) && !!activePageId;

  // ---- Canvas handlers ----
  // Wheel + touch handlers for canvas pan/zoom
  const canvasWheelRef = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number; dist: number; zoom: number }>({ x: 0, y: 0, dist: 0, zoom: 0.4 });

  useEffect(() => {
    const el = canvasWheelRef.current;
    if (!el) return;

    // Wheel: trackpad two-finger scroll = pan, pinch = zoom
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const delta = e.deltaY > 0 ? 0.95 : 1.05;
        setZoom((z) => Math.min(2, Math.max(0.05, z * delta)));
      } else {
        setOffset((o) => ({ x: o.x - e.deltaX, y: o.y - e.deltaY }));
      }
    };

    // Touch: single finger = pan, two fingers = pinch zoom
    const getTouchDist = (touches: TouchList) => {
      if (touches.length < 2) return 0;
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.sqrt(dx * dx + dy * dy);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, dist: 0, zoom: 0 };
      } else if (e.touches.length === 2) {
        e.preventDefault();
        touchStart.current = {
          x: (e.touches[0].clientX + e.touches[1].clientX) / 2,
          y: (e.touches[0].clientY + e.touches[1].clientY) / 2,
          dist: getTouchDist(e.touches),
          zoom: zoomRef.current,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        e.preventDefault();
        const dx = e.touches[0].clientX - touchStart.current.x;
        const dy = e.touches[0].clientY - touchStart.current.y;
        touchStart.current.x = e.touches[0].clientX;
        touchStart.current.y = e.touches[0].clientY;
        setOffset((o) => ({ x: o.x + dx, y: o.y + dy }));
      } else if (e.touches.length === 2) {
        e.preventDefault();
        const newDist = getTouchDist(e.touches);
        if (touchStart.current.dist > 0) {
          const scale = newDist / touchStart.current.dist;
          setZoom(Math.min(2, Math.max(0.05, touchStart.current.zoom * scale)));
        }
        const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const dx = cx - touchStart.current.x;
        const dy = cy - touchStart.current.y;
        touchStart.current.x = cx;
        touchStart.current.y = cy;
        setOffset((o) => ({ x: o.x + dx, y: o.y + dy }));
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
    };
  }, []); // stable — uses refs for mutable zoom value

  // Refs for stable document-level listeners (Bug A: avoid stale zoom closure)
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (panning.current) {
        const dx = e.clientX - lastMouse.current.x;
        const dy = e.clientY - lastMouse.current.y;
        setOffset((o) => ({ x: o.x + dx, y: o.y + dy }));
        lastMouse.current = { x: e.clientX, y: e.clientY };
      }
      if (dragging.current) {
        const dx = (e.clientX - dragStart.current.x) / zoomRef.current;
        const dy = (e.clientY - dragStart.current.y) / zoomRef.current;
        setPages((prev) =>
          prev.map((p) =>
            p.id === dragging.current
              ? { ...p, canvas_x: dragStart.current.nx + dx, canvas_y: dragStart.current.ny + dy }
              : p
          )
        );
      }
    };
    const onUp = () => {
      panning.current = false;
      setIsPanning(false);
      if (dragging.current) {
        const id = dragging.current;
        dragging.current = null;
        // Bug B: read from ref instead of state updater side-effect
        const page = pagesRef.current.find((p) => p.id === id);
        if (page) {
          fetch(`/api/pages/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ canvasX: page.canvas_x, canvasY: page.canvas_y }),
          }).catch(() => {});
        }
      }
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
  }, []); // register once — uses refs for mutable values

  const onCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-toolbar]")) return;
    panning.current = true;
    setIsPanning(true);
    lastMouse.current = { x: e.clientX, y: e.clientY };
  };

  const onFrameTitleMouseDown = (e: React.MouseEvent, pageId: string) => {
    e.stopPropagation(); // Don't start canvas panning
    if (e.button !== 0) return;
    const page = pages.find((p) => p.id === pageId);
    if (!page) return;
    dragging.current = pageId;
    dragStart.current = {
      x: e.clientX, y: e.clientY,
      nx: page.canvas_x || 0, ny: page.canvas_y || 0,
    };
  };

  const onFrameOverlayClick = (e: React.MouseEvent, pageId: string) => {
    e.stopPropagation(); // Don't start canvas panning
    activateFrame(pageId);
  };

  const activateFrame = (pageId: string) => {
    const prevPageId = activePageId;
    setActivePageId(pageId);
    setSidebarOpen(true);
    setSelecting(false);
    setAnnotating(false);
    setPendingPin(null);
    setSelectedSelector(null);
    setSelectedHtml("");
    // Fetch this page's annotations/versions (event handler, not effect)
    fetchPageMeta(pageId);
    // Set CSS editor to this page's CSS
    const data = pageData[pageId];
    if (data) {
      setCssEditorValue(data.extractedCss);
      setPageCss(data.extractedCss);
    }
    if (prevPageId && prevPageId !== pageId) {
      const pageName = pages.find((p) => p.id === pageId)?.title || "Untitled";
      setChatMessages((prev) => [...prev, { role: "context" as const, content: `Switched to "${pageName}"` }]);
    }
  };

  // ---- Element selection ----
  const SELECTOR_SCRIPT = `(function(){
    if(window.__redline_active)return;window.__redline_active=true;
    let last=null;
    function sel(el){if(el.id)return'#'+CSS.escape(el.id);const p=[];while(el&&el.nodeType===1){let s=el.tagName.toLowerCase();if(el.id){p.unshift('#'+CSS.escape(el.id));break}if(el.className&&typeof el.className==='string'){const c=el.className.trim().split(/\\s+/).filter(c=>!c.startsWith('__redline'));if(c.length)s+='.'+c.map(c=>CSS.escape(c)).join('.')}const pr=el.parentElement;if(pr){const si=Array.from(pr.children).filter(c=>c.tagName===el.tagName);if(si.length>1)s+=':nth-of-type('+(si.indexOf(el)+1)+')'}p.unshift(s);el=el.parentElement}return p.join(' > ')}
    function hi(el){if(last)last.style.outline='';if(el){el.style.outline='2px solid #ef4444';last=el}}
    function extractContext(el){
      var cs=window.getComputedStyle(el);
      var props=['color','background-color','background','font-family','font-size','font-weight','line-height','padding','margin','display','flex-direction','align-items','justify-content','gap','grid-template-columns','border','border-radius','width','height','max-width','position','box-shadow','text-align','opacity','overflow'];
      var styles={};
      for(var i=0;i<props.length;i++){var v=cs.getPropertyValue(props[i]);if(v&&v!=='none'&&v!=='normal'&&v!=='0px'&&v!=='auto'&&v!=='static'&&v!=='visible'&&v!=='1'&&v!=='start')styles[props[i]]=v}
      var chain=[];
      var node=el.parentElement;
      while(node&&node!==document.body&&chain.length<5){var ncs=window.getComputedStyle(node);chain.push({tag:node.tagName.toLowerCase(),classes:(node.className||'').split(/\\s+/).filter(Boolean).slice(0,4),display:ncs.display,flex:ncs.flexDirection!=='row'?ncs.flexDirection:undefined});node=node.parentElement}
      var sibs=[];
      var parent=el.parentElement;
      if(parent){var ch=Array.from(parent.children).slice(0,10);for(var j=0;j<ch.length;j++){sibs.push({tag:ch[j].tagName.toLowerCase(),classes:(ch[j].className||'').split(/\\s+/).filter(Boolean).slice(0,3),selected:ch[j]===el})}}
      return{computedStyles:styles,parentChain:chain,siblings:sibs}
    }
    document.addEventListener('mouseover',function(e){hi(e.target)},true);
    document.addEventListener('click',function(e){e.preventDefault();e.stopPropagation();hi(null);var ctx=extractContext(e.target);window.parent.postMessage({type:'__redline_select',selector:sel(e.target),html:e.target.outerHTML,context:ctx},'*')},true);
  })();`;

  const injectSelector = (pageId: string) => {
    const iframe = iframeRefs.current[pageId];
    if (!iframe?.contentDocument?.body) return;
    const doc = iframe.contentDocument;
    const old = doc.getElementById("__redline_selector");
    if (old) old.remove();
    // Bug J: reset guard so re-injection works
    try { // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (iframe.contentWindow as any).__redline_active = false;
    } catch { /* cross-origin */ }
    const script = doc.createElement("script");
    script.id = "__redline_selector";
    script.textContent = SELECTOR_SCRIPT;
    doc.body.appendChild(script);
  };

  // When selecting becomes true, inject on next frame (after overlay unmounts)
  const needsInject = useRef(false);
  const enterSelectionMode = () => {
    if (!activePageId) return;
    setSelecting(true);
    setAnnotating(false);
    needsInject.current = true;
  };

  useEffect(() => {
    if (selecting && needsInject.current && activePageId) {
      needsInject.current = false;
      // Small delay to ensure React has removed the overlay
      requestAnimationFrame(() => injectSelector(activePageId));
    }
  }, [selecting, activePageId]); // eslint-disable-line react-hooks/exhaustive-deps — injectSelector only reads refs, stable across renders

  const selectEntirePage = () => {
    if (!activePageId) return;
    const iframe = iframeRefs.current[activePageId];
    if (!iframe?.contentDocument) return;
    setSelectedSelector("body");
    setSelectedHtml(iframe.contentDocument.body.innerHTML.slice(0, 3000));
    setChatMessages((prev) => [...prev, { role: "context" as const, content: `Selected entire page` }]);
    setSidebarTab("chat");
    setSidebarOpen(true);
  };

  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (e.data?.type === "__redline_select") {
        setSelectedSelector(e.data.selector);
        setSelectedHtml(e.data.html);
        setSelectedContext(e.data.context ? formatContext(e.data.context) : "");
        setChatMessages((prev) => [...prev, { role: "context" as const, content: `Selected: ${e.data.selector}` }]);
        setSelecting(false);
        setSidebarTab("chat");
        setSidebarOpen(true);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  // ---- Annotation click in active iframe ----
  useEffect(() => {
    if (!annotating || !activePageId) return;
    const iframe = iframeRefs.current[activePageId];
    if (!iframe?.contentDocument) return;
    const doc = iframe.contentDocument;
    doc.body.style.cursor = "crosshair";
    const handler = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setPendingPin({
        x: (e.pageX / doc.documentElement.scrollWidth) * 100,
        y: (e.pageY / doc.documentElement.scrollHeight) * 100,
      });
      setAnnotating(false);
      setSidebarTab("annotations");
      setSidebarOpen(true);
    };
    doc.addEventListener("click", handler, true);
    return () => { doc.removeEventListener("click", handler, true); doc.body.style.cursor = ""; };
  }, [annotating, activePageId]);

  // ---- Render annotation pins in active iframe ----
  useEffect(() => {
    if (!activePageId) return;
    const iframe = iframeRefs.current[activePageId];
    if (!iframe?.contentDocument?.body) return;
    const doc = iframe.contentDocument;
    doc.querySelectorAll(".__redline_pin").forEach((el) => el.remove());
    annotations.filter((a) => !a.resolved).forEach((a, i) => {
      const pin = doc.createElement("div");
      pin.className = "__redline_pin";
      pin.style.cssText = `position:absolute;left:${a.x_pct}%;top:${a.y_pct}%;width:24px;height:24px;background:#ef4444;border:2px solid #fff;border-radius:50%;color:#fff;font-size:11px;font-weight:bold;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:99999;transform:translate(-50%,-50%);box-shadow:0 2px 8px rgba(0,0,0,.3);`;
      pin.textContent = String(i + 1);
      pin.title = `${a.user_name}: ${a.content}`;
      doc.body.appendChild(pin);
    });
  }, [annotations, activePageId]);

  const scrollChat = () => requestAnimationFrame(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth" }));

  // ---- AI edit ----
  const getActiveHtml = () => pageData[activePageId || ""]?.html || "";

  const insertMention = (page: Page) => {
    const ta = promptRef.current;
    if (!ta) return;
    // Find the @ position before cursor
    const before = prompt.slice(0, ta.selectionStart);
    const atIdx = before.lastIndexOf("@");
    if (atIdx === -1) return;
    const after = prompt.slice(ta.selectionStart);
    const newText = before.slice(0, atIdx) + `@${page.title} ` + after;
    setPrompt(newText);
    mentionedPageIds.current.add(page.id);
    setShowMentions(false);
    setMentionQuery("");
    // Focus back on textarea
    requestAnimationFrame(() => {
      ta.focus();
      const pos = atIdx + page.title.length + 2;
      ta.setSelectionRange(pos, pos);
    });
  };

  const handlePromptChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setPrompt(val);
    // Detect @ mentions — show dropdown when cursor is after @ with optional filter text
    const pos = e.target.selectionStart;
    const before = val.slice(0, pos);
    const atMatch = before.match(/@([^\s@]*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1].toLowerCase());
      setShowMentions(true);
      setMentionIdx(0);
      return;
    }
    setShowMentions(false);
  };

  const getMentionFiltered = () => pages.filter((p) => p.title.toLowerCase().includes(mentionQuery));

  const handlePromptKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showMentions) {
      const filtered = getMentionFiltered();
      if (e.key === "ArrowDown") { e.preventDefault(); setMentionIdx((i) => Math.min(i + 1, filtered.length - 1)); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setMentionIdx((i) => Math.max(i - 1, 0)); return; }
      if (e.key === "Tab" && filtered.length > 0) { e.preventDefault(); insertMention(filtered[mentionIdx] || filtered[0]); return; }
      if (e.key === "Enter" && filtered.length > 0) { e.preventDefault(); insertMention(filtered[mentionIdx] || filtered[0]); return; }
      if (e.key === "Escape") { e.preventDefault(); setShowMentions(false); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !showMentions) { e.preventDefault(); submitAiEdit(); }
  };

  // Keep a fresh ref of the HTML-apply logic so the subscription effect can read
  // latest values without re-subscribing when unrelated state changes.
  const applyAgentResultRef = useRef<(ctx: StreamCtx, data: { html: string | null; createdPageId: string | null }) => Promise<void>>(async () => {});
  applyAgentResultRef.current = async (ctx, data) => {
    if (data.html && ctx.pageId && ctx.selector) {
      const beforeHtml = blobVersions.current[ctx.pageId] || pageData[ctx.pageId]?.html || "";
      if (beforeHtml) {
        await saveVersion(`Before: ${ctx.userMsg.slice(0, 40)}`, beforeHtml);
        setHistory((prev) =>
          [...prev, { pageId: ctx.pageId!, html: beforeHtml, label: ctx.userMsg }].slice(-MAX_HISTORY)
        );
        const iframe = iframeRefs.current[ctx.pageId];
        if (iframe?.contentDocument) {
          if (ctx.selector === "body") iframe.contentDocument.body.innerHTML = data.html;
          else {
            const el = iframe.contentDocument.querySelector(ctx.selector);
            if (el) el.outerHTML = data.html;
          }
          const newHtml = "<!DOCTYPE html>" + iframe.contentDocument.documentElement.outerHTML;
          setPageData((prev) => ({ ...prev, [ctx.pageId!]: { ...prev[ctx.pageId!], html: newHtml } }));
          blobVersions.current[ctx.pageId] = newHtml;
          if (ctx.pageId === activePageId) setSelectedHtml(data.html);
          fetch(`/api/pages/${ctx.pageId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ html: newHtml }),
          }).catch(() => {});
          await saveVersion(`AI: ${ctx.userMsg.slice(0, 50)}`, newHtml);
        }
      }
    }
    if (data.createdPageId) {
      loadPages();
      toast("Created on canvas", "success");
    }
  };

  // Declarative EventSource subscription — driven entirely by streamCtx.
  // Setting streamCtx opens the stream; clearing it (via a terminal event or unmount) closes it.
  useEffect(() => {
    if (!streamCtx) return;
    const { messageId } = streamCtx;
    const es = new EventSource(`/api/ai/chat/events?messageId=${encodeURIComponent(messageId)}`);

    const onStatus = (ev: MessageEvent) => {
      try {
        setAiStatus(JSON.parse(ev.data).text || "");
        scrollChat();
      } catch {}
    };
    const onDone = async (ev: MessageEvent) => {
      let data: { reply: string; html: string | null; createdPageId: string | null };
      try { data = JSON.parse(ev.data); } catch { setStreamCtx(null); return; }
      const reply = data.reply || "Done.";
      setChatMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...m, content: reply, status: "done", applied_html: data.html, created_page_id: data.createdPageId }
            : m
        )
      );
      scrollChat();
      await applyAgentResultRef.current(streamCtx, data);
      setStreamCtx(null);
    };
    const onCancelled = (ev: MessageEvent) => {
      try {
        const d = JSON.parse(ev.data);
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === messageId ? { ...m, content: d.reason || "Cancelled.", status: "cancelled" } : m
          )
        );
      } catch {}
      setStreamCtx(null);
    };
    const onError = (ev: MessageEvent) => {
      // EventSource dispatches 'error' for both server-sent 'event: error' frames and transport errors.
      // Only the server-sent ones carry data — transport errors leave ev.data empty, and we let
      // EventSource's built-in auto-reconnect handle those.
      if (!ev.data) return;
      try {
        const d = JSON.parse(ev.data);
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === messageId ? { ...m, content: `Error: ${d.error}`, status: "error" } : m
          )
        );
      } catch {}
      setStreamCtx(null);
    };

    es.addEventListener("status", onStatus);
    es.addEventListener("done", onDone);
    es.addEventListener("cancelled", onCancelled);
    es.addEventListener("error", onError);

    return () => {
      es.removeEventListener("status", onStatus);
      es.removeEventListener("done", onDone);
      es.removeEventListener("cancelled", onCancelled);
      es.removeEventListener("error", onError);
      es.close();
      setAiStatus("");
    };
  }, [streamCtx]);

  const submitAiEdit = async () => {
    if (!prompt.trim() || aiLoading) return;
    const userMsg = prompt.trim();
    const referencedIds = Array.from(mentionedPageIds.current);
    const submitPageId = activePageId || null;
    const submitSelector = selectedSelector || null;

    // Optimistic: reserve slots in the chat so the loading state is derivable from chatMessages
    // and the spinner shows immediately, not only after the POST returns.
    const tempUserId = `tmp-u-${Math.random().toString(36).slice(2)}`;
    const tempAssistantId = `tmp-a-${Math.random().toString(36).slice(2)}`;
    setChatMessages((prev) => [
      ...prev,
      { id: tempUserId, role: "user", content: userMsg, status: "done" },
      { id: tempAssistantId, role: "assistant", content: "", status: "pending" },
    ]);
    setPrompt("");
    mentionedPageIds.current.clear();
    setShowMentions(false);
    setAiStatus("Queued...");
    scrollChat();

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          pageId: submitPageId || undefined,
          selector: submitSelector || undefined,
          elementHtml: selectedHtml || undefined,
          elementContext: selectedContext || undefined,
          message: userMsg,
          chatId,
          mentionedPageIds: referencedIds.length > 0 ? referencedIds : undefined,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Request failed" }));
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? { ...m, content: `Error: ${err.error}`, status: "error" }
              : m
          )
        );
        setAiStatus("");
        return;
      }

      const data = (await res.json()) as {
        chatId: string;
        userMessage: { id: string; role: "user"; content: string; status: "done" };
        assistantMessage: { id: string; role: "assistant"; content: string; status: "pending" };
      };

      if (!chatId) {
        setChatId(data.chatId);
        loadChatList();
      }
      // Swap temp IDs for real ones from the server so the stream events can target them.
      setChatMessages((prev) =>
        prev.map((m) => {
          if (m.id === tempUserId) return { ...m, id: data.userMessage.id };
          if (m.id === tempAssistantId) return { ...m, id: data.assistantMessage.id };
          return m;
        })
      );
      setStreamCtx({
        messageId: data.assistantMessage.id,
        pageId: submitPageId,
        selector: submitSelector,
        userMsg,
      });
    } catch {
      setChatMessages((prev) =>
        prev.map((m) =>
          m.id === tempAssistantId
            ? { ...m, content: "Error: Connection lost. Try again.", status: "error" }
            : m
        )
      );
      setAiStatus("");
    }
  };

  const cancelActiveMessage = useCallback(async () => {
    if (!activeMessageId) return;
    try {
      await fetch(`/api/ai/chat/cancel?messageId=${encodeURIComponent(activeMessageId)}`, { method: "POST" });
    } catch {}
  }, [activeMessageId]);

  const undo = () => {
    // Find latest undo for active page
    const idx = [...history].reverse().findIndex((h) => h.pageId === activePageId);
    if (idx === -1 || !activePageId) return;
    const realIdx = history.length - 1 - idx;
    const entry = history[realIdx];
    setHistory((h) => h.filter((_, i) => i !== realIdx));
    setPageData((prev) => ({ ...prev, [activePageId]: { ...prev[activePageId], html: entry.html } }));
    fetch(`/api/pages/${activePageId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html: entry.html }),
    }).catch(() => toast("Failed to save undo", "error"));
  };

  // Keyboard shortcuts
  const undoRef = useRef<() => void>(() => {});
  undoRef.current = undo;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "z" && !e.shiftKey) { e.preventDefault(); undoRef.current(); }
      if (e.key === "Escape") { setSelecting(false); setAnnotating(false); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const exportHtml = () => {
    if (!activePageId) return;
    const data = pageData[activePageId];
    if (!data) return;
    const page = pages.find((p) => p.id === activePageId);
    const blob = new Blob([data.html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${page?.title || "page"}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const applyCssEdit = () => {
    if (!activePageId) return;
    const iframe = iframeRefs.current[activePageId];
    if (!iframe?.contentDocument) return;
    setHistory((prev) => [...prev, { pageId: activePageId, html: getActiveHtml(), label: "CSS edit" }].slice(-MAX_HISTORY));
    const doc = iframe.contentDocument;
    let styleEl = doc.getElementById("__redline_css_edit");
    if (!styleEl) { styleEl = doc.createElement("style"); styleEl.id = "__redline_css_edit"; doc.head.appendChild(styleEl); }
    styleEl.textContent = cssEditorValue;
    const newHtml = "<!DOCTYPE html>" + doc.documentElement.outerHTML;
    blobVersions.current[activePageId] = newHtml; // Bug G: skip redundant blob reload
    setPageData((prev) => ({ ...prev, [activePageId]: { ...prev[activePageId], html: newHtml } }));
    setPageCss(cssEditorValue);
    fetch(`/api/pages/${activePageId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ html: newHtml }) }).catch(() => toast("Failed to save CSS changes", "error"));
  };

  // ---- Annotations ----
  const loadAnnotations = () => {
    if (!activePageId) return;
    fetch(`/api/annotations?pageId=${activePageId}`).then((r) => r.json()).then((d) => Array.isArray(d) ? setAnnotations(d) : null).catch(() => toast("Failed to load comments", "error"));
  };

  const submitAnnotation = async () => {
    if (!pendingPin || !newComment.trim() || !activePageId) return;
    try {
      const res = await fetch("/api/annotations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pageId: activePageId, xPct: pendingPin.x, yPct: pendingPin.y, content: newComment.trim() }) });
      if (!res.ok) throw new Error();
      setNewComment(""); setPendingPin(null); loadAnnotations();
    } catch { toast("Failed to save comment", "error"); }
  };

  const resolveAnnotation = async (id: string, resolved: boolean) => {
    try {
      await fetch("/api/annotations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, resolved }) });
      loadAnnotations();
    } catch { toast("Failed to update comment", "error"); }
  };

  const deleteAnnotation = async (id: string) => {
    if (!confirm("Delete this comment?")) return;
    try {
      await fetch(`/api/annotations?id=${id}`, { method: "DELETE" }); loadAnnotations();
    } catch { toast("Failed to delete comment", "error"); }
  };

  // ---- Versions ----
  const loadVersions = () => {
    if (!activePageId) return;
    fetch(`/api/versions?pageId=${activePageId}`).then((r) => r.json()).then((d) => Array.isArray(d) ? setVersions(d) : null).catch(() => {});
  };

  const saveVersion = async (label: string, html?: string) => {
    if (!activePageId) return;
    const h = html ?? pageData[activePageId]?.html;
    if (!h) return;
    try {
      await fetch("/api/versions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pageId: activePageId, html: h, label }) });
      loadVersions();
    } catch {}
  };

  const restoreVersion = async (versionId: string) => {
    if (!activePageId) return;
    const pid = activePageId; // capture to avoid stale closure during async
    setRestoringVersion(true);
    try {
      const res = await fetch(`/api/versions/${versionId}`);
      if (!res.ok) throw new Error();
      const version = await res.json();
      if (version.html) {
        // Save current state to undo history before restoring
        const currentHtml = getActiveHtml();
        if (currentHtml) {
          setHistory((prev) => [...prev, { pageId: pid, html: currentHtml, label: "Before restore" }].slice(-MAX_HISTORY));
        }
        setPageData((prev) => ({ ...prev, [pid]: { ...prev[pid], html: version.html } }));
        await fetch(`/api/pages/${pid}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ html: version.html }) });
        setSelectedSelector(null);
        setSelectedHtml("");
        setSelectedContext("");
        setChatMessages((prev) => [...prev, { role: "context" as const, content: `Restored version: ${version.label || "snapshot"}` }]);
        loadVersions();
        toast("Version restored", "success");
      }
    } catch { toast("Failed to restore version", "error"); }
    setRestoringVersion(false);
  };

  const deletePage = async (pageId: string) => {
    if (!confirm("Delete this page?")) return;
    try {
      await fetch(`/api/pages/${pageId}`, { method: "DELETE" });
      if (activePageId === pageId) setActivePageId(null);
      setPageData((prev) => { const n = { ...prev }; delete n[pageId]; return n; });
      loadPages();
    } catch { toast("Failed to delete page", "error"); }
  };

  // ---- Shares ----
  const loadShares = () => {
    fetch(`/api/shares?projectId=${projectId}`).then((r) => r.json()).then((d) => Array.isArray(d) ? setShares(d) : null).catch(() => {});
  };

  const createShare = async () => {
    setShareCreating(true);
    try {
      const body: Record<string, string | undefined> = { label: shareLabel || undefined, expiresAt: shareExpiry || undefined };
      if (shareTarget === "page" && activePageId) body.pageId = activePageId; else body.projectId = projectId;
      await fetch("/api/shares", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setShareLabel(""); setShareExpiry(""); loadShares();
    } catch { toast("Failed to create share link", "error"); }
    setShareCreating(false);
  };

  const deleteShare = async (token: string) => { if (!confirm("Revoke this share link?")) return; try { await fetch(`/api/shares/${token}`, { method: "DELETE" }); loadShares(); } catch {} };
  const openShareModal = () => { setShowShare(true); loadShares(); };

  const activeUndoCount = history.filter((h) => h.pageId === activePageId).length;

  return (
    <div className="h-screen flex flex-col">
      {/* Header */}
      <header className="flex items-center gap-3 px-4 h-12 border-b border-border/50 bg-surface shrink-0 z-20">
        <Link href="/" className="flex items-center gap-2 shrink-0 hover:opacity-80 transition-opacity">
          <div className="w-[18px] h-[18px] bg-gradient-to-br from-red to-rose-600 rounded-[4px]" />
          <span className="text-[13px] font-semibold tracking-tight">Redline</span>
        </Link>
        <div className="w-px h-3.5 bg-border/60" />
        <span className="text-[13px] text-zinc-400 truncate">{project?.name || "..."}</span>
        {activePageId && (
          <span className="text-[13px] text-zinc-600 truncate">/ {pages.find((p) => p.id === activePageId)?.title}</span>
        )}

        <div className="flex-1" />
        <div className="flex items-center gap-1">
          <button onClick={() => { setSidebarOpen(!sidebarOpen); setSidebarTab("chat"); }}
            className={`text-[12px] font-medium px-3 py-1.5 rounded-lg transition-all ${sidebarOpen ? "bg-red text-white" : "text-zinc-400 hover:text-zinc-200 hover:bg-white/5"}`}>
            Chat{chatMessages.filter(m => m.role !== "context").length > 0 ? ` \u00b7 ${chatMessages.filter(m => m.role !== "context").length}` : ""}
          </button>
          <button onClick={openShareModal} className="text-[12px] font-medium text-zinc-400 hover:text-zinc-200 px-3 py-1.5 rounded-lg hover:bg-white/5 transition-colors">Share</button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Canvas */}
        <div
          ref={canvasWheelRef}
          data-canvas
          className="flex-1 overflow-hidden relative select-none"
          style={{ cursor: isPanning ? "grabbing" : "grab" }}
          onMouseDown={onCanvasMouseDown}
        >
          {/* Dot grid */}
          <div className="absolute inset-0 pointer-events-none" style={{
            backgroundImage: "radial-gradient(circle, #18181b 1px, transparent 1px)",
            backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
            backgroundPosition: `${offset.x % (24 * zoom)}px ${offset.y % (24 * zoom)}px`,
          }} />

          {pages.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-center">
                <div className="w-14 h-14 bg-surface border border-border rounded-xl flex items-center justify-center mx-auto mb-4">
                  <div className="w-7 h-7 bg-red/20 rounded-sm" />
                </div>
                <p className="text-sm font-medium mb-1">No pages yet</p>
                <p className="text-muted text-xs max-w-[240px]">Use the Redline Chrome extension to capture a webpage and import it here.</p>
              </div>
            </div>
          )}

          {/* Pages on canvas */}
          <div style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`, transformOrigin: "0 0" }}>
            {pages.map((p, i) => {
              const isComponent = p.type === "component";
              const frameW = isComponent ? 480 : PAGE_W;
              const frameH = isComponent ? 400 : PAGE_H;
              return (
              <div
                key={p.id}
                data-frame
                className={`absolute group ${activePageId === p.id ? "ring-2 ring-red rounded-lg" : ""}`}
                style={{
                  left: p.canvas_x ?? (i % 2) * (PAGE_W + 80),
                  top: p.canvas_y ?? Math.floor(i / 2) * (PAGE_H + 100),
                  width: frameW,
                  zIndex: activePageId === p.id ? 10 : 1,
                }}
              >
                {/* Title bar — drag handle */}
                <div
                  className={`flex items-center gap-2 px-3 py-1.5 border border-b-0 rounded-t-lg cursor-grab active:cursor-grabbing ${isComponent ? "bg-emerald-950/50 border-emerald-800/30" : p.url?.startsWith("ai://") ? "bg-indigo-950/50 border-indigo-800/30" : "bg-surface border-border"}`}
                  onMouseDown={(e) => onFrameTitleMouseDown(e, p.id)}
                >
                  {isComponent && <span className="text-[9px] font-medium text-emerald-400 bg-emerald-900/50 px-1.5 py-0.5 rounded shrink-0">Component</span>}
                  {!isComponent && p.url?.startsWith("ai://") && <span className="text-[9px] font-medium text-indigo-400 bg-indigo-900/50 px-1.5 py-0.5 rounded shrink-0">AI</span>}
                  <span className="text-xs font-medium truncate flex-1">{p.title || "Untitled"}</span>
                  {!isComponent && !p.url?.startsWith("ai://") && p.url && <span className="text-[10px] text-muted truncate max-w-[200px]">{p.url}</span>}
                  <button onClick={(e) => { e.stopPropagation(); deletePage(p.id); }}
                    className="text-[10px] text-muted hover:text-red opacity-0 group-hover:opacity-100 transition-opacity ml-2">Del</button>
                </div>

                {/* Iframe + overlay */}
                <div
                  className={`relative bg-white border rounded-b-lg overflow-hidden ${isComponent ? "border-emerald-800/30" : p.url?.startsWith("ai://") ? "border-indigo-800/30" : "border-border"}`}
                  style={{ width: frameW, height: frameH }}
                >
                  {pageData[p.id] ? (
                    <iframe
                      ref={(el) => { iframeRefs.current[p.id] = el; }}
                      className="w-full h-full border-none"
                      sandbox="allow-scripts allow-same-origin"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-neutral-950">
                      <div className="text-center">
                        <div className="w-6 h-6 border-2 border-red/30 border-t-red rounded-full animate-spin mx-auto mb-2" />
                        <span className="text-muted text-xs">Loading page...</span>
                      </div>
                    </div>
                  )}
                  {/* Overlay: blocks iframe clicks unless this page is active AND in interactive mode */}
                  {!(activePageId === p.id && iframeInteractive) && (
                    <div
                      className="absolute inset-0 cursor-pointer"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); activateFrame(p.id); }}
                    />
                  )}
                </div>
              </div>
              );
            })}
          </div>

          {/* Floating toolbar — bottom center */}
          {activePageId && (
            <div data-toolbar className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-0.5 bg-surface/90 backdrop-blur-xl border border-border/60 rounded-2xl px-1.5 py-1.5 shadow-2xl z-10">
              <button onClick={enterSelectionMode} title="Click an element to select it" className={`text-[11px] font-medium px-3 py-1.5 rounded-xl transition-all ${selecting ? "bg-red text-white shadow-sm" : "text-muted hover:text-foreground hover:bg-surface-hover"}`}>
                {selecting ? "Selecting..." : "Select"}
              </button>
              <button onClick={selectEntirePage} title="Select the entire page body" className="text-[11px] font-medium px-3 py-1.5 rounded-xl text-muted hover:text-foreground hover:bg-surface-hover transition-colors">Page</button>
              <div className="w-px h-4 bg-border/40 mx-0.5" />
              <button onClick={undo} disabled={activeUndoCount === 0} title="Undo (Ctrl+Z)" className="text-[11px] font-medium px-2.5 py-1.5 rounded-xl text-muted hover:text-foreground hover:bg-surface-hover disabled:opacity-20 transition-colors">Undo</button>
              <button onClick={exportHtml} title="Export HTML" className="text-[11px] font-medium px-2.5 py-1.5 rounded-xl text-muted hover:text-foreground hover:bg-surface-hover transition-colors">Export</button>
              <div className="w-px h-4 bg-border/40 mx-0.5" />
              <button onClick={() => { setAnnotating(!annotating); setSelecting(false); }} title="Pin a comment" className={`text-[11px] font-medium px-3 py-1.5 rounded-xl transition-all ${annotating ? "bg-red text-white shadow-sm" : "text-muted hover:text-foreground hover:bg-surface-hover"}`}>
                {annotating ? "Pin..." : "Comment"}
              </button>
              <button onClick={() => saveVersion("Snapshot")} title="Save snapshot" className="text-[11px] font-medium px-2.5 py-1.5 rounded-xl text-muted hover:text-foreground hover:bg-surface-hover transition-colors">Save</button>
            </div>
          )}

          {/* Zoom controls */}
          <div data-toolbar className="absolute bottom-4 left-4 flex bg-surface/90 backdrop-blur-xl border border-border/60 rounded-xl overflow-hidden shadow-lg z-10">
            <button onClick={() => setZoom((z) => Math.min(2, z * 1.2))} title="Zoom in" className="px-3 py-1.5 text-xs text-muted hover:text-foreground hover:bg-surface-hover">+</button>
            <button onClick={() => {
              if (pages.length === 0) { setZoom(0.4); setOffset({ x: 60, y: 60 }); return; }
              const canvasEl = document.querySelector("[data-canvas]") as HTMLElement | null;
              const vw = canvasEl?.clientWidth || window.innerWidth;
              const vh = canvasEl?.clientHeight || window.innerHeight;
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              pages.forEach((p, i) => {
                const px = p.canvas_x ?? (i % 2) * (PAGE_W + 80);
                const py = p.canvas_y ?? Math.floor(i / 2) * (PAGE_H + 100);
                minX = Math.min(minX, px); minY = Math.min(minY, py);
                maxX = Math.max(maxX, px + PAGE_W); maxY = Math.max(maxY, py + PAGE_H + 40);
              });
              const bw = maxX - minX; const bh = maxY - minY;
              const pad = 80;
              const z = Math.min((vw - pad * 2) / bw, (vh - pad * 2) / bh, 1);
              setZoom(Math.max(0.05, z));
              setOffset({ x: (vw - bw * z) / 2 - minX * z, y: (vh - bh * z) / 2 - minY * z });
            }} title="Fit all pages" className="px-3 py-1.5 text-xs text-muted hover:text-foreground hover:bg-surface-hover border-x border-border">{Math.round(zoom * 100)}%</button>
            <button onClick={() => setZoom((z) => Math.max(0.05, z * 0.8))} className="px-3 py-1.5 text-xs text-muted hover:text-foreground hover:bg-surface-hover">-</button>
          </div>
        </div>

        {/* Sidebar */}
        {sidebarOpen && (
          <div className={`border-l border-border/40 bg-surface flex flex-col shrink-0 z-20 transition-all duration-200 ease-out ${sidebarExpanded ? "w-[640px]" : "w-[380px]"}`}>
            {/* Tabs row */}
            <div className="flex items-center border-b border-border/40 shrink-0 h-11 px-1">
              {[
                { id: "chat" as const, label: "Chat", always: true },
                { id: "css" as const, label: "CSS", always: false },
                { id: "annotations" as const, label: "Comments", always: false },
                { id: "versions" as const, label: "History", always: false },
              ].filter(t => t.always || activePageId).map(t => (
                <button key={t.id} onClick={() => setSidebarTab(t.id)} className={`text-[12px] font-medium px-3 py-1.5 rounded-md mx-0.5 transition-all ${sidebarTab === t.id ? "text-foreground bg-white/5" : "text-zinc-500 hover:text-zinc-300"}`}>{t.label}</button>
              ))}
              <div className="flex-1" />
              <button onClick={() => setSidebarExpanded(!sidebarExpanded)} title={sidebarExpanded ? "Collapse" : "Expand"} className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-300 hover:bg-white/5 transition-colors">
                <span className="text-[10px]">{sidebarExpanded ? "\u21E5" : "\u21E4"}</span>
              </button>
            </div>

            {/* Chat tab — always available */}
            {sidebarTab === "chat" && (
              <div className="flex flex-col flex-1 min-h-0">
                {/* Chat header */}
                <div className="px-3 py-2 border-b border-border/40 shrink-0 flex items-center gap-2">
                  <button onClick={() => { setShowChatList(!showChatList); if (!showChatList) loadChatList(); }}
                    className="text-[11px] text-zinc-500 hover:text-zinc-300 flex items-center gap-1.5 shrink-0 transition-colors">
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" className={`transition-transform ${showChatList ? "rotate-90" : ""}`}><path d="M3 1l4 4-4 4"/></svg>
                    Chats
                  </button>
                  {selectedSelector && (
                    <>
                      <div className="w-px h-3 bg-border/40" />
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <span className="w-1.5 h-1.5 bg-red rounded-full shrink-0" />
                        <code className="text-[10px] text-zinc-500 truncate font-mono">{selectedSelector}</code>
                        <button onClick={() => { setSelectedSelector(null); setSelectedHtml(""); setSelectedContext(""); }} className="text-zinc-600 hover:text-zinc-300 shrink-0 ml-auto transition-colors">&times;</button>
                      </div>
                    </>
                  )}
                  {!selectedSelector && <div className="flex-1" />}
                  <button onClick={startNewChat} className="text-[11px] text-zinc-500 hover:text-zinc-300 shrink-0 transition-colors">+ New</button>
                </div>

                {/* Chat list dropdown */}
                {showChatList && (
                  <div className="border-b border-border/40 bg-background/80 max-h-40 overflow-auto shrink-0">
                    {chatList.length === 0 ? (
                      <p className="text-[11px] text-zinc-600 text-center py-4">No previous chats</p>
                    ) : chatList.map((c) => (
                      <button key={c.id} onClick={() => switchChat(c)}
                        className={`w-full text-left px-3 py-2.5 text-[12px] flex items-center gap-2 transition-colors ${c.id === chatId ? "text-red bg-red/5" : "text-zinc-400 hover:text-zinc-200 hover:bg-white/3"}`}>
                        <span className="truncate flex-1">{c.title}</span>
                        <span className="text-[10px] text-zinc-600 shrink-0">{new Date(c.updated_at).toLocaleDateString()}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Chat messages */}
                <div className="flex-1 overflow-auto px-3 py-3 space-y-3 min-h-0">
                  {chatMessages.length === 0 && (
                    <div className="flex flex-col items-center justify-center h-full text-center px-6">
                      <div className="w-8 h-8 rounded-lg bg-red/10 flex items-center justify-center mb-3">
                        <div className="w-4 h-4 bg-red/30 rounded-[3px]" />
                      </div>
                      <p className="text-[13px] text-foreground/80 mb-3">Edit elements or create new pages</p>
                      <div className="text-[11px] text-muted/70 space-y-1.5 max-w-[220px]">
                        <p className="bg-background/50 rounded-md px-2.5 py-1.5 border border-border/50">&ldquo;Make this button bigger&rdquo;</p>
                        <p className="bg-background/50 rounded-md px-2.5 py-1.5 border border-border/50">&ldquo;Create a pricing page like @Homepage&rdquo;</p>
                        <p className="bg-background/50 rounded-md px-2.5 py-1.5 border border-border/50">&ldquo;Create a navbar component&rdquo;</p>
                      </div>
                    </div>
                  )}
                  {chatMessages.map((msg, i) => {
                    if (msg.role === "context") {
                      return (
                        <div key={msg.id || i} className="flex items-center gap-2 py-1">
                          <div className="flex-1 h-px bg-zinc-800/50" />
                          <span className="text-[10px] text-zinc-600 shrink-0">{msg.content}</span>
                          <div className="flex-1 h-px bg-zinc-800/50" />
                        </div>
                      );
                    }
                    const isStreaming =
                      msg.role === "assistant" && (msg.status === "pending" || msg.status === "running");
                    const isError =
                      msg.status === "error" || msg.content.startsWith("Error:");
                    const isCancelled = msg.status === "cancelled";
                    if (isStreaming && !msg.content) {
                      return (
                        <div key={msg.id || i} className="text-[13px] rounded-2xl px-4 py-2.5 text-zinc-500 mr-4">
                          <span className="flex items-center gap-2.5">
                            <span className="w-3.5 h-3.5 border-2 border-zinc-700 border-t-red rounded-full animate-spin shrink-0" />
                            <span>{aiStatus || "Starting..."}</span>
                          </span>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={msg.id || i}
                        className={`text-[13px] leading-relaxed rounded-2xl px-4 py-2.5 whitespace-pre-wrap ${
                          msg.role === "user"
                            ? "bg-zinc-800/60 text-zinc-100 ml-10"
                            : isError
                              ? "bg-red-950/40 text-red-300 border border-red-900/30 mr-4"
                              : isCancelled
                                ? "text-zinc-500 italic mr-4"
                                : "text-zinc-300 mr-4"
                        }`}
                      >
                        {msg.content}
                      </div>
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>

                {/* Input */}
                <div className="px-3 py-2.5 border-t border-border shrink-0 relative">
                  {/* @ mention dropdown */}
                  {showMentions && (() => {
                    const filtered = getMentionFiltered();
                    if (filtered.length === 0) return null;
                    return (
                      <div className="absolute bottom-full left-3 right-3 mb-1 bg-surface border border-border rounded-xl shadow-2xl overflow-hidden z-30 max-h-48 overflow-auto">
                        <div className="px-3 py-1.5 text-[10px] text-muted/60 uppercase tracking-wider">Pages</div>
                        {filtered.slice(0, 8).map((p, i) => (
                          <button key={p.id} onClick={() => insertMention(p)}
                            className={`w-full text-left px-3 py-2 text-[12px] flex items-center gap-2.5 transition-colors ${i === mentionIdx ? "bg-red/10 text-foreground" : "text-muted hover:bg-surface-hover hover:text-foreground"}`}>
                            <span className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-medium shrink-0 ${p.type === "component" ? "bg-emerald-900/30 text-emerald-400" : "bg-background border border-border"}`}>{p.title?.[0]?.toUpperCase() || "?"}</span>
                            <span className="truncate">{p.title || "Untitled"}</span>
                            {p.type === "component" && <span className="text-[9px] text-emerald-500 ml-auto">component</span>}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                  <div className="flex gap-2 items-end">
                    <textarea ref={promptRef} value={prompt} onChange={handlePromptChange}
                      onKeyDown={handlePromptKeyDown}
                      placeholder={!selectedSelector ? "Create a page or component... type @ to reference" : "Describe the change..."}
                      rows={1}
                      className="flex-1 bg-background border border-border rounded-xl px-3 py-2 text-[13px] resize-none focus:outline-none focus:ring-1 focus:ring-red/30 focus:border-red/40 placeholder:text-muted/50 max-h-24 overflow-auto leading-relaxed" />
                    {aiLoading && activeMessageId ? (
                      <button onClick={cancelActiveMessage} title="Stop" className="bg-zinc-700 hover:bg-zinc-600 text-white w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors">
                        <span className="w-3 h-3 bg-white rounded-sm" />
                      </button>
                    ) : (
                      <button onClick={submitAiEdit} disabled={aiLoading || !prompt.trim()} className="bg-red hover:bg-red/90 disabled:opacity-30 text-white w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors">
                        {aiLoading ? <span className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <span className="text-sm">&uarr;</span>}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* CSS tab */}
            {sidebarTab === "css" && (
              <div className="flex flex-col flex-1 p-3 gap-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-muted">Stylesheet</label>
                  {cssEditorValue !== pageCss && <span className="text-xs text-red">Modified</span>}
                </div>
                <textarea value={cssEditorValue} onChange={(e) => setCssEditorValue(e.target.value)} spellCheck={false}
                  className="flex-1 bg-background border border-border rounded p-2 text-xs font-mono resize-none focus:outline-none focus:border-red/50" placeholder="No CSS" />
                <button onClick={applyCssEdit} disabled={cssEditorValue === pageCss} className="bg-red hover:bg-red/90 disabled:opacity-40 text-white px-4 py-2 rounded text-sm font-medium">Apply CSS</button>
              </div>
            )}

            {/* Annotations tab */}
            {sidebarTab === "annotations" && (
              <div className="flex flex-col flex-1 overflow-hidden">
                {pendingPin && (
                  <div className="p-3 border-b border-border bg-background">
                    <textarea autoFocus value={newComment} onChange={(e) => setNewComment(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey) submitAnnotation(); }}
                      placeholder="Add comment..." className="w-full bg-surface border border-border rounded p-2 text-sm resize-none h-16 focus:outline-none focus:border-red/50 placeholder:text-muted mb-2" />
                    <div className="flex gap-2">
                      <button onClick={submitAnnotation} disabled={!newComment.trim()} className="flex-1 bg-red hover:bg-red/90 disabled:opacity-40 text-white px-3 py-1.5 rounded text-xs font-medium">Post</button>
                      <button onClick={() => setPendingPin(null)} className="px-3 py-1.5 bg-surface border border-border rounded text-xs">Cancel</button>
                    </div>
                  </div>
                )}
                <div className="flex-1 overflow-auto p-3 space-y-2">
                  {annotations.length === 0 && <p className="text-xs text-muted text-center py-4">No comments yet.</p>}
                  {annotations.map((a, i) => (
                    <div key={a.id} className={`rounded p-2.5 text-xs border ${a.resolved ? "opacity-50" : ""} bg-background border-border`}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className="w-5 h-5 bg-red rounded-full text-white flex items-center justify-center text-[10px] font-bold">{i + 1}</span>
                        <span className="font-medium">{a.user_name}</span>
                        <span className="text-muted ml-auto">{new Date(a.created_at).toLocaleDateString()}</span>
                      </div>
                      <p className="mb-1.5">{a.content}</p>
                      <div className="flex gap-2">
                        <button onClick={() => resolveAnnotation(a.id, !a.resolved)} className="text-muted hover:text-foreground text-[11px]">{a.resolved ? "Reopen" : "Resolve"}</button>
                        <button onClick={() => deleteAnnotation(a.id)} className="text-muted hover:text-red text-[11px]">Delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Versions tab */}
            {sidebarTab === "versions" && (
              <div className="flex-1 overflow-auto p-3 space-y-2">
                {versions.length === 0 && <p className="text-xs text-muted text-center py-4">No versions yet.</p>}
                {versions.map((v) => (
                  <div key={v.id} className="flex items-center gap-2 bg-background border border-border rounded p-2.5 text-xs group">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate">{v.label}</p>
                      <p className="text-muted mt-0.5">{new Date(v.created_at).toLocaleString()}</p>
                    </div>
                    <button onClick={() => restoreVersion(v.id)} disabled={restoringVersion}
                      className="text-red hover:underline text-[11px] opacity-0 group-hover:opacity-100 disabled:opacity-30">Restore</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Share Modal */}
      {showShare && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
          <div className="bg-surface border border-border rounded-xl w-full max-w-lg mx-4 p-6 animate-[slideIn_0.2s_ease-out]">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">Share</h2>
              <button onClick={() => setShowShare(false)} className="text-muted hover:text-foreground text-sm">Close</button>
            </div>
            <div className="space-y-3 mb-4">
              <div className="flex gap-2">
                <button onClick={() => setShareTarget("project")} className={`text-xs px-3 py-1.5 rounded ${shareTarget === "project" ? "bg-red text-white" : "bg-background border border-border"}`}>Entire Project</button>
                <button onClick={() => setShareTarget("page")} disabled={!activePageId} className={`text-xs px-3 py-1.5 rounded disabled:opacity-30 ${shareTarget === "page" ? "bg-red text-white" : "bg-background border border-border"}`}>Active Page</button>
              </div>
              <input value={shareLabel} onChange={(e) => setShareLabel(e.target.value)} placeholder="Label (optional)" className="w-full bg-background border border-border rounded px-3 py-2 text-sm focus:outline-none focus:border-red/50 placeholder:text-muted" />
              <div>
                <label className="text-xs text-muted mb-1 block">Expires (optional)</label>
                <input type="datetime-local" value={shareExpiry} onChange={(e) => setShareExpiry(e.target.value)} className="w-full bg-background border border-border rounded px-3 py-2 text-sm focus:outline-none focus:border-red/50" />
              </div>
              <button onClick={createShare} disabled={shareCreating} className="bg-red hover:bg-red/90 disabled:opacity-40 text-white px-4 py-2 rounded text-sm font-medium w-full">{shareCreating ? "Creating..." : "Create Share Link"}</button>
            </div>
            {shares.length > 0 && (
              <div className="border-t border-border pt-3 space-y-2">
                <span className="text-xs font-medium text-muted">Existing Links</span>
                {shares.map((s) => (
                  <div key={s.id} className="flex items-center gap-2 bg-background rounded p-2">
                    <code className="text-xs text-red break-all flex-1">{typeof window !== "undefined" ? `${window.location.origin}/share/${s.token}` : `/share/${s.token}`}</code>
                    <button onClick={() => navigator.clipboard.writeText(`${window.location.origin}/share/${s.token}`).then(() => toast("Copied!", "success"))} className="text-xs text-muted hover:text-foreground">Copy</button>
                    <button onClick={() => deleteShare(s.token)} className="text-xs text-muted hover:text-red">Del</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
