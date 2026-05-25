/**
 * Extracts design tokens from CSS/HTML and generates a visual stylesheet page.
 */

interface DesignTokens {
  colors: { value: string; source: string }[];
  fonts: string[];
  fontSizes: string[];
  spacing: string[];
  customProperties: { name: string; value: string }[];
}

function extractTokens(css: string, html: string): DesignTokens {
  const colors = new Map<string, string>();
  const fonts = new Set<string>();
  const fontSizes = new Set<string>();
  const spacing = new Set<string>();
  const customProperties: { name: string; value: string }[] = [];

  const allCss = css + "\n" + extractInlineStyles(html);

  // CSS custom properties
  const varRegex = /--([\w-]+)\s*:\s*([^;}\n]+)/g;
  let m: RegExpExecArray | null;
  while ((m = varRegex.exec(allCss)) !== null) {
    customProperties.push({ name: `--${m[1]}`, value: m[2].trim() });
    // If value looks like a color, add it
    if (isColor(m[2].trim())) {
      colors.set(m[2].trim().toLowerCase(), `var(--${m[1]})`);
    }
  }

  // Hex colors
  const hexRegex = /#(?:[0-9a-fA-F]{3,4}){1,2}\b/g;
  while ((m = hexRegex.exec(allCss)) !== null) {
    const c = m[0].toLowerCase();
    if (!colors.has(c) && c !== "#fff" && c !== "#000" && c !== "#ffffff" && c !== "#000000") {
      colors.set(c, "");
    }
  }

  // rgb/rgba/hsl/hsla colors
  const fnColorRegex = /(?:rgba?|hsla?)\([^)]+\)/gi;
  while ((m = fnColorRegex.exec(allCss)) !== null) {
    const c = m[0].toLowerCase().replace(/\s+/g, "");
    if (!colors.has(c)) colors.set(c, "");
  }

  // Font families
  const fontRegex = /font-family\s*:\s*([^;}\n]+)/gi;
  while ((m = fontRegex.exec(allCss)) !== null) {
    const fam = m[1].trim().replace(/['"]/g, "").split(",")[0].trim();
    if (fam && !fam.startsWith("var(") && fam.length < 60) fonts.add(fam);
  }

  // Font sizes
  const sizeRegex = /font-size\s*:\s*([^;}\n]+)/gi;
  while ((m = sizeRegex.exec(allCss)) !== null) {
    const v = m[1].trim();
    if (v && !v.startsWith("var(") && !v.startsWith("calc(")) fontSizes.add(v);
  }

  // Spacing (margin/padding values)
  const spaceRegex = /(?:margin|padding|gap)\s*:\s*([^;}\n]+)/gi;
  while ((m = spaceRegex.exec(allCss)) !== null) {
    const vals = m[1].trim().split(/\s+/);
    for (const v of vals) {
      if (/^\d/.test(v) && !v.startsWith("0") && v !== "0px") spacing.add(v);
    }
  }

  return {
    colors: Array.from(colors.entries())
      .map(([value, source]) => ({ value, source }))
      .slice(0, 30),
    fonts: Array.from(fonts).slice(0, 10),
    fontSizes: sortSizes(Array.from(fontSizes).slice(0, 12)),
    spacing: sortSizes(Array.from(spacing).slice(0, 12)),
    customProperties: customProperties.slice(0, 40),
  };
}

function extractInlineStyles(html: string): string {
  const parts: string[] = [];
  const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = styleRegex.exec(html)) !== null) {
    parts.push(m[1]);
  }
  return parts.join("\n");
}

