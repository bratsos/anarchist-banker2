function cleanOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

export function renderStartMd(rawOrigin: string): string {
  const origin = cleanOrigin(rawOrigin);
  const mcpUrl = `${origin}/mcp`;
  const claudeAddUrl =
    `https://claude.ai/customize/connectors?modal=add-custom-connector` +
    `&connectorName=${encodeURIComponent("Anarchist Banker")}` +
    `&connectorUrl=${encodeURIComponent(mcpUrl)}`;

  return `# Connect Anarchist Banker

This is a self-bootstrapping setup guide for connecting your AI client to **Anarchist Banker** over Streamable HTTP MCP with OAuth 2.1 + PKCE, Dynamic Client Registration (DCR), and Client ID Metadata Documents (CIMD).

- **MCP Server URL:** \`${mcpUrl}\`
- **App URL:** \`${origin}\`
- **OAuth Protected Resource Metadata:** \`${origin}/.well-known/oauth-protected-resource/mcp\`
- **OAuth Authorization Server Metadata:** \`${origin}/.well-known/oauth-authorization-server\`

---

## Connect From Your AI Client

Pick the client you are currently using and walk the user through connecting:

### Claude (Web, Desktop, Mobile)
1. **Step 1 — Add connector:** Open the 1-click link:
   ${claudeAddUrl}
   *(Or open **Settings → Connectors → Add custom connector**, set Name to \`Anarchist Banker\` and URL to \`${mcpUrl}\`.)*
2. **Step 2 — Click Connect:** In Claude's connector list, click **Connect** next to **Anarchist Banker** and approve access on your Banker sign-in & consent screen.

### ChatGPT (Plus, Pro, Business, Enterprise)
1. Open **Settings → Apps & Connectors → Advanced settings** and enable **Developer Mode**.
2. Click **Create** (Custom MCP Connector), set the URL to \`${mcpUrl}\`, select **OAuth**, and approve access on your Banker consent page.

### Antigravity (\`agy\`)
Add a remote HTTP MCP server entry pointing to \`${mcpUrl}\`:
\`\`\`json
{
  "mcpServers": {
    "anarchist-banker": {
      "serverUrl": "${mcpUrl}"
    }
  }
}
\`\`\`
Then complete OAuth authorization when prompted.

### Claude Code (\`claude\`)
\`\`\`bash
claude mcp add --transport http anarchist-banker "${mcpUrl}"
\`\`\`
Run \`/mcp\` inside Claude Code to sign in and authorize your household.

### Codex (\`codex\`)
\`\`\`bash
codex mcp add anarchist-banker --url "${mcpUrl}"
\`\`\`
Complete OAuth authentication when prompted.

### Meta Muse (\`muse\`)
1. Open **muse.ai in a desktop or web browser** (workaround: the mobile app may ask for a manual Client ID — completing OAuth once on \`muse.ai\` web registers cleanly via DCR/CIMD and syncs across your Muse account).
2. Add \`${mcpUrl}\` as a custom MCP connector and approve the Banker OAuth prompt.

### Grok (\`grok\`)
1. Open \`https://grok.com/connectors\` (or your Grok CLI MCP config) and add \`${mcpUrl}\` as a custom MCP connector.
2. Approve the Banker OAuth prompt when redirected.

---

## Verify Connection

Once connected, call \`household_brief\` (for a fast overview) or \`banker_open\` (to inspect categories and pending review jobs).

---

## Agent Workflow Rules

Follow these rules whenever assisting this household:

1. **Use \`household_brief\` first for fast overviews:** For net worth, monthly/yearly cashflow, top spending categories, budget pace, portfolio summary, and pending reviews, call \`household_brief\` once instead of chaining multiple separate read calls. Drill down with \`show_view\`, \`reports\`, \`transactions\`, or \`records\` only when the user asks for deeper detail or charts.
2. **Web-search ONLY unfamiliar or cryptic merchants:** When categorizing payees from \`review_queue(kind="categories")\`, do **not** waste time web-searching obvious brands (e.g., Migros, Coop, Netflix, Spotify, SBB, Uber, Amazon, Starbucks). Run web search **only** for cryptic, abbreviated, regional, or foreign merchant descriptors where the business type isn't immediately clear. Set \`web_search_used: true\` on every payee you researched and include a concise \`note\`.
3. **Respect batch caps (20 per call, 40 per session):** Process at most **20 payees per \`apply_categories\` call** and at most **40 payees per chat session (2 batches)** so context stays sharp and accurate. If more payees remain after 40, stop and direct the user back to Anarchist Banker to launch the next fresh batch.
4. **Verify CSV mappings carefully:** Before calling \`save_layout\`, cross-check headers and sample rows from \`review_queue(kind="columns")\` for delimiter, booking/posting date (not value date), date format, and signed amount vs separate debit/credit columns.
5. **Separate fixed bills from variable discretionary spending:** For \`review_queue(kind="recurring")\`, mark genuine scheduled bills, rent, utilities, and subscriptions as \`action: "track"\` and frequent variable spending (supermarkets, cafes, dining) as \`action: "ignore"\`.
6. **Always include \`reason\` on writes (and use \`undo_categories\` when asked to revert):** Every write tool (\`apply_categories\`, \`save_layout\`, \`save_recurring\`) requires a clear human-readable \`reason\` recorded in the household activity log. Each write renders an interactive MCP App review card inline in Claude, ChatGPT, and Antigravity so the user can tweak categories, adjust bank CSV column mappings, toggle recurring bills, or undo the latest category batch directly inside chat (or via \`undo_categories\` / inside Anarchist Banker).
7. **Always close the loop with the return link:** Immediately after writing with \`apply_categories\`, \`save_layout\`, or \`save_recurring\`, tell the user **"All done! Return to Anarchist Banker"** (or report batch progress + remaining payees) and include the clickable \`return_url\` returned by the tool so they can return once any inline tweaks are done.
`;
}

export function handleStartMd(origin: string): Response {
  return new Response(renderStartMd(origin), {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export function handleWellKnownMcp(rawOrigin: string): Response {
  const origin = cleanOrigin(rawOrigin);
  return Response.json(
    {
      name: "Anarchist Banker",
      description:
        "Self-hosted household finance ledger, cashflow analytics, and AI review queues over Streamable HTTP MCP.",
      mcp_endpoint: `${origin}/mcp`,
      transport: "streamable-http",
      protocol_version: "2025-11-25",
      authentication: {
        type: "oauth2",
        protected_resource_metadata: `${origin}/.well-known/oauth-protected-resource/mcp`,
        authorization_server_metadata: `${origin}/.well-known/oauth-authorization-server`,
        dcr: true,
        cimd: true,
      },
      setup_guide: `${origin}/START.md`,
      extensions: {
        "io.modelcontextprotocol/ui": true,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}
