export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const VIEW_WIDGET_URI = "ui://banker/view";
export const HANDOFF_WIDGET_URI = "ui://banker/handoff";

const SHARED_BASE_CSS = `
  :root {
    --bg: #faf9f6;
    --card: #ffffff;
    --border: #e5e1d8;
    --subtle: #f1efe9;
    --ink: #18181b;
    --muted: #52525b;
    --faint: #71717a;
    --accent: #047857;
    --accent-soft: #ecfdf5;
    --accent-border: #a7f3d0;
    --accent-ink: #065f46;
    --bar-primary: #18181b;
    --bar-secondary: #a1a1aa;
    --warn-bg: #fffbeb;
    --warn-border: #fde68a;
    --warn-ink: #92400e;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg: #141416;
      --card: #1c1c20;
      --border: #2e2e34;
      --subtle: #27272c;
      --ink: #f4f4f5;
      --muted: #a1a1aa;
      --faint: #71717a;
      --accent: #10b981;
      --accent-soft: #064e3b55;
      --accent-border: #065f46;
      --accent-ink: #6ee7b7;
      --bar-primary: #e4e4e7;
      --bar-secondary: #71717a;
      --warn-bg: #451a0355;
      --warn-border: #78350f;
      --warn-ink: #fcd34d;
    }
  }
  :root[data-theme="dark"] {
    --bg: #141416;
    --card: #1c1c20;
    --border: #2e2e34;
    --subtle: #27272c;
    --ink: #f4f4f5;
    --muted: #a1a1aa;
    --faint: #71717a;
    --accent: #10b981;
    --accent-soft: #064e3b55;
    --accent-border: #065f46;
    --accent-ink: #6ee7b7;
    --bar-primary: #e4e4e7;
    --bar-secondary: #71717a;
    --warn-bg: #451a0355;
    --warn-border: #78350f;
    --warn-ink: #fcd34d;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: auto;
    background: var(--bg);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
    font-size: 13px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  body {
    padding: 12px;
  }
  #root {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px 16px;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .sub {
    color: var(--muted);
    font-size: 12px;
  }
`;

