const DEFAULT_URL = "https://redline.hsingh.app";

async function getBaseUrl() {
  const { redlineUrl } = await chrome.storage.sync.get("redlineUrl");
  return (redlineUrl || DEFAULT_URL).replace(/\/+$/, "");
}

async function init() {
  const baseUrl = await getBaseUrl();
  const titleEl = document.getElementById("pageTitle");
  const urlEl = document.getElementById("pageUrl");
  const select = document.getElementById("projectSelect");
  const newRow = document.getElementById("newProjectRow");
  const newNameInput = document.getElementById("newProjectName");
  const importBtn = document.getElementById("importBtn");
  const statusEl = document.getElementById("status");

  // Get current tab info
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  titleEl.textContent = tab.title || "Untitled";
  urlEl.textContent = tab.url || "";

  // Load projects
  try {
    const res = await fetch(`${baseUrl}/api/projects`, { credentials: "include" });
    const projects = await res.json();
    select.innerHTML = "";

    projects.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      select.appendChild(opt);
    });

    const newOpt = document.createElement("option");
    newOpt.value = "__new__";
    newOpt.textContent = "+ New Project";
    select.appendChild(newOpt);

    importBtn.disabled = false;
  } catch {
    select.innerHTML = '<option value="">Cannot connect to Redline</option>';
    statusEl.className = "status error";
    statusEl.style.display = "block";
    statusEl.textContent = `Cannot reach ${baseUrl}. Check Options page.`;
    return;
  }

  select.addEventListener("change", () => {
    if (select.value === "__new__") {
      newRow.classList.add("visible");
      newNameInput.focus();
    } else {
      newRow.classList.remove("visible");
    }
  });

  importBtn.addEventListener("click", async () => {
    importBtn.disabled = true;
    importBtn.textContent = "Capturing...";
    statusEl.style.display = "none";

    try {
      // Determine project ID
      let projectId = select.value;
      if (projectId === "__new__") {
        const name = newNameInput.value.trim();
        if (!name) {
          throw new Error("Enter a project name");
        }
        const res = await fetch(`${baseUrl}/api/projects`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
          credentials: "include",
        });
        const proj = await res.json();
        projectId = proj.id;
      }

      // Capture the page via scripting API
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: capturePageContent,
      });

      const captured = results[0].result;
      if (!captured || !captured.html) {
        throw new Error("Capture failed — could not read page content");
      }

      // Now fetch and inline external stylesheets from the extension context
      // (extension has broader CORS access)
      let finalHtml = captured.html;
      if (captured.externalStylesheets && captured.externalStylesheets.length > 0) {
        importBtn.textContent = "Inlining styles...";
        const inlinedCss = [];
        for (const href of captured.externalStylesheets) {
          try {
            const cssRes = await fetch(href);
            if (cssRes.ok) {
              let cssText = await cssRes.text();
              // Resolve relative url() in CSS
              const cssBaseUrl = href.substring(0, href.lastIndexOf("/") + 1);
              cssText = cssText.replace(
                /url\(\s*['"]?(?!data:|https?:|\/\/)(.*?)['"]?\s*\)/g,
                (match, path) => `url(${cssBaseUrl}${path})`
              );
              // Resolve @import rules (one level deep)
              const importMatches = [...cssText.matchAll(/@import\s+url\(\s*['"]?(.*?)['"]?\s*\)/g)];
              for (const imp of importMatches) {
                try {
                  let importUrl = imp[1];
                  if (!importUrl.startsWith("http")) {
                    importUrl = cssBaseUrl + importUrl;
                  }
                  const impRes = await fetch(importUrl);
                  if (impRes.ok) {
                    let impCss = await impRes.text();
                    const impBase = importUrl.substring(0, importUrl.lastIndexOf("/") + 1);
                    impCss = impCss.replace(
                      /url\(\s*['"]?(?!data:|https?:|\/\/)(.*?)['"]?\s*\)/g,
                      (m, p) => `url(${impBase}${p})`
                    );
                    cssText = cssText.replace(imp[0], impCss);
                  }
                } catch {}
              }
              inlinedCss.push(cssText);
            }
          } catch {}
        }
        if (inlinedCss.length > 0) {
          const styleTag = `<style data-redline-inlined>\n${inlinedCss.join("\n")}\n</style>`;
          finalHtml = finalHtml.replace("</head>", `${styleTag}\n</head>`);
        }
      }

      // Send to Redline
      importBtn.textContent = "Sending...";
      const importRes = await fetch(`${baseUrl}/api/pages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          url: tab.url,
          title: tab.title || "Untitled",
          html: finalHtml,
          extractedCss: captured.extractedCss || "",
        }),
        credentials: "include",
      });

      if (!importRes.ok) {
        const err = await importRes.json();
        throw new Error(err.error || "Import failed");
      }

      statusEl.className = "status success";
      statusEl.innerHTML = `Imported! <a href="${baseUrl}/project/${projectId}" target="_blank">Open in Redline &rarr;</a>`;
      statusEl.style.display = "block";
    } catch (err) {
      statusEl.className = "status error";
      statusEl.textContent = err.message;
      statusEl.style.display = "block";
    }

    importBtn.disabled = false;
    importBtn.textContent = "Import Page";
  });
}

// This function runs in the page context
function capturePageContent() {
  const baseUrl = location.origin;

  function makeAbsolute(url) {
    if (!url || url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("javascript:")) return url;
    try {
      return new URL(url, baseUrl).href;
    } catch {
      return url;
    }
  }

  // Clone the document
  const clone = document.documentElement.cloneNode(true);

  // Make URLs absolute
  clone.querySelectorAll("[src]").forEach((el) => {
    el.setAttribute("src", makeAbsolute(el.getAttribute("src")));
  });
  clone.querySelectorAll("[href]").forEach((el) => {
    const href = el.getAttribute("href");
    if (href && !href.startsWith("#")) {
      el.setAttribute("href", makeAbsolute(href));
    }
  });
  clone.querySelectorAll("[srcset]").forEach((el) => {
    const srcset = el.getAttribute("srcset");
    const fixed = srcset.replace(/(\S+)/g, (match, url) => {
      if (url.match(/^\d/)) return url; // density descriptor
      return makeAbsolute(url);
    });
    el.setAttribute("srcset", fixed);
  });
  clone.querySelectorAll("source[src]").forEach((el) => {
    el.setAttribute("src", makeAbsolute(el.getAttribute("src")));
  });

  // Collect external stylesheet hrefs (to be fetched by the extension)
  const externalStylesheets = [];
  clone.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
    const href = link.getAttribute("href");
    if (href) {
      externalStylesheets.push(makeAbsolute(href));
      link.remove(); // remove the link since we'll inline it
    }
  });

  // Extract inline <style> content for AI context
  const extractedCss = [];
  clone.querySelectorAll("style").forEach((style) => {
    if (style.textContent.trim()) {
      extractedCss.push(style.textContent);
    }
  });

  // Resolve url() in inline styles
  clone.querySelectorAll("style").forEach((style) => {
    style.textContent = style.textContent.replace(
      /url\(\s*['"]?(?!data:|https?:|\/\/)(.*?)['"]?\s*\)/g,
      (match, path) => `url(${makeAbsolute(path)})`
    );
  });

  // Resolve inline style url()
  clone.querySelectorAll("[style]").forEach((el) => {
    const s = el.getAttribute("style");
    if (s && s.includes("url(")) {
      el.setAttribute(
        "style",
        s.replace(
          /url\(\s*['"]?(?!data:|https?:|\/\/)(.*?)['"]?\s*\)/g,
          (match, path) => `url(${makeAbsolute(path)})`
        )
      );
    }
  });

  // Add base tag
  const head = clone.querySelector("head");
  if (head) {
    const existingBase = head.querySelector("base");
    if (!existingBase) {
      const base = document.createElement("base");
      base.href = baseUrl + "/";
      head.prepend(base);
    }
  }

  const html = "<!DOCTYPE html>\n" + clone.outerHTML;

  return {
    html,
    extractedCss: extractedCss.join("\n\n"),
    externalStylesheets,
  };
}

init();