function isColor(v: string): boolean {
  return /^#[0-9a-fA-F]{3,8}$/.test(v) ||
    /^(?:rgba?|hsla?)\(/.test(v) ||
    /^(?:red|blue|green|white|black|gray|grey|orange|yellow|purple|pink|cyan|navy|teal|lime|aqua|fuchsia|maroon|olive|silver)$/i.test(v);
}

function sortSizes(sizes: string[]): string[] {
  return sizes.sort((a, b) => {
    const na = parseFloat(a);
    const nb = parseFloat(b);
    if (isNaN(na) || isNaN(nb)) return a.localeCompare(b);
    return na - nb;
  });
}

export function generateStylesheetHtml(css: string, html: string, pageTitle: string): string {
  const tokens = extractTokens(css, html);

  const colorSwatches = tokens.colors.map((c) =>
    `<div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
      <div style="width:40px;height:40px;border-radius:6px;background:${c.value};border:1px solid rgba(0,0,0,.1);flex-shrink:0"></div>
      <div>
        <div style="font-size:13px;font-weight:500">${c.value}</div>
        ${c.source ? `<div style="font-size:11px;color:#888">${c.source}</div>` : ""}
      </div>
    </div>`
  ).join("\n");

  const fontSamples = tokens.fonts.map((f) =>
    `<div style="margin-bottom:16px">
      <div style="font-size:11px;color:#888;margin-bottom:4px;font-family:system-ui">${f}</div>
      <div style="font-family:'${f}',sans-serif;font-size:24px">The quick brown fox jumps over the lazy dog</div>
      <div style="font-family:'${f}',sans-serif;font-size:14px;color:#666">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789</div>
    </div>`
  ).join("\n");

  const sizeSamples = tokens.fontSizes.map((s) =>
    `<div style="display:flex;align-items:baseline;gap:12px;margin-bottom:4px">
      <span style="font-size:11px;color:#888;width:60px;flex-shrink:0;text-align:right;font-family:monospace">${s}</span>
      <span style="font-size:${s}">Sample text</span>
    </div>`
  ).join("\n");

  const spacingSamples = tokens.spacing.map((s) =>
    `<div style="display:flex;align-items:center;gap:12px;margin-bottom:4px">
      <span style="font-size:11px;color:#888;width:50px;flex-shrink:0;text-align:right;font-family:monospace">${s}</span>
      <div style="height:16px;width:${s};background:#6366f1;border-radius:2px;min-width:2px"></div>
    </div>`
  ).join("\n");

  const customPropRows = tokens.customProperties.map((p) =>
    `<tr>
      <td style="padding:4px 12px 4px 0;font-family:monospace;font-size:12px;color:#6366f1;white-space:nowrap">${p.name}</td>
      <td style="padding:4px 0;font-size:12px">
        <div style="display:flex;align-items:center;gap:8px">
          ${isColor(p.value) ? `<div style="width:14px;height:14px;border-radius:3px;background:${p.value};border:1px solid rgba(0,0,0,.1);flex-shrink:0"></div>` : ""}
          <span style="font-family:monospace">${p.value}</span>
        </div>
      </td>
    </tr>`
  ).join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design System - ${pageTitle}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #fff; color: #111; padding: 48px; line-height: 1.5; }
  h1 { font-size: 28px; font-weight: 700; margin-bottom: 8px; }
  .subtitle { font-size: 14px; color: #888; margin-bottom: 40px; }
  h2 { font-size: 18px; font-weight: 600; margin-bottom: 16px; padding-bottom: 8px; border-bottom: 1px solid #eee; margin-top: 40px; }
  .section { margin-bottom: 32px; }
  .color-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
  table { border-collapse: collapse; width: 100%; }
  .empty { font-size: 13px; color: #aaa; font-style: italic; }
</style>
</head>
<body>
  <h1>Design System</h1>
  <div class="subtitle">Extracted from ${pageTitle}</div>

  ${tokens.colors.length > 0 ? `
  <div class="section">
    <h2>Colors</h2>
    <div class="color-grid">${colorSwatches}</div>
  </div>` : ""}

  ${tokens.fonts.length > 0 ? `
  <div class="section">
    <h2>Typography</h2>
    ${fontSamples}
  </div>` : ""}

  ${tokens.fontSizes.length > 0 ? `
  <div class="section">
    <h2>Font Sizes</h2>
    ${sizeSamples}
  </div>` : ""}

  ${tokens.spacing.length > 0 ? `
  <div class="section">
    <h2>Spacing</h2>
    ${spacingSamples}
  </div>` : ""}

  ${tokens.customProperties.length > 0 ? `
  <div class="section">
    <h2>CSS Variables</h2>
    <table>${customPropRows}</table>
  </div>` : ""}

  ${tokens.colors.length === 0 && tokens.fonts.length === 0 && tokens.customProperties.length === 0 ? `
  <div class="section">
    <p class="empty">No design tokens could be extracted. Try importing a page with more CSS.</p>
  </div>` : ""}
</body>
</html>`;
}