const SHARED_BRIDGE_JS = `
  function esc(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function safeHttpUrl(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!/^https?:\\/\\//i.test(trimmed)) return "";
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
    } catch {
      return "";
    }
  }

  function extractStructuredPayload(msg) {
    if (!msg || typeof msg !== "object") return null;
    const params = msg.params && typeof msg.params === "object" ? msg.params : msg;
    if (params.structuredContent && typeof params.structuredContent === "object") {
      return params.structuredContent;
    }
    if (params.result && typeof params.result === "object") {
      if (params.result.structuredContent && typeof params.result.structuredContent === "object") {
        return params.result.structuredContent;
      }
      if (Array.isArray(params.result.content)) {
        const parsed = parseTextContent(params.result.content);
        if (parsed) return parsed;
      }
    }
    if (Array.isArray(params.content)) {
      const parsed = parseTextContent(params.content);
      if (parsed) return parsed;
    }
    if (params.title || params.return_url || params.groups || params.monthly || params.applied) {
      return params;
    }
    return null;
  }

  function parseTextContent(content) {
    const txt = content.find((c) => c && c.type === "text" && typeof c.text === "string");
    if (!txt) return null;
    try {
      const parsed = JSON.parse(txt.text);
      return parsed && typeof parsed === "object" ? parsed : { fallback_text: txt.text };
    } catch {
      return { fallback_text: txt.text };
    }
  }

  function createMcpAppBridge(appName, onPayload, onToolInput) {
    let lastReportedHeight = 0;
    let resizeFrame = 0;
    let initializedSent = false;
    let rpcId = 2;

    function measureHeight() {
      const root = document.getElementById("root");
      const rootRect = root ? root.getBoundingClientRect().height + 24 : 0;
      const bodyHeight = document.body ? document.body.scrollHeight : 0;
      const docHeight = document.documentElement ? document.documentElement.scrollHeight : 0;
      return Math.ceil(Math.max(rootRect, bodyHeight, docHeight));
    }

    function sendSize(force) {
      if (!window.parent || window.parent === window) return;
      const height = measureHeight();
      if (height <= 0) return;
      if (!force && height === lastReportedHeight) return;
      lastReportedHeight = height;
      window.parent.postMessage({
        jsonrpc: "2.0",
        method: "ui/notifications/size-changed",
        params: { height: height }
      }, "*");
    }

    function scheduleSize(force) {
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(function() {
        resizeFrame = 0;
        sendSize(force);
      });
    }

    function notifyInitialized() {
      if (initializedSent || !window.parent || window.parent === window) return;
      initializedSent = true;
      window.parent.postMessage({
        jsonrpc: "2.0",
        method: "ui/notifications/initialized",
        params: {}
      }, "*");
      scheduleSize(true);
    }

    function applyHostContext(ctx) {
      if (!ctx || typeof ctx !== "object") return;
      if (ctx.theme === "dark" || ctx.theme === "light") {
        document.documentElement.dataset.theme = ctx.theme;
      }
    }

    function openExternal(url) {
      const safe = safeHttpUrl(url);
      if (!safe) return;
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: rpcId++,
          method: "ui/open-link",
          params: { url: safe }
        }, "*");
      }
    }

    window.addEventListener("message", function(event) {
      const data = event.data;
      if (!data || typeof data !== "object") return;

      if (data.id === 1 && data.result && typeof data.result === "object") {
        applyHostContext(data.result.hostContext);
        notifyInitialized();
        return;
      }

      if (data.method === "ui/notifications/host-context-changed") {
        applyHostContext(data.params);
        scheduleSize(false);
        return;
      }

      if (data.method === "ui/notifications/tool-input" && typeof onToolInput === "function") {
        onToolInput(data.params && data.params.arguments ? data.params.arguments : data.params);
        scheduleSize(true);
        return;
      }

      if (
        data.method === "ui/notifications/tool-result" ||
        data.type === "tool-result" ||
        data.type === "mcp/tool-result"
      ) {
        const payload = extractStructuredPayload(data);
        if (payload) {
          onPayload(payload);
          scheduleSize(true);
          setTimeout(function() { sendSize(true); }, 60);
          setTimeout(function() { sendSize(true); }, 200);
        }
      }
    });

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(function() { scheduleSize(false); });
      if (document.body) ro.observe(document.body);
      const root = document.getElementById("root");
      if (root) ro.observe(root);
    }

    if (typeof MutationObserver !== "undefined") {
      const root = document.getElementById("root");
      if (root) {
        const mo = new MutationObserver(function() { scheduleSize(false); });
        mo.observe(root, { childList: true, subtree: true });
      }
    }

    window.addEventListener("load", function() {
      sendSize(true);
      setTimeout(function() { sendSize(true); }, 80);
    });

    // OpenAI Apps SDK fallback when embedded in ChatGPT without SEP-1865 tool-result event.
    if (window.openai && window.openai.toolOutput && typeof window.openai.toolOutput === "object") {
      onPayload(window.openai.toolOutput);
      scheduleSize(true);
    }

    if (window.parent && window.parent !== window) {
      window.parent.postMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "ui/initialize",
        params: {
          appInfo: { name: appName, version: "1.0.0" },
          appCapabilities: {},
          protocolVersion: "2026-01-26"
        }
      }, "*");
      setTimeout(notifyInitialized, 120);
      scheduleSize(true);
    }

    return { sendSize: sendSize, scheduleSize: scheduleSize, openExternal: openExternal };
  }
`;

