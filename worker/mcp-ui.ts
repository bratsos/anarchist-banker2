export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const VIEW_WIDGET_URI = "ui://banker/view";
export const HANDOFF_WIDGET_URI = "ui://banker/handoff";
export const REVIEW_CATEGORIES_WIDGET_URI = "ui://banker/review-categories";
export const LAYOUT_PREVIEW_WIDGET_URI = "ui://banker/layout-preview";
export const RECURRING_WIDGET_URI = "ui://banker/recurring";

const SHARED_BASE_CSS = `
  :root {
    color-scheme: light;
    --bg: #f7f7f8;
    --card: #ffffff;
    --border: #e5e5e5;
    --border-strong: #d4d4d8;
    --subtle: #f4f4f5;
    --subtle-hover: #ececef;
    --input-bg: #ffffff;
    --ink: #111111;
    --muted: #52525b;
    --faint: #71717a;
    --brand: #D97757;
    --brand-hover: #c96848;
    --brand-soft: #fdf2ee;
    --brand-border: #f3cfc2;
    --brand-ink: #9a3e20;
    --accent: #047857;
    --accent-soft: #ecfdf5;
    --accent-border: #a7f3d0;
    --accent-ink: #065f46;
    --bar-primary: #111111;
    --bar-secondary: #a1a1aa;
    --warn-bg: #fffbeb;
    --warn-border: #fde68a;
    --warn-ink: #92400e;
    --err-bg: #fef2f2;
    --err-border: #fecaca;
    --err-ink: #b91c1c;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --bg: #111113;
      --card: #18181b;
      --border: #2c2c34;
      --border-strong: #3f3f46;
      --subtle: #232329;
      --subtle-hover: #2c2c34;
      --input-bg: #1e1e24;
      --ink: #f4f4f5;
      --muted: #a1a1aa;
      --faint: #71717a;
      --brand: #e38869;
      --brand-hover: #ea987c;
      --brand-soft: rgba(217, 119, 87, 0.16);
      --brand-border: rgba(217, 119, 87, 0.36);
      --brand-ink: #f6b59e;
      --accent: #10b981;
      --accent-soft: rgba(16, 185, 129, 0.14);
      --accent-border: rgba(16, 185, 129, 0.34);
      --accent-ink: #6ee7b7;
      --bar-primary: #e4e4e7;
      --bar-secondary: #71717a;
      --warn-bg: rgba(245, 158, 11, 0.12);
      --warn-border: rgba(245, 158, 11, 0.34);
      --warn-ink: #fcd34d;
      --err-bg: rgba(239, 68, 68, 0.14);
      --err-border: rgba(239, 68, 68, 0.34);
      --err-ink: #fca5a5;
      --shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
    }
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #111113;
    --card: #18181b;
    --border: #2c2c34;
    --border-strong: #3f3f46;
    --subtle: #232329;
    --subtle-hover: #2c2c34;
    --input-bg: #1e1e24;
    --ink: #f4f4f5;
    --muted: #a1a1aa;
    --faint: #71717a;
    --brand: #e38869;
    --brand-hover: #ea987c;
    --brand-soft: rgba(217, 119, 87, 0.16);
    --brand-border: rgba(217, 119, 87, 0.36);
    --brand-ink: #f6b59e;
    --accent: #10b981;
    --accent-soft: rgba(16, 185, 129, 0.14);
    --accent-border: rgba(16, 185, 129, 0.34);
    --accent-ink: #6ee7b7;
    --bar-primary: #e4e4e7;
    --bar-secondary: #71717a;
    --warn-bg: rgba(245, 158, 11, 0.12);
    --warn-border: rgba(245, 158, 11, 0.34);
    --warn-ink: #fcd34d;
    --err-bg: rgba(239, 68, 68, 0.14);
    --err-border: rgba(239, 68, 68, 0.34);
    --err-ink: #fca5a5;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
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
    box-shadow: var(--shadow);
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
  .status-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .status-left {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
    flex: 1;
  }
  .check-badge {
    width: 28px;
    height: 28px;
    border-radius: 999px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    color: var(--accent);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    font-weight: 700;
    flex-shrink: 0;
    margin-top: 1px;
  }
  .check-badge.neutral {
    background: var(--subtle);
    border-color: var(--border);
    color: var(--muted);
  }
  .title-col { min-width: 0; flex: 1; }
  .card-title {
    margin: 0;
    font-size: 14.5px;
    font-weight: 650;
    letter-spacing: -0.015em;
    color: var(--ink);
  }
  .card-sub {
    margin-top: 2px;
    color: var(--muted);
    font-size: 12px;
  }
  .head-badges {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex-shrink: 0;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 550;
    background: var(--subtle);
    border: 1px solid var(--border);
    color: var(--muted);
    white-space: nowrap;
  }
  .pill-brand {
    background: var(--brand-soft);
    border-color: var(--brand-border);
    color: var(--brand-ink);
  }
  .pill-ok {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent-ink);
  }
  .progress-wrap {
    margin-top: 12px;
    padding: 9px 11px;
    background: var(--subtle);
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  .progress-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    font-weight: 550;
    color: var(--muted);
    margin-bottom: 6px;
  }
  .progress-track {
    height: 6px;
    background: var(--border);
    border-radius: 999px;
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    background: var(--accent);
    border-radius: 999px;
    transition: width 0.2s ease;
  }
  .banner {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    font-size: 12px;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .banner-ok {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent-ink);
  }
  .banner-err {
    background: var(--err-bg);
    border-color: var(--err-border);
    color: var(--err-ink);
  }
  .banner-warn {
    background: var(--warn-bg);
    border-color: var(--warn-border);
    color: var(--warn-ink);
  }
  .banner-body { min-width: 0; flex: 1; }
  .banner-hint {
    margin-top: 2px;
    font-size: 11px;
    opacity: 0.9;
  }
  .banner-close {
    background: transparent;
    border: 0;
    color: inherit;
    font-size: 14px;
    line-height: 1;
    padding: 0 2px;
    cursor: pointer;
    opacity: 0.75;
    flex-shrink: 0;
  }
  .banner-close:hover { opacity: 1; }
  .select {
    appearance: auto;
    height: 30px;
    padding: 0 8px;
    border-radius: 7px;
    border: 1px solid var(--border-strong);
    background: var(--input-bg);
    color: var(--ink);
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    max-width: 100%;
    transition: border-color 0.12s ease, background-color 0.12s ease;
  }
  .select:focus {
    outline: 2px solid var(--brand);
    outline-offset: 1px;
  }
  .select:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .select.dirty {
    border-color: var(--brand);
    background: var(--brand-soft);
  }
  .footer-bar {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .btn-group {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 32px;
    padding: 0 12px;
    border-radius: 8px;
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    text-decoration: none;
    border: 1px solid transparent;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
  }
  .btn:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .btn-brand {
    background: var(--brand);
    color: #ffffff;
  }
  .btn-brand:hover:not(:disabled) {
    background: var(--brand-hover);
  }
  .btn-dark {
    background: var(--ink);
    color: var(--card);
  }
  .btn-dark:hover:not(:disabled) {
    opacity: 0.88;
  }
  .btn-ghost {
    background: var(--card);
    border-color: var(--border-strong);
    color: var(--ink);
  }
  .btn-ghost:hover:not(:disabled) {
    background: var(--subtle);
  }
  .btn-danger-ghost {
    background: transparent;
    border-color: var(--border-strong);
    color: var(--muted);
  }
  .btn-danger-ghost:hover:not(:disabled) {
    background: var(--err-bg);
    border-color: var(--err-border);
    color: var(--err-ink);
  }
  .btn-icon {
    height: 32px;
    padding: 0 9px;
    font-size: 11.5px;
    font-weight: 500;
    background: var(--subtle);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .btn-icon:hover:not(:disabled) {
    background: var(--subtle-hover);
    color: var(--ink);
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
      if (parsed.protocol === "https:") return parsed.toString();
      if (
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
      ) {
        return parsed.toString();
      }
      return "";
    } catch {
      return "";
    }
  }

  function copyText(text, btn) {
    if (!text) return;
    function markCopied() {
      if (!btn) return;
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

  function parseTextContent(content) {
    if (!Array.isArray(content)) return null;
    const txt = content.find(function(c) { return c && c.type === "text" && typeof c.text === "string"; });
    if (!txt) return null;
    try {
      const parsed = JSON.parse(txt.text);
      return parsed && typeof parsed === "object" ? parsed : { fallback_text: txt.text };
    } catch {
      return { fallback_text: txt.text };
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
    if (
      params.title ||
      params.return_url ||
      params.groups ||
      params.monthly ||
      params.applied ||
      params.applied_items ||
      params.available_categories ||
      params.headers ||
      params.sample_rows ||
      params.mapping ||
      params.items ||
      params.job_id !== undefined
    ) {
      return params;
    }
    return null;
  }

  function extractToolError(result) {
    if (!result || typeof result !== "object") return "Tool call failed.";
    if (result.structuredContent && typeof result.structuredContent.error === "string") {
      return result.structuredContent.error;
    }
    const parsed = parseTextContent(result.content);
    if (parsed && typeof parsed.error === "string") return parsed.error;
    if (parsed && typeof parsed.fallback_text === "string" && parsed.fallback_text.trim()) {
      return parsed.fallback_text.trim();
    }
    return "Tool call returned an error.";
  }

  function createMcpAppBridge(appName, onPayload, onToolInput) {
    let lastReportedHeight = 0;
    let resizeTimer = 0;
    let resizeFrame = 0;
    let initializedSent = false;
    let rpcId = 2;
    const pendingRpc = new Map();
    const pendingOpenLinks = new Map();

    function measureHeight() {
      const bodyRect = document.body ? document.body.getBoundingClientRect().height : 0;
      const bodyOffset = document.body ? document.body.offsetHeight : 0;
      const contentHeight = Math.max(bodyRect, bodyOffset);
      if (contentHeight > 0) return Math.ceil(contentHeight);
      const docHeight = document.documentElement ? document.documentElement.scrollHeight : 0;
      return Math.ceil(docHeight);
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
      if (resizeTimer) clearTimeout(resizeTimer);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeTimer = setTimeout(function() {
        resizeTimer = 0;
        resizeFrame = requestAnimationFrame(function() {
          resizeFrame = 0;
          sendSize(Boolean(force));
        });
      }, force ? 0 : 32);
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
      const inner = ctx.hostContext && typeof ctx.hostContext === "object" ? ctx.hostContext : ctx;
      if (inner.theme === "dark" || inner.theme === "light") {
        document.documentElement.dataset.theme = inner.theme;
        document.documentElement.style.colorScheme = inner.theme;
      }
    }

    function openExternal(url) {
      const safe = safeHttpUrl(url);
      if (!safe) return false;
      if (window.parent && window.parent !== window) {
        const id = rpcId++;
        const timer = setTimeout(function() {
          pendingOpenLinks.delete(id);
        }, 5000);
        pendingOpenLinks.set(id, { url: safe, timer: timer });
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: id,
          method: "ui/open-link",
          params: { url: safe }
        }, "*");
        return true;
      }
      return false;
    }

    function callTool(name, args) {
      return new Promise(function(resolve, reject) {
        const safeArgs = args && typeof args === "object" ? args : {};
        if (window.parent && window.parent !== window) {
          const id = rpcId++;
          const timer = setTimeout(function() {
            if (!pendingRpc.has(id)) return;
            pendingRpc.delete(id);
            reject(new Error("Request timed out after 15s. Your AI client may not support inline app tool calls."));
          }, 15000);
          pendingRpc.set(id, { resolve: resolve, reject: reject, timer: timer });
          window.parent.postMessage({
            jsonrpc: "2.0",
            id: id,
            method: "tools/call",
            params: {
              name: name,
              arguments: safeArgs
            }
          }, "*");
          return;
        }
        if (window.openai && typeof window.openai.callTool === "function") {
          let settled = false;
          const timer = setTimeout(function() {
            if (settled) return;
            settled = true;
            reject(new Error("Request timed out after 15s."));
          }, 15000);
          Promise.resolve(window.openai.callTool(name, safeArgs)).then(function(res) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (res && res.isError) {
              reject(new Error(extractToolError(res)));
              return;
            }
            resolve({ raw: res, structured: extractStructuredPayload(res) || res || {} });
          }).catch(function(err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err || "Tool call failed.")));
          });
          return;
        }
        reject(new Error("No MCP host connection available to execute '" + name + "'."));
      });
    }

    function wireReturnLink(linkEl, copyBtn, url) {
      const safe = safeHttpUrl(url);
      if (linkEl && safe) {
        linkEl.addEventListener("click", function(event) {
          if (window.parent && window.parent !== window) {
            event.preventDefault();
            openExternal(safe);
          }
        });
      }
      if (copyBtn && safe) {
        copyBtn.addEventListener("click", function() {
          copyText(safe, copyBtn);
        });
      }
    }

    window.addEventListener("message", function(event) {
      const data = event.data;
      if (!data || typeof data !== "object") return;

      if (data.id === 1 && data.result && typeof data.result === "object") {
        applyHostContext(data.result.hostContext || data.result);
        notifyInitialized();
        return;
      }

      if (data.id !== undefined && data.id !== null && pendingOpenLinks.has(data.id)) {
        const openReq = pendingOpenLinks.get(data.id);
        pendingOpenLinks.delete(data.id);
        clearTimeout(openReq.timer);
        if (data.error || (data.result && data.result.isError)) {
          try {
            window.open(openReq.url, "_blank", "noopener,noreferrer");
          } catch {
            // Sandboxed frame without popups.
          }
        }
        return;
      }

      if (data.id !== undefined && data.id !== null && pendingRpc.has(data.id)) {
        const pending = pendingRpc.get(data.id);
        pendingRpc.delete(data.id);
        clearTimeout(pending.timer);
        if (data.error) {
          const errMsg =
            typeof data.error === "object" && typeof data.error.message === "string"
              ? data.error.message
              : "Host rejected tool call.";
          pending.reject(new Error(errMsg));
          return;
        }
        const res = data.result;
        if (res && typeof res === "object" && res.isError) {
          pending.reject(new Error(extractToolError(res)));
          return;
        }
        pending.resolve({
          raw: res,
          structured: extractStructuredPayload(res) || (res && typeof res === "object" ? res : {})
        });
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
        mo.observe(root, { childList: true, subtree: true, attributes: true });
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
    window.addEventListener("openai:set_globals", function() {
      if (window.openai && window.openai.theme) {
        applyHostContext({ theme: window.openai.theme });
      }
      if (window.openai && window.openai.toolOutput && typeof window.openai.toolOutput === "object") {
        onPayload(window.openai.toolOutput);
        scheduleSize(true);
      }
    });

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

    return {
      sendSize: sendSize,
      scheduleSize: scheduleSize,
      openExternal: openExternal,
      callTool: callTool,
      wireReturnLink: wireReturnLink
    };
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
      const list = Array.isArray(payload.applied_items)
        ? payload.applied_items
        : Array.isArray(payload.applied)
          ? payload.applied
          : Array.isArray(payload.items)
            ? payload.items
            : [];
      if (list.length > 0) {
        for (const item of list.slice(0, 6)) {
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

      if (bridge && returnUrl) {
        bridge.wireReturnLink(
          document.getElementById("return-link"),
          document.getElementById("copy-url-btn"),
          returnUrl
        );
      }
    }

    bridge = createMcpAppBridge("banker-handoff", renderHandoff);
  </script>
</body>
</html>`;
}

export function renderReviewCategoriesWidgetHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Anarchist Banker — Review Categories</title>
  <style>
    ${SHARED_BASE_CSS}
    .rows {
      margin-top: 12px;
      border: 1px solid var(--border);
      border-radius: 9px;
      overflow: hidden;
      background: var(--card);
    }
    .cat-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 11px;
      border-bottom: 1px solid var(--border);
      transition: background-color 0.12s ease;
    }
    .cat-row:last-child { border-bottom: 0; }
    .cat-row.is-dirty { background: var(--brand-soft); }
    .cat-row.is-undone { opacity: 0.52; }
    .row-info {
      min-width: 0;
      flex: 1;
    }
    .row-top {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .payee-name {
      font-weight: 600;
      font-size: 12.5px;
      color: var(--ink);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }
    .web-badge {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 550;
      background: var(--brand-soft);
      border: 1px solid var(--brand-border);
      color: var(--brand-ink);
      flex-shrink: 0;
    }
    .edited-badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      background: var(--brand);
      color: #ffffff;
      flex-shrink: 0;
    }
    .row-meta {
      margin-top: 2px;
      font-size: 11.5px;
      color: var(--muted);
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .row-note {
      color: var(--faint);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 320px;
    }
    .cat-select {
      width: 156px;
      flex-shrink: 0;
    }
    @media (max-width: 460px) {
      .cat-row {
        flex-direction: column;
        align-items: stretch;
        gap: 6px;
      }
      .cat-select {
        width: 100%;
      }
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="card">
      <div class="status-head">
        <div class="status-left">
          <div class="check-badge">&#10003;</div>
          <div class="title-col">
            <h1 class="card-title">Applying categories…</h1>
            <div class="card-sub">Syncing categorized payees to Anarchist Banker…</div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script>
    ${SHARED_BRIDGE_JS}

    let bridge = null;
    const state = {
      loaded: false,
      jobId: null,
      items: [],
      categories: [],
      processedItems: 0,
      totalItems: 0,
      remainingItems: 0,
      undoAvailable: true,
      suggestedAt: null,
      returnUrl: "",
      summary: "",
      saving: false,
      undoing: false,
      undone: false,
      banner: null
    };

    function dirtyIndices() {
      const out = [];
      for (let i = 0; i < state.items.length; i++) {
        if (state.items[i].draftCategory !== state.items[i].savedCategory) out.push(i);
      }
      return out;
    }

    function buildCategories(rawAvailable, rawItems) {
      const set = new Set();
      if (Array.isArray(rawAvailable)) {
        for (const c of rawAvailable) {
          if (typeof c === "string" && c.trim()) set.add(c.trim());
        }
      }
      for (const item of rawItems) {
        if (item && typeof item.category === "string" && item.category.trim()) {
          set.add(item.category.trim());
        }
      }
      return Array.from(set).sort(function(a, b) { return a.localeCompare(b); });
    }

    function loadPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      const rawList = Array.isArray(payload.applied_items)
        ? payload.applied_items
        : Array.isArray(payload.applied)
          ? payload.applied
          : [];

      state.loaded = true;
      state.jobId = typeof payload.job_id === "string" && payload.job_id ? payload.job_id : null;
      state.items = rawList
        .filter(function(it) { return it && typeof it.payee === "string" && it.payee.trim(); })
        .map(function(it) {
          const cat = typeof it.category === "string" ? it.category.trim() : "Uncategorised";
          const cnt = typeof it.count === "number"
            ? it.count
            : typeof it.entry_count === "number"
              ? it.entry_count
              : null;
          return {
            payee: it.payee.trim(),
            savedCategory: cat,
            draftCategory: cat,
            confidence: typeof it.confidence === "string" ? it.confidence : "",
            webSearchUsed: Boolean(it.web_search_used),
            count: cnt,
            totalChf: typeof it.total_chf === "string" ? it.total_chf : "",
            note: typeof it.note === "string" ? it.note : ""
          };
        });
      state.categories = buildCategories(payload.available_categories, rawList);
      state.processedItems = Number(payload.processed_items) || state.items.length;
      state.totalItems = Number(payload.total_items) || state.processedItems;
      state.remainingItems = Math.max(0, Number(payload.remaining_items) || 0);
      state.undoAvailable = payload.undo_available !== undefined
        ? Boolean(payload.undo_available)
        : payload.undo_supported !== false;
      state.suggestedAt = typeof payload.suggested_at === "number" ? payload.suggested_at : null;
      state.returnUrl = safeHttpUrl(payload.return_url || payload.returnUrl || "");
      state.summary = typeof payload.summary === "string" ? payload.summary : "";
      state.saving = false;
      state.undoing = false;
      state.undone = false;
      state.banner = null;
      render();
    }

    async function handleSaveEdits() {
      const idxs = dirtyIndices();
      if (!idxs.length || state.saving || state.undoing || state.undone || !bridge) return;
      state.saving = true;
      state.banner = null;
      render();

      const changedItems = idxs.map(function(i) {
        const row = state.items[i];
        return {
          payee: row.payee,
          category: row.draftCategory,
          ...(row.webSearchUsed ? { web_search_used: true } : {}),
          ...(row.note ? { note: row.note } : {})
        };
      });

      try {
        const res = await bridge.callTool("apply_categories", {
          ...(state.jobId ? { job_id: state.jobId } : {}),
          reason: "User edited category inline in MCP App",
          items: changedItems
        });
        for (const i of idxs) {
          state.items[i].savedCategory = state.items[i].draftCategory;
        }
        if (res.structured && typeof res.structured.suggested_at === "number") {
          state.suggestedAt = res.structured.suggested_at;
        }
        state.banner = {
          tone: "ok",
          text: "Saved " + idxs.length + " category edit" + (idxs.length === 1 ? "" : "s") + " to Anarchist Banker."
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not save edits.";
        state.banner = {
          tone: "err",
          text: msg,
          hint: "Your edits are still selected below — try again or edit directly in Anarchist Banker."
        };
      } finally {
        state.saving = false;
        render();
      }
    }

    async function handleUndoBatch() {
      if (!state.undoAvailable || state.undone || state.undoing || state.saving || !bridge) return;
      state.undoing = true;
      state.banner = null;
      render();

      try {
        const args = {
          reason: "User undid category batch inline in MCP App"
        };
        if (state.suggestedAt) args.suggested_at = state.suggestedAt;
        if (state.jobId) args.job_id = state.jobId;
        const res = await bridge.callTool("undo_categories", args);
        const removed = res.structured && typeof res.structured.removed === "number"
          ? res.structured.removed
          : state.items.length;
        state.undone = true;
        state.undoAvailable = false;
        state.banner = {
          tone: "ok",
          text: "Batch undone — reverted " + removed + " label" + (removed === 1 ? "" : "s") + " back to Uncategorised."
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not undo batch.";
        state.banner = {
          tone: "err",
          text: msg,
          hint: "You can also undo this batch with 1 click inside Anarchist Banker."
        };
      } finally {
        state.undoing = false;
        render();
      }
    }

    function render() {
      const root = document.getElementById("root");
      if (!root) return;

      const dirty = dirtyIndices();
      const dirtyCount = dirty.length;
      const denom = state.totalItems > 0 ? state.totalItems : state.processedItems + state.remainingItems;
      const showProgress = denom > 0;
      const pct = denom > 0 ? Math.min(100, Math.round((state.processedItems / denom) * 100)) : 100;
      const headerTitle = state.undone
        ? "Category batch undone"
        : state.remainingItems > 0
          ? "Batch applied"
          : "Categories applied";
      const headerSub = state.undone
        ? "Reverted AI suggestions back to Uncategorised."
        : (state.summary || (state.items.length + " payee" + (state.items.length === 1 ? "" : "s") + " categorized — tweak any category below."));
      const returnLabel = state.remainingItems > 0
        ? "Open next fresh batch in Banker &#8594;"
        : "Return to Anarchist Banker &#8594;";

      let html =
        '<div class="card">' +
          '<div class="status-head">' +
            '<div class="status-left">' +
              '<div class="check-badge' + (state.undone ? ' neutral' : '') + '">' + (state.undone ? "&#8617;" : "&#10003;") + '</div>' +
              '<div class="title-col">' +
                '<h1 class="card-title">' + esc(headerTitle) + '</h1>' +
                '<div class="card-sub">' + esc(headerSub) + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="head-badges">' +
              (dirtyCount > 0 && !state.undone
                ? '<span class="pill pill-brand num">' + esc(dirtyCount + ' unsaved edit' + (dirtyCount === 1 ? '' : 's')) + '</span>'
                : '<span class="pill num">' + esc(state.items.length + ' payee' + (state.items.length === 1 ? '' : 's')) + '</span>') +
            '</div>' +
          '</div>';

      if (showProgress && !state.undone) {
        html +=
          '<div class="progress-wrap">' +
            '<div class="progress-meta num">' +
              '<span>' + esc(state.processedItems + ' / ' + denom + ' categorized') + '</span>' +
              '<span>' + esc(state.remainingItems > 0 ? state.remainingItems + ' left' : 'All complete') + '</span>' +
            '</div>' +
            '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
          '</div>';
      }

      if (state.banner) {
        const cls = state.banner.tone === "err" ? "banner-err" : state.banner.tone === "warn" ? "banner-warn" : "banner-ok";
        html +=
          '<div class="banner ' + cls + '" role="' + (state.banner.tone === "err" ? "alert" : "status") + '">' +
            '<div class="banner-body">' +
              '<div>' + esc(state.banner.text) + '</div>' +
              (state.banner.hint ? '<div class="banner-hint">' + esc(state.banner.hint) + '</div>' : '') +
            '</div>' +
            '<button type="button" id="dismiss-banner-btn" class="banner-close" aria-label="Dismiss">&times;</button>' +
          '</div>';
      }

      if (state.items.length > 0) {
        html += '<div class="rows">';
        for (let i = 0; i < state.items.length; i++) {
          const row = state.items[i];
          const isDirty = row.draftCategory !== row.savedCategory;
          const metaParts = [];
          if (row.count !== null) metaParts.push(row.count + (row.count === 1 ? " txn" : " txns"));
          if (row.totalChf) metaParts.push(row.totalChf);
          html +=
            '<div class="cat-row' + (isDirty && !state.undone ? ' is-dirty' : '') + (state.undone ? ' is-undone' : '') + '">' +
              '<div class="row-info">' +
                '<div class="row-top">' +
                  '<span class="payee-name" title="' + esc(row.payee) + '">' + esc(row.payee) + '</span>' +
                  (row.webSearchUsed ? '<span class="web-badge">Web search</span>' : '') +
                  (isDirty && !state.undone ? '<span class="edited-badge">Edited</span>' : '') +
                '</div>' +
                (metaParts.length || row.note
                  ? '<div class="row-meta">' +
                      (metaParts.length ? '<span class="mono">' + esc(metaParts.join(" · ")) + '</span>' : '') +
                      (row.note ? '<span class="row-note" title="' + esc(row.note) + '">' + esc(row.note) + '</span>' : '') +
                    '</div>'
                  : '') +
              '</div>' +
              '<select class="select cat-select' + (isDirty && !state.undone ? ' dirty' : '') + '" data-idx="' + i + '" aria-label="' + esc("Category for " + row.payee) + '"' + (state.undone || state.saving || state.undoing ? ' disabled' : '') + '>' +
                state.categories.map(function(cat) {
                  return '<option value="' + esc(cat) + '"' + (cat === row.draftCategory ? ' selected' : '') + '>' + esc(cat) + '</option>';
                }).join("") +
              '</select>' +
            '</div>';
        }
        html += '</div>';
      }

      html +=
        '<div class="footer-bar">' +
          '<div class="btn-group">' +
            '<button type="button" id="save-edits-btn" class="btn btn-brand"' + (dirtyCount === 0 || state.saving || state.undoing || state.undone ? ' disabled' : '') + '>' +
              (state.saving
                ? 'Saving…'
                : dirtyCount > 0
                  ? esc('Save edits (' + dirtyCount + ')')
                  : 'Save edits') +
            '</button>' +
            (state.undoAvailable || state.undone
              ? '<button type="button" id="undo-batch-btn" class="btn btn-danger-ghost"' + (state.undone || state.undoing || state.saving ? ' disabled' : '') + '>' +
                  (state.undoing ? 'Undoing…' : state.undone ? 'Batch undone' : 'Undo batch') +
                '</button>'
              : '') +
          '</div>' +
          (state.returnUrl
            ? '<div class="btn-group">' +
                '<a id="return-link" class="btn btn-dark" href="' + esc(state.returnUrl) + '" target="_blank" rel="noopener noreferrer">' +
                  returnLabel +
                '</a>' +
                '<button type="button" id="copy-url-btn" class="btn btn-icon" title="Copy Anarchist Banker link">Copy</button>' +
              '</div>'
            : '') +
        '</div>' +
      '</div>';

      root.innerHTML = html;

      const selects = root.querySelectorAll(".cat-select");
      for (const sel of selects) {
        sel.addEventListener("change", function(event) {
          const target = event.currentTarget;
          const idx = Number(target.getAttribute("data-idx"));
          if (!Number.isInteger(idx) || idx < 0 || idx >= state.items.length) return;
          state.items[idx].draftCategory = target.value;
          state.banner = null;
          render();
        });
      }

      const saveBtn = document.getElementById("save-edits-btn");
      if (saveBtn) saveBtn.addEventListener("click", handleSaveEdits);

      const undoBtn = document.getElementById("undo-batch-btn");
      if (undoBtn) undoBtn.addEventListener("click", handleUndoBatch);

      const dismissBtn = document.getElementById("dismiss-banner-btn");
      if (dismissBtn) {
        dismissBtn.addEventListener("click", function() {
          state.banner = null;
          render();
        });
      }

      if (bridge && state.returnUrl) {
        bridge.wireReturnLink(
          document.getElementById("return-link"),
          document.getElementById("copy-url-btn"),
          state.returnUrl
        );
      }
      if (bridge) bridge.scheduleSize(true);
    }

    bridge = createMcpAppBridge("banker-review-categories", loadPayload, function(args) {
      if (!args || typeof args !== "object" || state.loaded) return;
      const count = Array.isArray(args.items) ? args.items.length : 0;
      const root = document.getElementById("root");
      if (root && count > 0) {
        root.innerHTML =
          '<div class="card"><div class="status-head"><div class="status-left">' +
            '<div class="check-badge">&#10003;</div>' +
            '<div class="title-col"><h1 class="card-title">Applying ' + esc(count) + ' categories…</h1>' +
            '<div class="card-sub">Writing verified labels to Anarchist Banker…</div></div>' +
          '</div></div></div>';
      }
    });
  </script>
</body>
</html>`;
}

export function renderLayoutPreviewWidgetHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Anarchist Banker — Bank Format Mapping</title>
  <style>
    ${SHARED_BASE_CSS}
    .controls-bar {
      margin-top: 12px;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      padding: 9px 11px;
      border-radius: 9px;
      background: var(--subtle);
      border: 1px solid var(--border);
    }
    .ctrl-field {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      font-weight: 550;
      color: var(--muted);
    }
    .ctrl-field .select {
      height: 28px;
      min-width: 128px;
    }
    .table-scroll {
      margin-top: 12px;
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: 9px;
      background: var(--card);
      -webkit-overflow-scrolling: touch;
    }
    table.preview-tbl {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    table.preview-tbl th {
      padding: 8px 9px;
      text-align: left;
      vertical-align: top;
      background: var(--subtle);
      border-bottom: 1px solid var(--border);
      border-right: 1px solid var(--border);
      min-width: 130px;
    }
    table.preview-tbl th:last-child,
    table.preview-tbl td:last-child {
      border-right: 0;
    }
    table.preview-tbl th.col-mapped {
      background: var(--accent-soft);
    }
    table.preview-tbl th.col-dirty {
      background: var(--brand-soft);
    }
    .hdr-name {
      display: block;
      font-size: 11.5px;
      font-weight: 650;
      color: var(--ink);
      margin-bottom: 5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 180px;
    }
    .role-select {
      width: 100%;
      height: 28px;
      font-size: 11.5px;
    }
    table.preview-tbl td {
      padding: 7px 9px;
      border-bottom: 1px solid var(--border);
      border-right: 1px solid var(--border);
      color: var(--ink);
      max-width: 220px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    table.preview-tbl tbody tr:last-child td {
      border-bottom: 0;
    }
    table.preview-tbl td.col-skip {
      color: var(--faint);
      opacity: 0.6;
    }
    table.preview-tbl td.col-num {
      text-align: right;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-variant-numeric: tabular-nums;
    }
    table.preview-tbl td.col-date {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-variant-numeric: tabular-nums;
    }
    .empty-preview {
      margin-top: 10px;
      padding: 12px;
      border: 1px dashed var(--border-strong);
      border-radius: 8px;
      color: var(--muted);
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="card">
      <div class="status-head">
        <div class="status-left">
          <div class="check-badge">&#10003;</div>
          <div class="title-col">
            <h1 class="card-title">Saving bank column mapping…</h1>
            <div class="card-sub">Preparing interactive preview table…</div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script>
    ${SHARED_BRIDGE_JS}

    let bridge = null;
    const ROLE_LABELS = {
      skip: "Skip",
      date: "Date",
      description: "Description",
      amount: "Amount",
      debit: "Debit",
      credit: "Credit",
      currency: "Currency",
      balance: "Balance",
      account: "Account",
      reference: "Reference",
      status: "Status"
    };
    const DEFAULT_ROLES = ["skip", "date", "description", "amount", "debit", "credit", "currency", "balance"];
    const DELIMITER_OPTIONS = [
      { value: ",", label: "Comma (,)" },
      { value: ";", label: "Semicolon (;)" },
      { value: "\\t", label: "Tab (\\\\t)" },
      { value: "pdf", label: "PDF table" },
      { value: "xlsx", label: "Excel (xlsx)" }
    ];
    const DATE_FORMAT_OPTIONS = [
      "DD.MM.YYYY",
      "YYYY-MM-DD",
      "MM/DD/YYYY",
      "DD/MM/YYYY",
      "DD-MM-YYYY"
    ];

    const state = {
      loaded: false,
      jobId: null,
      fileName: "statement.csv",
      headers: [],
      sampleRows: [],
      availableRoles: DEFAULT_ROLES.slice(),
      savedRoles: [],
      draftRoles: [],
      savedDelimiter: ",",
      draftDelimiter: ",",
      savedDateFormat: "DD.MM.YYYY",
      draftDateFormat: "DD.MM.YYYY",
      returnUrl: "",
      saving: false,
      banner: null
    };

    function roleLabel(role) {
      return ROLE_LABELS[role] || (role.charAt(0).toUpperCase() + role.slice(1));
    }

    function inferDateFormat(dateFormat, dateOrder) {
      if (typeof dateFormat === "string" && dateFormat.trim()) return dateFormat.trim();
      if (dateOrder === "ymd") return "YYYY-MM-DD";
      if (dateOrder === "mdy") return "MM/DD/YYYY";
      return "DD.MM.YYYY";
    }

    function buildRolesFromMapping(headers, mapping) {
      const roles = headers.map(function() { return "skip"; });
      if (!mapping || typeof mapping !== "object") return roles;
      for (const [role, headerName] of Object.entries(mapping)) {
        if (!headerName || typeof headerName !== "string") continue;
        const idx = headers.findIndex(function(h) { return h === headerName; });
        const ciIdx = idx >= 0
          ? idx
          : headers.findIndex(function(h) { return h.toLowerCase() === headerName.toLowerCase(); });
        if (ciIdx >= 0) roles[ciIdx] = role.toLowerCase();
      }
      return roles;
    }

    function buildMappingFromDraft() {
      const mapping = {};
      for (let i = 0; i < state.headers.length; i++) {
        const role = state.draftRoles[i];
        if (role && role !== "skip") {
          mapping[role] = state.headers[i];
        }
      }
      return mapping;
    }

    function validateDraft() {
      const m = buildMappingFromDraft();
      if (!m.date) return "Assign a Date column before updating.";
      if (!m.description) return "Assign a Description column before updating.";
      const hasAmount = Boolean(m.amount);
      const hasDebit = Boolean(m.debit);
      const hasCredit = Boolean(m.credit);
      if (hasAmount && (hasDebit || hasCredit)) {
        return "Use either a single Amount column OR separate Debit + Credit columns.";
      }
      if (!hasAmount && !(hasDebit && hasCredit)) {
        return "Assign either an Amount column OR both Debit and Credit columns.";
      }
      return "";
    }

    function isDirty() {
      if (state.draftDelimiter !== state.savedDelimiter) return true;
      if (state.draftDateFormat !== state.savedDateFormat) return true;
      if (state.draftRoles.length !== state.savedRoles.length) return true;
      for (let i = 0; i < state.draftRoles.length; i++) {
        if (state.draftRoles[i] !== state.savedRoles[i]) return true;
      }
      return false;
    }

    function loadPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      state.loaded = true;
      state.jobId = typeof payload.job_id === "string" && payload.job_id ? payload.job_id : null;
      state.fileName = typeof payload.file_name === "string" && payload.file_name ? payload.file_name : "statement.csv";

      const rawHeaders = Array.isArray(payload.headers)
        ? payload.headers.filter(function(h) { return typeof h === "string"; })
        : [];
      const mapping = payload.mapping && typeof payload.mapping === "object" ? payload.mapping : {};
      state.headers = rawHeaders.length > 0
        ? rawHeaders
        : Object.values(mapping).filter(function(v) { return typeof v === "string"; });

      state.sampleRows = Array.isArray(payload.sample_rows)
        ? payload.sample_rows.slice(0, 5).filter(function(r) { return Array.isArray(r); })
        : [];

      const roleSet = new Set(
        Array.isArray(payload.available_roles) && payload.available_roles.length
          ? payload.available_roles.filter(function(r) { return typeof r === "string"; }).map(function(r) { return r.toLowerCase(); })
          : DEFAULT_ROLES
      );
      if (!roleSet.has("skip")) roleSet.add("skip");
      for (const k of Object.keys(mapping)) {
        if (mapping[k]) roleSet.add(k.toLowerCase());
      }
      state.availableRoles = Array.from(roleSet);

      const mappedRoles = buildRolesFromMapping(state.headers, mapping);
      state.savedRoles = mappedRoles.slice();
      state.draftRoles = mappedRoles.slice();

      const delim = typeof payload.delimiter === "string" && payload.delimiter.length > 0 ? payload.delimiter : ",";
      state.savedDelimiter = delim;
      state.draftDelimiter = delim;

      const fmt = inferDateFormat(payload.date_format, payload.date_order);
      state.savedDateFormat = fmt;
      state.draftDateFormat = fmt;

      state.returnUrl = safeHttpUrl(payload.return_url || payload.returnUrl || "");
      state.saving = false;
      state.banner = null;
      render();
    }

    function assignColumnRole(colIdx, nextRole) {
      if (colIdx < 0 || colIdx >= state.draftRoles.length) return;
      if (nextRole !== "skip") {
        for (let i = 0; i < state.draftRoles.length; i++) {
          if (i !== colIdx && state.draftRoles[i] === nextRole) {
            state.draftRoles[i] = "skip";
          }
          if (nextRole === "amount" && (state.draftRoles[i] === "debit" || state.draftRoles[i] === "credit")) {
            state.draftRoles[i] = "skip";
          }
          if ((nextRole === "debit" || nextRole === "credit") && state.draftRoles[i] === "amount") {
            state.draftRoles[i] = "skip";
          }
        }
      }
      state.draftRoles[colIdx] = nextRole;
      state.banner = null;
      render();
    }

    async function handleUpdateMapping() {
      if (!isDirty() || state.saving || !bridge) return;
      const validationError = validateDraft();
      if (validationError) {
        state.banner = { tone: "warn", text: validationError };
        render();
        return;
      }

      state.saving = true;
      state.banner = null;
      render();

      try {
        const res = await bridge.callTool("save_layout", {
          ...(state.jobId ? { job_id: state.jobId } : {}),
          reason: "User updated column mapping inline in MCP App",
          delimiter: state.draftDelimiter,
          date_format: state.draftDateFormat,
          mapping: buildMappingFromDraft()
        });
        state.savedRoles = state.draftRoles.slice();
        state.savedDelimiter = state.draftDelimiter;
        state.savedDateFormat = state.draftDateFormat;
        if (res.structured && typeof res.structured.return_url === "string") {
          const safe = safeHttpUrl(res.structured.return_url);
          if (safe) state.returnUrl = safe;
        }
        state.banner = {
          tone: "ok",
          text: "Column mapping updated in Anarchist Banker — ready to import."
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not update mapping.";
        state.banner = {
          tone: "err",
          text: msg,
          hint: "You can retry above or finish adjusting columns directly in Anarchist Banker."
        };
      } finally {
        state.saving = false;
        render();
      }
    }

    function render() {
      const root = document.getElementById("root");
      if (!root) return;

      const dirty = isDirty();
      const validationError = validateDraft();
      const mappedCount = state.draftRoles.filter(function(r) { return r && r !== "skip"; }).length;

      const delimOptions = DELIMITER_OPTIONS.slice();
      if (!delimOptions.some(function(o) { return o.value === state.draftDelimiter; })) {
        delimOptions.push({ value: state.draftDelimiter, label: state.draftDelimiter });
      }
      const dateOptions = DATE_FORMAT_OPTIONS.slice();
      if (!dateOptions.includes(state.draftDateFormat)) {
        dateOptions.push(state.draftDateFormat);
      }

      let html =
        '<div class="card">' +
          '<div class="status-head">' +
            '<div class="status-left">' +
              '<div class="check-badge">&#10003;</div>' +
              '<div class="title-col">' +
                '<h1 class="card-title">Bank format mapped</h1>' +
                '<div class="card-sub num">' + esc(mappedCount + " of " + state.headers.length + " columns mapped — adjust any header role below.") + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="head-badges">' +
              '<span class="pill mono">' + esc(state.fileName) + '</span>' +
              (dirty ? '<span class="pill pill-brand">Unsaved edits</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="controls-bar">' +
            '<label class="ctrl-field">' +
              '<span>Delimiter</span>' +
              '<select id="delimiter-select" class="select' + (state.draftDelimiter !== state.savedDelimiter ? ' dirty' : '') + '"' + (state.saving ? ' disabled' : '') + '>' +
                delimOptions.map(function(o) {
                  return '<option value="' + esc(o.value) + '"' + (o.value === state.draftDelimiter ? ' selected' : '') + '>' + esc(o.label) + '</option>';
                }).join("") +
              '</select>' +
            '</label>' +
            '<label class="ctrl-field">' +
              '<span>Date format</span>' +
              '<select id="date-format-select" class="select' + (state.draftDateFormat !== state.savedDateFormat ? ' dirty' : '') + '"' + (state.saving ? ' disabled' : '') + '>' +
                dateOptions.map(function(fmt) {
                  return '<option value="' + esc(fmt) + '"' + (fmt === state.draftDateFormat ? ' selected' : '') + '>' + esc(fmt) + '</option>';
                }).join("") +
              '</select>' +
            '</label>' +
          '</div>';

      if (validationError) {
        html +=
          '<div class="banner banner-warn" role="status">' +
            '<div class="banner-body">' + esc(validationError) + '</div>' +
          '</div>';
      } else if (state.banner) {
        const cls = state.banner.tone === "err" ? "banner-err" : state.banner.tone === "warn" ? "banner-warn" : "banner-ok";
        html +=
          '<div class="banner ' + cls + '" role="' + (state.banner.tone === "err" ? "alert" : "status") + '">' +
            '<div class="banner-body">' +
              '<div>' + esc(state.banner.text) + '</div>' +
              (state.banner.hint ? '<div class="banner-hint">' + esc(state.banner.hint) + '</div>' : '') +
            '</div>' +
            '<button type="button" id="dismiss-banner-btn" class="banner-close" aria-label="Dismiss">&times;</button>' +
          '</div>';
      }

      if (state.headers.length > 0) {
        html +=
          '<div class="table-scroll">' +
            '<table class="preview-tbl">' +
              '<thead><tr>' +
                state.headers.map(function(h, idx) {
                  const role = state.draftRoles[idx] || "skip";
                  const colDirty = role !== (state.savedRoles[idx] || "skip");
                  const thCls = colDirty ? "col-dirty" : role !== "skip" ? "col-mapped" : "";
                  return (
                    '<th class="' + thCls + '">' +
                      '<span class="hdr-name" title="' + esc(h) + '">' + esc(h) + '</span>' +
                      '<select class="select role-select' + (colDirty ? ' dirty' : '') + '" data-col="' + idx + '" aria-label="' + esc("Role for column " + h) + '"' + (state.saving ? ' disabled' : '') + '>' +
                        state.availableRoles.map(function(r) {
                          return '<option value="' + esc(r) + '"' + (r === role ? ' selected' : '') + '>' + esc(roleLabel(r)) + '</option>';
                        }).join("") +
                      '</select>' +
                    '</th>'
                  );
                }).join("") +
              '</tr></thead>' +
              '<tbody>' +
                (state.sampleRows.length > 0
                  ? state.sampleRows.map(function(row) {
                      return '<tr>' + state.headers.map(function(_, idx) {
                        const cell = idx < row.length ? row[idx] : "";
                        const role = state.draftRoles[idx] || "skip";
                        const cls = role === "skip"
                          ? "col-skip"
                          : (role === "amount" || role === "debit" || role === "credit" || role === "balance")
                            ? "col-num"
                            : role === "date"
                              ? "col-date"
                              : "";
                        return '<td class="' + cls + '" title="' + esc(cell) + '">' + esc(cell || "—") + '</td>';
                      }).join("") + '</tr>';
                    }).join("")
                  : '<tr><td colspan="' + state.headers.length + '" class="sub">No sample rows attached to this job.</td></tr>') +
              '</tbody>' +
            '</table>' +
          '</div>';
      } else {
        html += '<div class="empty-preview">No columns available to preview.</div>';
      }

      html +=
        '<div class="footer-bar">' +
          '<div class="btn-group">' +
            '<button type="button" id="update-mapping-btn" class="btn btn-brand"' + (!dirty || Boolean(validationError) || state.saving ? ' disabled' : '') + '>' +
              (state.saving ? 'Updating…' : 'Update mapping') +
            '</button>' +
          '</div>' +
          (state.returnUrl
            ? '<div class="btn-group">' +
                '<a id="return-link" class="btn btn-dark" href="' + esc(state.returnUrl) + '" target="_blank" rel="noopener noreferrer">' +
                  'Return to Anarchist Banker to import &#8594;' +
                '</a>' +
                '<button type="button" id="copy-url-btn" class="btn btn-icon" title="Copy Anarchist Banker link">Copy</button>' +
              '</div>'
            : '') +
        '</div>' +
      '</div>';

      root.innerHTML = html;

      const delimSel = document.getElementById("delimiter-select");
      if (delimSel) {
        delimSel.addEventListener("change", function(event) {
          state.draftDelimiter = event.currentTarget.value;
          state.banner = null;
          render();
        });
      }

      const dateSel = document.getElementById("date-format-select");
      if (dateSel) {
        dateSel.addEventListener("change", function(event) {
          state.draftDateFormat = event.currentTarget.value;
          state.banner = null;
          render();
        });
      }

      const roleSelects = root.querySelectorAll(".role-select");
      for (const sel of roleSelects) {
        sel.addEventListener("change", function(event) {
          const target = event.currentTarget;
          const idx = Number(target.getAttribute("data-col"));
          if (!Number.isInteger(idx)) return;
          assignColumnRole(idx, target.value);
        });
      }

      const updateBtn = document.getElementById("update-mapping-btn");
      if (updateBtn) updateBtn.addEventListener("click", handleUpdateMapping);

      const dismissBtn = document.getElementById("dismiss-banner-btn");
      if (dismissBtn) {
        dismissBtn.addEventListener("click", function() {
          state.banner = null;
          render();
        });
      }

      if (bridge && state.returnUrl) {
        bridge.wireReturnLink(
          document.getElementById("return-link"),
          document.getElementById("copy-url-btn"),
          state.returnUrl
        );
      }
      if (bridge) bridge.scheduleSize(true);
    }

    bridge = createMcpAppBridge("banker-layout-preview", loadPayload, function(args) {
      if (!args || typeof args !== "object" || state.loaded) return;
      const root = document.getElementById("root");
      if (root) {
        root.innerHTML =
          '<div class="card"><div class="status-head"><div class="status-left">' +
            '<div class="check-badge">&#10003;</div>' +
            '<div class="title-col"><h1 class="card-title">Validating column mapping…</h1>' +
            '<div class="card-sub">Checking headers and sample rows against Anarchist Banker…</div></div>' +
          '</div></div></div>';
      }
    });
  </script>
</body>
</html>`;
}

export function renderRecurringWidgetHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Anarchist Banker — Recurring Bills</title>
  <style>
    ${SHARED_BASE_CSS}
    .rec-list {
      margin-top: 12px;
      border: 1px solid var(--border);
      border-radius: 9px;
      overflow: hidden;
      background: var(--card);
    }
    .rec-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 11px;
      border-bottom: 1px solid var(--border);
      transition: background-color 0.12s ease;
    }
    .rec-row:last-child { border-bottom: 0; }
    .rec-row.is-dirty { background: var(--brand-soft); }
    .rec-info {
      min-width: 0;
      flex: 1;
    }
    .rec-top {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .rec-payee {
      font-weight: 600;
      font-size: 12.5px;
      color: var(--ink);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }
    .cat-chip {
      padding: 1px 6px;
      border-radius: 5px;
      background: var(--subtle);
      color: var(--muted);
      font-size: 10.5px;
      font-weight: 500;
      white-space: nowrap;
    }
    .changed-chip {
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--brand);
      color: #ffffff;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .rec-meta {
      margin-top: 2px;
      font-size: 11.5px;
      color: var(--muted);
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .rec-note {
      color: var(--faint);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 280px;
    }
    .rec-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .cadence-select {
      height: 28px;
      font-size: 11.5px;
      padding: 0 6px;
      width: 92px;
    }
    .seg-group {
      display: inline-flex;
      padding: 2px;
      border-radius: 8px;
      background: var(--subtle);
      border: 1px solid var(--border);
      gap: 2px;
    }
    .seg-btn {
      height: 24px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--muted);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 550;
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }
    .seg-btn:hover:not(:disabled) {
      color: var(--ink);
    }
    .seg-btn:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .seg-btn.active-track {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-ink);
      font-weight: 650;
    }
    .seg-btn.active-ignore {
      background: var(--card);
      border-color: var(--border-strong);
      color: var(--ink);
      font-weight: 600;
      box-shadow: 0 1px 1px rgba(0, 0, 0, 0.05);
    }
    @media (max-width: 480px) {
      .rec-row {
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
      }
      .rec-actions {
        justify-content: space-between;
      }
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="card">
      <div class="status-head">
        <div class="status-left">
          <div class="check-badge">&#10003;</div>
          <div class="title-col">
            <h1 class="card-title">Saving recurring bills…</h1>
            <div class="card-sub">Updating scheduled bills in Anarchist Banker…</div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script>
    ${SHARED_BRIDGE_JS}

    let bridge = null;
    const CADENCES = ["weekly", "monthly", "quarterly", "yearly"];
    const state = {
      loaded: false,
      jobId: null,
      items: [],
      returnUrl: "",
      saving: false,
      banner: null
    };

    function formatAmount(amount, currency) {
      if (typeof amount !== "number" || !Number.isFinite(amount)) return "";
      const ccy = typeof currency === "string" && currency ? currency : "CHF";
      return ccy + " " + amount.toFixed(2);
    }

    function dirtyIndices() {
      const out = [];
      for (let i = 0; i < state.items.length; i++) {
        const it = state.items[i];
        if (it.draftAction !== it.savedAction) {
          out.push(i);
        } else if (it.draftAction === "track" && it.draftCadence !== it.savedCadence) {
          out.push(i);
        }
      }
      return out;
    }

    function loadPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      const rawList = Array.isArray(payload.items)
        ? payload.items
        : Array.isArray(payload.applied)
          ? payload.applied
          : [];

      state.loaded = true;
      state.jobId = typeof payload.job_id === "string" && payload.job_id ? payload.job_id : null;
      state.items = rawList
        .filter(function(it) { return it && typeof it.payee === "string" && it.payee.trim(); })
        .map(function(it) {
          const action = it.action === "track" ? "track" : "ignore";
          const cadence = CADENCES.includes(it.cadence) ? it.cadence : "monthly";
          const amt = typeof it.typical_amount === "number" && Number.isFinite(it.typical_amount)
            ? it.typical_amount
            : typeof it.typical_amount === "string" && Number.isFinite(Number(it.typical_amount))
              ? Number(it.typical_amount)
              : null;
          return {
            payee: it.payee.trim(),
            savedAction: action,
            draftAction: action,
            savedCadence: cadence,
            draftCadence: cadence,
            typicalAmount: amt,
            currency: typeof it.currency === "string" && it.currency ? it.currency : "CHF",
            category: typeof it.category === "string" ? it.category : "",
            note: typeof it.note === "string" ? it.note : ""
          };
        });
      state.returnUrl = safeHttpUrl(payload.return_url || payload.returnUrl || "");
      state.saving = false;
      state.banner = null;
      render();
    }

    async function handleSaveChanges() {
      const idxs = dirtyIndices();
      if (!idxs.length || state.saving || !bridge) return;
      state.saving = true;
      state.banner = null;
      render();

      const payloadItems = idxs.map(function(i) {
        const it = state.items[i];
        const entry = {
          payee: it.payee,
          action: it.draftAction,
          currency: it.currency
        };
        if (it.draftAction === "track") {
          entry.cadence = it.draftCadence || "monthly";
        }
        if (it.typicalAmount !== null && it.typicalAmount > 0) {
          entry.typical_amount = it.typicalAmount;
        }
        if (it.category) entry.category = it.category;
        if (it.note) entry.note = it.note;
        return entry;
      });

      try {
        await bridge.callTool("save_recurring", {
          ...(state.jobId ? { job_id: state.jobId } : {}),
          reason: "User updated recurring bills inline in MCP App",
          items: payloadItems
        });
        for (const i of idxs) {
          state.items[i].savedAction = state.items[i].draftAction;
          state.items[i].savedCadence = state.items[i].draftCadence;
        }
        state.banner = {
          tone: "ok",
          text: "Saved " + idxs.length + " recurring bill change" + (idxs.length === 1 ? "" : "s") + " to Anarchist Banker."
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not save changes.";
        state.banner = {
          tone: "err",
          text: msg,
          hint: "Your toggles are preserved below — retry or adjust schedules inside Anarchist Banker."
        };
      } finally {
        state.saving = false;
        render();
      }
    }

    function render() {
      const root = document.getElementById("root");
      if (!root) return;

      const dirty = dirtyIndices();
      const dirtyCount = dirty.length;
      const trackedCount = state.items.filter(function(it) { return it.draftAction === "track"; }).length;
      const ignoredCount = state.items.length - trackedCount;

      let html =
        '<div class="card">' +
          '<div class="status-head">' +
            '<div class="status-left">' +
              '<div class="check-badge">&#10003;</div>' +
              '<div class="title-col">' +
                '<h1 class="card-title">Recurring bills reviewed</h1>' +
                '<div class="card-sub">Toggle Track or Ignore on any candidate right here.</div>' +
              '</div>' +
            '</div>' +
            '<div class="head-badges">' +
              '<span class="pill pill-ok num">' + esc(trackedCount + ' tracked') + '</span>' +
              '<span class="pill num">' + esc(ignoredCount + ' ignored') + '</span>' +
              (dirtyCount > 0
                ? '<span class="pill pill-brand num">' + esc(dirtyCount + ' change' + (dirtyCount === 1 ? '' : 's')) + '</span>'
                : '') +
            '</div>' +
          '</div>';

      if (state.banner) {
        const cls = state.banner.tone === "err" ? "banner-err" : state.banner.tone === "warn" ? "banner-warn" : "banner-ok";
        html +=
          '<div class="banner ' + cls + '" role="' + (state.banner.tone === "err" ? "alert" : "status") + '">' +
            '<div class="banner-body">' +
              '<div>' + esc(state.banner.text) + '</div>' +
              (state.banner.hint ? '<div class="banner-hint">' + esc(state.banner.hint) + '</div>' : '') +
            '</div>' +
            '<button type="button" id="dismiss-banner-btn" class="banner-close" aria-label="Dismiss">&times;</button>' +
          '</div>';
      }

      if (state.items.length > 0) {
        html += '<div class="rec-list">';
        for (let i = 0; i < state.items.length; i++) {
          const it = state.items[i];
          const isDirty = it.draftAction !== it.savedAction || (it.draftAction === "track" && it.draftCadence !== it.savedCadence);
          const amtText = formatAmount(it.typicalAmount, it.currency);
          const metaParts = [];
          if (amtText) metaParts.push(amtText);
          if (it.draftAction === "track" && it.draftCadence) metaParts.push(it.draftCadence);
          html +=
            '<div class="rec-row' + (isDirty ? ' is-dirty' : '') + '">' +
              '<div class="rec-info">' +
                '<div class="rec-top">' +
                  '<span class="rec-payee" title="' + esc(it.payee) + '">' + esc(it.payee) + '</span>' +
                  (it.category ? '<span class="cat-chip">' + esc(it.category) + '</span>' : '') +
                  (isDirty ? '<span class="changed-chip">Changed</span>' : '') +
                '</div>' +
                (metaParts.length || it.note
                  ? '<div class="rec-meta">' +
                      (metaParts.length ? '<span class="mono">' + esc(metaParts.join(" · ")) + '</span>' : '') +
                      (it.note ? '<span class="rec-note" title="' + esc(it.note) + '">' + esc(it.note) + '</span>' : '') +
                    '</div>'
                  : '') +
              '</div>' +
              '<div class="rec-actions">' +
                (it.draftAction === "track"
                  ? '<select class="select cadence-select' + (it.draftCadence !== it.savedCadence ? ' dirty' : '') + '" data-idx="' + i + '" aria-label="' + esc("Cadence for " + it.payee) + '"' + (state.saving ? ' disabled' : '') + '>' +
                      CADENCES.map(function(c) {
                        return '<option value="' + esc(c) + '"' + (c === it.draftCadence ? ' selected' : '') + '>' + esc(c) + '</option>';
                      }).join("") +
                    '</select>'
                  : '') +
                '<div class="seg-group" role="group" aria-label="' + esc("Action for " + it.payee) + '">' +
                  '<button type="button" class="seg-btn' + (it.draftAction === "track" ? ' active-track' : '') + '" data-idx="' + i + '" data-action="track" aria-pressed="' + (it.draftAction === "track" ? "true" : "false") + '"' + (state.saving ? ' disabled' : '') + '>Track</button>' +
                  '<button type="button" class="seg-btn' + (it.draftAction === "ignore" ? ' active-ignore' : '') + '" data-idx="' + i + '" data-action="ignore" aria-pressed="' + (it.draftAction === "ignore" ? "true" : "false") + '"' + (state.saving ? ' disabled' : '') + '>Ignore</button>' +
                '</div>' +
              '</div>' +
            '</div>';
        }
        html += '</div>';
      }

      html +=
        '<div class="footer-bar">' +
          '<div class="btn-group">' +
            '<button type="button" id="save-recurring-btn" class="btn btn-brand"' + (dirtyCount === 0 || state.saving ? ' disabled' : '') + '>' +
              (state.saving
                ? 'Saving…'
                : dirtyCount > 0
                  ? esc('Save changes (' + dirtyCount + ')')
                  : 'Save changes') +
            '</button>' +
          '</div>' +
          (state.returnUrl
            ? '<div class="btn-group">' +
                '<a id="return-link" class="btn btn-dark" href="' + esc(state.returnUrl) + '" target="_blank" rel="noopener noreferrer">' +
                  'Return to Anarchist Banker &#8594;' +
                '</a>' +
                '<button type="button" id="copy-url-btn" class="btn btn-icon" title="Copy Anarchist Banker link">Copy</button>' +
              '</div>'
            : '') +
        '</div>' +
      '</div>';

      root.innerHTML = html;

      const segButtons = root.querySelectorAll(".seg-btn");
      for (const btn of segButtons) {
        btn.addEventListener("click", function(event) {
          const target = event.currentTarget;
          const idx = Number(target.getAttribute("data-idx"));
          const action = target.getAttribute("data-action");
          if (!Number.isInteger(idx) || idx < 0 || idx >= state.items.length) return;
          if (action !== "track" && action !== "ignore") return;
          if (state.items[idx].draftAction === action) return;
          state.items[idx].draftAction = action;
          state.banner = null;
          render();
        });
      }

      const cadenceSelects = root.querySelectorAll(".cadence-select");
      for (const sel of cadenceSelects) {
        sel.addEventListener("change", function(event) {
          const target = event.currentTarget;
          const idx = Number(target.getAttribute("data-idx"));
          if (!Number.isInteger(idx) || idx < 0 || idx >= state.items.length) return;
          state.items[idx].draftCadence = target.value;
          state.banner = null;
          render();
        });
      }

      const saveBtn = document.getElementById("save-recurring-btn");
      if (saveBtn) saveBtn.addEventListener("click", handleSaveChanges);

      const dismissBtn = document.getElementById("dismiss-banner-btn");
      if (dismissBtn) {
        dismissBtn.addEventListener("click", function() {
          state.banner = null;
          render();
        });
      }

      if (bridge && state.returnUrl) {
        bridge.wireReturnLink(
          document.getElementById("return-link"),
          document.getElementById("copy-url-btn"),
          state.returnUrl
        );
      }
      if (bridge) bridge.scheduleSize(true);
    }

    bridge = createMcpAppBridge("banker-recurring", loadPayload, function(args) {
      if (!args || typeof args !== "object" || state.loaded) return;
      const count = Array.isArray(args.items) ? args.items.length : 0;
      const root = document.getElementById("root");
      if (root && count > 0) {
        root.innerHTML =
          '<div class="card"><div class="status-head"><div class="status-left">' +
            '<div class="check-badge">&#10003;</div>' +
            '<div class="title-col"><h1 class="card-title">Updating ' + esc(count) + ' recurring bill' + (count === 1 ? '' : 's') + '…</h1>' +
            '<div class="card-sub">Writing recurring schedules to Anarchist Banker…</div></div>' +
          '</div></div></div>';
      }
    });
  </script>
</body>
</html>`;
}