export function renderViewWidgetHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Anarchist Banker View</title>
  <style>
    ${SHARED_BASE_CSS}
    .head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .title-wrap { min-width: 0; flex: 1; }
    h1 {
      margin: 0;
      font-size: 16px;
      font-weight: 650;
      letter-spacing: -0.015em;
    }
    .period-pill {
      display: inline-block;
      margin-top: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--subtle);
      color: var(--muted);
      font-size: 11px;
      font-weight: 500;
    }
    .total-wrap { text-align: right; }
    .total {
      font-size: 21px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      line-height: 1.15;
    }
    .versus {
      font-size: 12px;
      color: var(--muted);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .warnings {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 10px;
    }
    .warn-pill {
      padding: 3px 8px;
      border-radius: 6px;
      background: var(--warn-bg);
      border: 1px solid var(--warn-border);
      color: var(--warn-ink);
      font-size: 11px;
    }
    h2 {
      margin: 0 0 10px;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--faint);
      font-weight: 600;
    }
    .months {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      height: 124px;
      padding-top: 14px;
    }
    .m-col {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      height: 100%;
      justify-content: flex-end;
    }
    .m-bars {
      width: 100%;
      flex: 1;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      gap: 3px;
      min-height: 12px;
    }
    .m-bar {
      width: 100%;
      max-width: 38px;
      background: var(--accent);
      border-radius: 5px 5px 2px 2px;
      min-height: 3px;
    }
    .m-bar.empty {
      background: var(--subtle);
      min-height: 3px;
    }
    .m-bar.cmp {
      background: var(--bar-secondary);
      max-width: 18px;
    }
    .m-val {
      font-size: 10px;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .m-lbl {
      font-size: 10.5px;
      color: var(--faint);
      white-space: nowrap;
    }
    .bars {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .bar-row {
      display: grid;
      grid-template-columns: minmax(90px, 140px) 1fr auto;
      gap: 10px;
      align-items: center;
    }
    .bar-label {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-weight: 500;
    }
    .bar-count {
      color: var(--faint);
      font-weight: 400;
      font-size: 11px;
      margin-left: 4px;
    }
    .bar-track {
      height: 8px;
      background: var(--subtle);
      border-radius: 999px;
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      background: var(--bar-primary);
      border-radius: 999px;
    }
    .bar-val {
      text-align: right;
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    th {
      text-align: left;
      font-size: 11px;
      font-weight: 600;
      color: var(--faint);
      border-bottom: 1px solid var(--border);
      padding: 5px 6px;
    }
    td {
      padding: 6px;
      border-bottom: 1px solid var(--subtle);
      vertical-align: top;
    }
    tr:last-child td { border-bottom: 0; }
    .right { text-align: right; white-space: nowrap; }
    .cat-tag {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 5px;
      background: var(--subtle);
      color: var(--muted);
      font-size: 11px;
    }
    .fallback {
      white-space: pre-wrap;
      color: var(--muted);
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="card">
      <h1>Anarchist Banker View</h1>
      <div class="sub" style="margin-top:4px;">Loading household financial view…</div>
    </div>
  </div>
  <script>
    ${SHARED_BRIDGE_JS}

    function shortMonth(ym) {
      if (typeof ym !== "string" || ym.length < 7) return String(ym ?? "");
      const m = Number(ym.slice(5, 7));
      const names = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
      return (names[m - 1] || ym.slice(5, 7)) + " " + ym.slice(2, 4);
    }

    function compactAmount(amount) {
      if (!amount) return "—";
      return String(amount).replace(/^[A-Z]{3}\\s+/, "");
    }

    function renderView(payload) {
      const root = document.getElementById("root");
      if (!payload || typeof payload !== "object") return;

      if (payload.fallback_text && !payload.title && !payload.groups && !payload.monthly) {
        root.innerHTML =
          '<div class="card"><h1>Anarchist Banker View</h1><div class="fallback" style="margin-top:8px;">' +
          esc(payload.fallback_text) +
          '</div></div>';
        return;
      }

      const title = payload.title || "Household View";
      const total = payload.total_formatted || "—";
      const cmpTotal = payload.comparison_total_formatted || "";
      const period = payload.period || (payload.view ? payload.view.from + " – " + payload.view.to : "");
      const count = typeof payload.count === "number" ? payload.count : 0;
      const summary = payload.summary || (count + " matching entries");
      const months = Array.isArray(payload.monthly) ? payload.monthly : [];
      const groups = Array.isArray(payload.groups) ? payload.groups : [];
      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const warnings = [];
      if (Array.isArray(payload.warnings)) {
        for (const w of payload.warnings) if (w) warnings.push(String(w));
      } else if (Array.isArray(payload.source_gaps)) {
        for (const g of payload.source_gaps.slice(0, 3)) if (g) warnings.push(String(g));
      }

      const maxMonth = Math.max(
        1,
        ...months.map((m) => Math.max(Math.abs(Number(m.cents) || 0), Math.abs(Number(m.comparison_cents) || 0)))
      );

      // Group breakdowns by kind (Categories / Merchants / Accounts)
      const byKind = new Map();
      for (const g of groups) {
        const k = g.by || "Breakdown";
        if (!byKind.has(k)) byKind.set(k, []);
        byKind.get(k).push(g);
      }

      let html =
        '<div class="card">' +
          '<div class="head">' +
            '<div class="title-wrap">' +
              '<h1>' + esc(title) + '</h1>' +
              (period ? '<span class="period-pill num">' + esc(period) + '</span>' : '') +
            '</div>' +
            '<div class="total-wrap">' +
              '<div class="total">' + esc(total) + '</div>' +
              (cmpTotal ? '<div class="versus">vs ' + esc(cmpTotal) + '</div>' : '') +
            '</div>' +
          '</div>' +
          '<div class="sub" style="margin-top:8px;">' + esc(summary) + '</div>' +
          (warnings.length
            ? '<div class="warnings">' + warnings.slice(0, 4).map((w) => '<span class="warn-pill">' + esc(w) + '</span>').join("") + '</div>'
            : '') +
        '</div>';

      if (months.length > 0) {
        const visibleMonths = months.slice(-12);
        html +=
          '<div class="card">' +
            '<h2>Monthly Trend</h2>' +
            '<div class="months">' +
              visibleMonths.map((m) => {
                const val = Math.abs(Number(m.cents) || 0);
                const pct = val > 0 ? Math.max(6, Math.round((val / maxMonth) * 100)) : 4;
                const cmpVal = Math.abs(Number(m.comparison_cents) || 0);
                const cmpPct = cmpVal > 0 ? Math.max(6, Math.round((cmpVal / maxMonth) * 100)) : 0;
                return (
                  '<div class="m-col">' +
                    '<div class="m-val mono">' + esc(m.amount ? compactAmount(m.amount) : "0") + '</div>' +
                    '<div class="m-bars">' +
                      '<div class="m-bar' + (val === 0 ? ' empty' : '') + '" style="height:' + pct + '%" title="' + esc(m.date + ': ' + (m.amount || '0')) + '"></div>' +
                      (cmpPct ? '<div class="m-bar cmp" style="height:' + cmpPct + '%" title="' + esc('Comparison: ' + (m.comparison || '0')) + '"></div>' : '') +
                    '</div>' +
                    '<div class="m-lbl num">' + esc(shortMonth(m.date)) + '</div>' +
                  '</div>'
                );
              }).join("") +
            '</div>' +
          '</div>';
      }

      for (const [kind, list] of byKind.entries()) {
        const top = list.slice(0, 8);
        const maxG = Math.max(1, ...top.map((g) => Math.abs(Number(g.cents) || 0)));
        html +=
          '<div class="card">' +
            '<h2>' + esc(kind) + '</h2>' +
            '<div class="bars">' +
              top.map((g) => {
                const pct = Math.max(3, Math.round((Math.abs(Number(g.cents) || 0) / maxG) * 100));
                const cnt = typeof g.count === "number" ? '<span class="bar-count">' + g.count + '</span>' : '';
                return (
                  '<div class="bar-row">' +
                    '<div class="bar-label" title="' + esc(g.name) + '">' + esc(g.name) + cnt + '</div>' +
                    '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
                    '<div class="bar-val mono">' + esc(g.amount) + '</div>' +
                  '</div>'
                );
              }).join("") +
            '</div>' +
          '</div>';
      }

      if (entries.length > 0) {
        html +=
          '<div class="card">' +
            '<h2>Matching Entries</h2>' +
            '<table>' +
              '<thead><tr><th>Date</th><th>Payee</th><th>Category</th><th class="right">Amount</th></tr></thead>' +
              '<tbody>' +
                entries.slice(0, 8).map((e) => (
                  '<tr>' +
                    '<td class="mono">' + esc(e.date) + '</td>' +
                    '<td>' + esc(e.payee || e.description) + '</td>' +
                    '<td><span class="cat-tag">' + esc(e.category || "Uncategorised") + '</span></td>' +
                    '<td class="right mono">' + esc(e.chf && e.chf !== "—" ? e.chf : e.amount) + '</td>' +
                  '</tr>'
                )).join("") +
              '</tbody>' +
            '</table>' +
          '</div>';
      }

      root.innerHTML = html;
    }

    createMcpAppBridge("banker-view", renderView, function(args) {
      if (!args || typeof args !== "object") return;
      const root = document.getElementById("root");
      const label = [args.subject, args.measure].filter(Boolean).join(" ") || "Household View";
      const span = args.from && args.to ? args.from + " – " + args.to : "";
      root.innerHTML =
        '<div class="card"><h1>' + esc(label) + '</h1>' +
        '<div class="sub" style="margin-top:4px;">Calculating ' + esc(span) + '…</div></div>';
    });
  </script>
</body>
</html>`;
}

export function renderHandoffWidgetHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Anarchist Banker Handoff</title>
  <style>
    ${SHARED_BASE_CSS}
    .status-row {
      display: flex;
      align-items: flex-start;
      gap: 12px;
    }
    .check-badge {
      width: 32px;
      height: 32px;
      border-radius: 999px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      font-weight: 700;
      flex-shrink: 0;
      margin-top: 1px;
    }
    .title-col { min-width: 0; flex: 1; }
    h1 {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -0.01em;
    }
    .summary {
      margin-top: 4px;
      color: var(--muted);
      font-size: 12.5px;
    }
    .progress-wrap {
      margin-top: 12px;
      padding: 10px 12px;
      background: var(--subtle);
      border-radius: 8px;
    }
    .progress-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 6px;
    }
    .progress-track {
      height: 8px;
      background: var(--border);
      border-radius: 999px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      background: var(--accent);
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .items-list {
      margin-top: 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      border-top: 1px solid var(--subtle);
      padding-top: 10px;
    }
    .item-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      padding: 3px 0;
    }
    .item-name {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .item-tag {
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--subtle);
      color: var(--muted);
      font-size: 11px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .item-tag.track {
      background: var(--accent-soft);
      color: var(--accent-ink);
    }
    .cta-row {
      margin-top: 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .btn-primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 9px 15px;
      border-radius: 8px;
      background: var(--accent);
      color: #ffffff;
      font-weight: 600;
      font-size: 13px;
      text-decoration: none;
      border: 0;
      cursor: pointer;
    }
    .btn-primary:hover { filter: brightness(0.95); }
    .url-box {
      margin-top: 10px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      background: var(--subtle);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    .url-text {
      flex: 1;
      min-width: 0;
      font-size: 11px;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .btn-copy {
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--ink);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      flex-shrink: 0;
    }
    .undo-note {
      margin-top: 8px;
      font-size: 11px;
      color: var(--faint);
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="card">
      <div class="status-row">
        <div class="check-badge">&#10003;</div>
        <div class="title-col">
          <h1>Saving to Anarchist Banker…</h1>
          <div class="summary">Waiting for write confirmation…</div>
        </div>
      </div>
    </div>
  </div>
  <script>
    ${SHARED_BRIDGE_JS}

    let bridge = null;

    function copyText(text, btn) {
      function markCopied() {
        const orig = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(function() { btn.textContent = orig; }, 1400);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(markCopied).catch(function() {
          fallbackCopy(text, markCopied);
        });
      } else {
        fallbackCopy(text, markCopied);
      }
    }

    function fallbackCopy(text, onDone) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        onDone();
      } catch {
        // Ignore clipboard failure in restricted iframes.
      }
      document.body.removeChild(ta);
    }

    function renderHandoff(payload) {
      const root = document.getElementById("root");
      if (!payload || typeof payload !== "object") return;

      const returnUrl = safeHttpUrl(payload.return_url || payload.returnUrl || "");
      const totalItems = Number(payload.total_items) || 0;
      const processedItems = Number(payload.processed_items) || 0;
      const remainingItems = Number(payload.remaining_items) || 0;
      const isComplete = payload.status === "completed" || remainingItems === 0;
      const title =
        payload.title ||
        (isComplete
          ? "Saved to Anarchist Banker"
          : "Batch saved — " + processedItems + " / " + (totalItems || processedItems + remainingItems) + " done");
      const summary = payload.summary || payload.message || payload.fallback_text || "Changes synced back to your household ledger.";

      const previewRows = [];
      if (Array.isArray(payload.applied)) {
        for (const item of payload.applied.slice(0, 6)) {
          if (item && item.payee && item.category) {
            previewRows.push({
              left: item.payee,
              right: item.category,
              tone: "track"
            });
          } else if (item && item.payee && item.action) {
            previewRows.push({
              left: item.payee,
              right: item.action === "track"
                ? ("Track" + (item.cadence ? " · " + item.cadence : ""))
                : "Ignore",
              tone: item.action === "track" ? "track" : ""
            });
          }
        }
      } else if (payload.mapping && typeof payload.mapping === "object") {
        for (const [role, col] of Object.entries(payload.mapping)) {
          if (col) previewRows.push({ left: role, right: String(col), tone: "track" });
        }
      }

      const denom = totalItems > 0 ? totalItems : processedItems + remainingItems;
      const showProgress = denom > 1;
      const pct = denom > 0 ? Math.min(100, Math.round((processedItems / denom) * 100)) : 100;

      root.innerHTML =
        '<div class="card">' +
          '<div class="status-row">' +
            '<div class="check-badge">' + (isComplete ? "&#10003;" : "&#8635;") + '</div>' +
            '<div class="title-col">' +
              '<h1>' + esc(title) + '</h1>' +
              '<div class="summary">' + esc(summary) + '</div>' +
            '</div>' +
          '</div>' +
          (showProgress
            ? '<div class="progress-wrap">' +
                '<div class="progress-meta num">' +
                  '<span>' + esc(processedItems + ' / ' + denom + ' done') + '</span>' +
                  '<span>' + esc(remainingItems > 0 ? remainingItems + ' remaining' : 'All complete') + '</span>' +
                '</div>' +
                '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
              '</div>'
            : '') +
          (previewRows.length
            ? '<div class="items-list">' +
                previewRows.map((r) => (
                  '<div class="item-row">' +
                    '<span class="item-name">' + esc(r.left) + '</span>' +
                    '<span class="item-tag' + (r.tone ? ' ' + r.tone : '') + '">' + esc(r.right) + '</span>' +
                  '</div>'
                )).join("") +
              '</div>'
            : '') +
          (returnUrl
            ? '<div class="cta-row">' +
                '<a id="return-link" class="btn-primary" href="' + esc(returnUrl) + '" target="_blank" rel="noopener noreferrer">' +
                  (remainingItems > 0 ? 'Return to Anarchist Banker (Next Batch) &#8594;' : 'Return to Anarchist Banker &#8594;') +
                '</a>' +
              '</div>' +
              '<div class="url-box">' +
                '<span class="url-text mono">' + esc(returnUrl) + '</span>' +
                '<button type="button" id="copy-url-btn" class="btn-copy">Copy link</button>' +
              '</div>'
            : '') +
          '<div class="undo-note">Synced live to your household database. Every write can be undone inside Anarchist Banker.</div>' +
        '</div>';

      const linkEl = document.getElementById("return-link");
      if (linkEl && returnUrl && bridge) {
        linkEl.addEventListener("click", function() {
          bridge.openExternal(returnUrl);
        });
      }
      const copyBtn = document.getElementById("copy-url-btn");
      if (copyBtn && returnUrl) {
        copyBtn.addEventListener("click", function() {
          copyText(returnUrl, copyBtn);
        });
      }
    }

    bridge = createMcpAppBridge("banker-handoff", renderHandoff);
  </script>
</body>
</html>`;
}
