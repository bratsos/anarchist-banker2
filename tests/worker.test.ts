import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Miniflare } from "miniflare";
import { defaults } from "../core/ai.ts";
import type { AgentEvent, Usage } from "../core/ai.ts";
import { documentId, makeLedger } from "../core/ledger.ts";
import { statement } from "../core/model.ts";
import { choices, parseCatalog, routeFor } from "../worker/catalog.ts";
import { aiSettings, userModels, usage } from "../worker/ai-settings.ts";
import { chats } from "../worker/chats.ts";
import { views } from "../worker/views.ts";
import { ask } from "../worker/ask.ts";
import type { Env } from "../worker/env.ts";
import { review } from "../worker/review.ts";
import { firecrawl, searchMode } from "../worker/firecrawl.ts";
import type { SavedReview, SearchResponse } from "../core/merchants.ts";
import { loadBook, updateBook } from "../worker/store.ts";

const post = (data: unknown) =>
  new Request("http://localhost/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

// The real schema and D1 transactions, with an empty in-memory household.
async function household(t: TestContext): Promise<Env> {
  const mf = new Miniflare({
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: "tests",
          compatibilityDate: "2026-12-01",
          manifest: {
            mainModule: "index.mjs",
            modules: { "index.mjs": { type: "esm", contents: "export default {}" } },
          },
          env: { DB: { type: "d1", id: "DB" } },
        },
      },
    ],
  });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  await DB.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
  for (const name of ["a", "b"])
    await DB.prepare(
      "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,0,0)",
    )
      .bind(name, name, name + "@example.org")
      .run();
  return { DB, BETTER_AUTH_SECRET: crypto.randomUUID(), SETUP_CODE: crypto.randomUUID() };
}

await test("reimporting a card can supply its original top-up amount once without replacing a conflicting amount", async (t) => {
  const { DB } = await household(t);
  const save = (cents?: number) =>
    updateBook(
      post({
        filename: "card.csv",
        statement: {
          account: "Swisscard",
          kind: "card",
          currency: "CHF",
          entries: [
            {
              date: "2025-01-01",
              cents: -9500,
              description: "Revolut top-up",
              movement: "top-up",
              flow: "transfer",
              category: "Wallet top-ups",
              originalAmount: cents && { currency: "EUR", cents },
            },
          ],
        },
      }),
      DB,
      "/api/import",
      "owner",
    );
  assert.equal((await save()).status, 200);
  const first = (await loadBook(DB)).documents[0];
  for (const amount of [10000, 10000, undefined]) {
    const res = await save(amount);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: first.id, added: false });
  }
  assert.equal((await save(10001)).status, 409);
  const { documents } = await loadBook(DB);
  assert.equal(documents.length, 1);
  assert.equal(documents[0].statement.entries[0].originalAmount?.cents, 10000);
});

await test("only the owner can set or clear the first reporting month", async (t) => {
  const { DB } = await household(t);
  const start = { type: "reporting", id: "start", from: "2025-06-01" };
  const write = (role: "owner" | "member", op: string) => updateBook(post(start), DB, "/api/" + op, role);
  assert.equal((await write("member", "change")).status, 403);
  await assert.rejects(updateBook(post({ ...start, from: "2025-06-12" }), DB, "/api/change", "owner"));
  assert.equal((await write("owner", "change")).status, 200);
  assert.equal((await write("member", "undo")).status, 403);
  assert.equal(makeLedger(await loadBook(DB)).start, start.from);
  assert.equal((await write("owner", "undo")).status, 200);
  assert.equal(makeLedger(await loadBook(DB)).start, undefined);
});

await test("a delayed category or recurring suggestion cannot overwrite a newer receipt or plan", async (t) => {
  const { DB } = await household(t);
  const save = (path: string, body: unknown) => updateBook(post(body), DB, "/api/" + path, "owner");
  const manual = crypto.randomUUID();
  function receipt(description: string, cents: number) {
    return statement.parse({
      kind: "bank",
      manual,
      account: "Cash",
      currency: "CHF",
      entries: [
        {
          description,
          cents,
          flow: cents < 0 ? "expense" : "income",
          category: "Uncategorised",
          date: "2025-05-01",
        },
      ],
    });
  }
  const bread = receipt("Bakery", -300),
    bill = receipt("Power", -9000),
    wages = receipt("Salary", 100000);
  await save("import", { statement: bread, filename: "cash" });
  const current = async () => makeLedger(await loadBook(DB)).rows[0];
  const { id, cashSource } = await current();
  assert.equal(cashSource, documentId(bread));
  await save("cash", { statement: bill, filename: "cash", replace: cashSource });
  const label = (category: string, source?: string) =>
    save("categories", [{ id, category, cashSource: source }]).then((r) => r.json());
  assert.deepEqual(await label("Groceries", cashSource), { applied: 0 });
  assert.deepEqual(await label("Utilities", (await current()).cashSource), { applied: 1 });
  assert.equal((await current()).category, "Utilities");
  await save("cash", { statement: wages, filename: "cash", replace: documentId(bill) });
  assert.equal((await current()).flow, "income");
  const plan = {
    type: "plan",
    id: "power",
    name: "Utility",
    first: "2025-05-01",
    frequency: "monthly",
    cents: -9500,
    currency: "CHF",
    note: "Price changed",
  };
  assert.equal((await save("change", plan)).status, 200);
  assert.equal((await save("schedule", { ...plan, cents: -9000, note: "" })).status, 409);
  assert.deepEqual((await loadBook(DB)).changes, [plan]);
});

await test("a whole review saves once, skips stale edits and leaves rules stronger than suggestions", async (t) => {
  const { DB } = await household(t);
  const entries = Array.from({ length: 65 }, (_, i) => ({
    date: "2026-02-01",
    description: "Shop " + i,
    cents: -100 - i,
    category: "Uncategorised",
    flow: "expense",
  }));
  const file = { account: "Card", kind: "card", currency: "CHF", entries };
  const save = (action: string, data: unknown) => updateBook(post(data), DB, "/api/" + action, "owner");
  await save("import", { filename: "expenses.csv", statement: file });
  const before = makeLedger(await loadBook(DB));
  const items = before.rows.map(({ id }) => ({ id, category: "Shopping" }));
  await save("change", { ...items[0], type: "label", flow: "expense", category: "Dining" });
  await save("change", { type: "exclude", id: items[1].id, reason: "ignore" });
  assert.deepEqual(await (await save("categories", items)).json(), { applied: 63 });
  assert.deepEqual(await (await save("categories", items)).json(), { applied: 0 });
  const after = makeLedger(await loadBook(DB));
  assert.equal(after.rows.filter((r) => r.suggested).length, 63);
  assert.equal(after.rows[0].category, "Dining");
  assert.equal(after.rows[1].category, "Uncategorised");
  assert.deepEqual(
    after.rows.map((r) => r.cents),
    before.rows.map((r) => r.cents),
  );
  await save("change", { type: "rule", id: "shops", contains: "Shop", category: "Books", flow: "expense" });
  const revised = makeLedger(await loadBook(DB));
  assert.equal(revised.rows[0].category, "Dining");
  assert.equal(revised.rows[2].category, "Books");
  const first = (await loadBook(DB)).changes.find((c) => c.type === "label" && c.suggested);
  assert.ok(first?.type === "label" && first.suggestedAt);
  const undo = { suggestedAt: first.suggestedAt, ids: [items[2].id, items[3].id] };
  await save("change", { ...items[2], type: "label", flow: "expense", category: "Music" });
  assert.deepEqual(await (await save("undo-categories", undo)).json(), { removed: 1 });
  assert.deepEqual(await (await save("undo-categories", undo)).json(), { removed: 0 });
  const final = await loadBook(DB);
  assert.equal(makeLedger(final).rows[2].category, "Music");
  assert.equal(final.changes.filter((c) => c.type === "label" && c.suggested).length, 61);
});

const recipe = {
  measure: "spending",
  subject: "Supermarkets",
  from: "2025-04-01",
  to: "2025-09-30",
  blocks: ["Accounts", "Trend", "Entries"],
};

await test("saved views store filters once per member and reject amounts or executable layouts", async (t) => {
  const { DB } = await household(t);
  await DB.exec("INSERT INTO member (userId,role) VALUES ('a','owner'),('b','member')");
  const query = async (user: string, body?: object) =>
    (await views(body ? post(body) : new Request("http://localhost/"), DB, user)).json<
      { id: string; view: unknown }[]
    >();
  const saved = await query("a", { save: recipe });
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].view, recipe);
  assert.deepEqual(await query("a", { save: recipe }), saved);
  assert.deepEqual(await query("b"), []);
  assert.deepEqual(await query("b", { remove: saved[0].id }), []);
  assert.deepEqual(await query("a"), saved);
  for (const change of [{ total: 123 }, { blocks: ["iframe"] }, { question: "private text" }])
    await assert.rejects(query("a", { save: { ...recipe, ...change } }));
  assert.deepEqual(await query("a", { remove: saved[0].id }), []);
  await query("b", { save: recipe });
  await DB.exec("DELETE FROM member WHERE userId='b'");
  assert.deepEqual(await query("b"), []);
});

await test("chat history is private, survives edits and rejects stale or malformed writes", async (t) => {
  const env = await household(t);
  await env.DB.exec("INSERT INTO member (userId,role) VALUES ('a','owner'),('b','member')");
  const id = crypto.randomUUID();
  const list = (user: string) => chats(new Request("http://localhost/chats"), env, user);
  const open = (user: string) => chats(new Request("http://localhost/chats?id=" + id), env, user);
  const save = (body: object, user = "a") => chats(post(body), env, user);
  const first = {
    type: "answer",
    model: defaults.ask,
    period: "2025",
    question: "My private question",
    views: [{ view: recipe }],
    sources: [],
  };
  const next = {
    type: "lookup",
    question: "My second question",
    period: "2025",
    plan: { calls: [{ tool: "portfolio" }] },
  };
  const create = { id, revision: 0, index: 0, turn: first };
  assert.ok((await save(create)).ok);
  assert.ok((await save(create)).ok);
  assert.deepEqual(await (await list("b")).json(), []);
  assert.equal((await open("b")).status, 404);
  assert.equal((await save({ id, revision: 1, index: 1, turn: next }, "b")).status, 409);
  assert.equal((await save({ remove: id }, "b")).status, 404);
  const concurrent = await Promise.all(
    [next, { ...next, question: "Different" }].map((turn) => save({ id, revision: 1, index: 1, turn })),
  );
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
  const selected = concurrent[0].ok ? next : { ...next, question: "Different" };
  const edited = { ...first, views: [{ view: { ...recipe, blocks: ["Table"] } }] };
  assert.ok((await save({ id, revision: 2, index: 0, turn: edited })).ok);
  assert.deepEqual(await (await open("a")).json(), { id, revision: 3, turns: [edited, selected] });
  const summary = await (await list("a")).json<{ id: string; title: string; count: number }[]>();
  assert.equal(summary.length, 1);
  assert.equal(summary[0].title, first.question);
  assert.equal(summary[0].count, 2);
  assert.ok(!JSON.stringify(summary).includes(selected.question));
  const stored = await env.DB.prepare("SELECT * FROM chat_turn").all();
  assert.doesNotMatch(JSON.stringify(stored.results), /private question|Supermarkets|portfolio/);
  for (const edit of [
    { views: [{ view: { ...recipe, total: 999 } }] },
    { sources: [{ label: "External", count: 1, path: "//evil.example" }] },
    { key: "unexpected" },
  ]) {
    await assert.rejects(save({ ...create, turn: { ...first, ...edit } }));
  }
  assert.ok((await save({ remove: id })).ok);
  assert.equal((await open("a")).status, 404);
  assert.equal((await save({ id, revision: 3, index: 2, turn: next })).status, 409);
  assert.deepEqual(await (await list("a")).json(), []);
  assert.ok((await save(create, "b")).ok);
  await env.DB.exec("DELETE FROM member WHERE userId='b'");
  assert.deepEqual(await (await list("b")).json(), []);
});

const chatId = "research/new-model-12.5";
const route = (model_id: string, tag: string, tools = true) => ({
  model_id,
  model_name: "Lab: " + (model_id === chatId ? "New Model 12.5" : "GLM 5.3 Flash"),
  status: 0,
  tag,
  safety_retention: false,
  supported_parameters: tools ? ["tools", "tool_choice", "max_tokens"] : [],
  supports_tool_choice: { required: tools, auto: true, none: true },
  pricing: { prompt: "0.000001", completion: "0.000002" },
});
const publicRoutes = [
  route("z-ai/glm-5.3-flash", "host/region"),
  route(chatId, "host/zdr"),
  { ...route(chatId, "host/safety"), safety_retention: true },
  ...["cloudflare/clef-2", "cloudflare/clef-flash"].map((id) => route(id, "cloudflare", false)),
];

await test("the catalog admits only active tool endpoints with explicit ZDR and no retaining variant", () => {
  const host = route(chatId, "host");
  const unsafe = { ...host, tag: "host/retained", safety_retention: true };
  const body = {
    data: [
      host,
      unsafe,
      route(chatId, "host/region"),
      route(chatId, "host/region"),
      { ...route("fake/no-retention-info", "missing"), safety_retention: undefined },
      { ...route("fake/no-auto", "no-auto"), supports_tool_choice: { required: false, auto: false } },
      { ...route("fake/down", "down"), status: -2 },
      route("fake/text", "text", false),
      { ...route("fake/truncated-child", "vendor"), status: 0 },
      { model_id: "fake/truncated-child", tag: "vendor/region", safety_retention: true },
      ...publicRoutes.slice(3),
    ],
  };
  const parsed = parseCatalog(body);
  assert.deepEqual(
    choices(parsed).ask.map((model) => model.id),
    [chatId],
  );
  assert.deepEqual(routeFor(parsed, chatId, "ask").only, ["host/region"]);
  assert.throws(() => routeFor(parsed, chatId, "columns"), /ZDR/);
  assert.throws(() => routeFor(parsed, "cloudflare/clef-2", "ask"), /ZDR/);
});

await test("web research requires this member's opt-in and a matching search preview, and preserves the source until undo", async (t) => {
  const env = await household(t);
  const save = (path: string, body: unknown) => updateBook(post(body), env.DB, "/api/" + path, "owner");
  await env.DB.exec("INSERT INTO member VALUES ('a','owner'),('b','member')");
  const fireKey = "fc-" + crypto.randomUUID();
  const command = (input: unknown, user = "a") => firecrawl(post(input), env, user);
  const connect = { intent: "connect", key: fireKey, mode: "standard", consent: true };
  const query = "Berg Bakery Zürich CHE";
  const url = "https://berg.example/menu";
  let calls = 0,
    decisions = 0,
    keyChecks = 0,
    fail = false;
  t.mock.method(globalThis, "fetch", async (address: string, init: RequestInit) => {
    const req = new Request(address, init);
    const body = await req.text();
    assert.doesNotMatch(body, /Secret account|123456|8113|2026-06|5731|fc-/);
    if (req.url.startsWith("https://api.firecrawl.dev/")) {
      assert.equal(req.headers.get("authorization"), "Bearer " + fireKey);
      assert.equal(init.redirect, "manual");
      if (req.url.endsWith("/v2/team/credit-usage")) {
        keyChecks++;
        assert.equal(req.method, "GET");
        assert.equal(body, "");
        return fail
          ? new Response(fireKey, { status: 401 })
          : Response.json({ success: true, data: { remainingCredits: 100 } });
      }
      calls++;
      assert.equal(req.url, "https://api.firecrawl.dev/v2/search");
      const request: unknown = JSON.parse(body);
      assert.deepEqual(request, {
        query,
        sources: [{ type: "web" }],
        limit: 5,
        timeout: 15000,
        ...(fail ? { enterprise: ["zdr"] } : {}),
      });
      if (fail) return new Response(fireKey, { status: 403 });
      return Response.json({
        success: true,
        creditsUsed: 2,
        data: {
          web: [
            { title: "Berg Bakery", description: "Wood-fired bread in Zurich", url },
            { title: "Wrong company", description: "Unrelated", url: "https://other.example" },
          ],
        },
      });
    }
    assert.equal(req.headers.get("authorization")?.includes(fireKey) ?? false, false);
    if (req.url.endsWith("/endpoints/zdr")) return Response.json({ data: publicRoutes });
    if (req.url.endsWith("/v1/key")) return Response.json({});
    assert.ok(req.url.endsWith("/decisions"));
    decisions++;
    assert.match(body, /Wood-fired bread/);
    assert.doesNotMatch(body, /Unrelated/);
    const { questions, provider } = JSON.parse(body) as {
      questions: Record<string, { criteria: Record<string, string> }>;
      provider: { zdr: boolean; only: string[] };
    };
    assert.equal(provider.zdr, true);
    assert.deepEqual(provider.only, ["cloudflare"]);
    const options = Object.entries(questions.q0.criteria);
    const probabilities = Object.fromEntries(options.map(([k, v]) => [k, Number(v === "Groceries")]));
    return Response.json({
      model: defaults.categories,
      answers: {
        q0: { type: "choice", choice: options.find(([, v]) => v === "Groceries")?.[0], probabilities },
      },
      usage: { input_tokens: 300, output_tokens: 0, cost: 0.0002 },
    });
  });
  const entries = ["SumUp *" + query, "Top-up by *8113"].map((description) => ({
    description,
    category: "Uncategorised",
    cents: -5731,
    flow: "expense",
    date: "2026-06-01",
    product: "Card 123456",
  }));
  await save("import", {
    filename: "card.csv",
    statement: { account: "Secret account", kind: "card", currency: "CHF", entries },
  });
  const rows = makeLedger(await loadBook(env.DB)).rows;
  const id = rows.find((r) => r.description.startsWith("SumUp"))!.id;
  const search = { intent: "search", mode: "standard", terms: [{ id, query }] };
  await assert.rejects(command({ ...connect, consent: false }));
  assert.equal((await command(search)).ok, false);
  assert.equal(await searchMode(env.DB, "a"), null);
  assert.equal(keyChecks, 0);
  const connected = await command(connect);
  assert.equal(await connected.json(), "standard");
  assert.equal(keyChecks, 1);
  fail = true;
  await assert.rejects(command({ ...connect, mode: "zdr", consent: false }), /Check your Firecrawl key/);
  assert.equal(await searchMode(env.DB, "a"), "standard");
  fail = false;
  assert.equal((await command(search, "b")).ok, false);
  assert.equal((await command({ ...search, mode: "zdr" })).ok, false);
  assert.equal((await command({ ...search, terms: [{ id, query: "other" }] })).ok, false);
  assert.equal(
    (await command({ ...search, terms: [{ id: rows.find((r) => r.id !== id)!.id, query }] })).ok,
    false,
  );
  assert.equal(calls, 0);
  assert.ok(!JSON.stringify(await loadBook(env.DB)).includes(fireKey));
  assert.ok(!String(await env.DB.prepare("SELECT secret FROM firecrawl").first("secret")).includes(fireKey));
  const manual = await (await command(search)).json<SearchResponse>();
  assert.equal(manual.results[0].sources[0].url, url);
  assert.equal(manual.results[0].cached, undefined);
  assert.equal(manual.credits, 2);
  assert.equal(decisions, 0);
  await aiSettings(post({ intent: "save", key: "sk-or-" + crypto.randomUUID(), models: defaults }), env, "a");
  const found = await (
    await command({ ...search, terms: [...search.terms, ...search.terms] })
  ).json<SearchResponse>();
  assert.equal(calls, 1);
  assert.equal(found.credits, 0);
  assert.equal(found.results[0].cached, true);
  assert.equal(decisions, 0);
  const task = { feature: "categories", ids: [id], model: defaults.categories, matchesOnly: "standard" };
  assert.equal((await review(post({ ...task, matchesOnly: "zdr" }), env, "a")).status, 409);
  const [item] = await (
    await review(post(task), env, "a")
  ).json<{ category: string; uncertain: boolean }[]>();
  assert.equal(decisions, 1);
  assert.equal(item.category, "Groceries");
  assert.equal(item.uncertain, false);
  const saved = await (await review(post({ feature: "saved" }), env, "a")).json<SavedReview[]>();
  assert.equal(saved[0].answer?.category, "Groceries");
  const again = await (await command(search)).json<SearchResponse>();
  assert.deepEqual(again.results, found.results);
  await review(post({ feature: "categories", ids: [id] }), env, "a");
  assert.equal(calls, 1);
  assert.equal(decisions, 1);
  assert.deepEqual(
    await (
      await save("categories", [{ id, category: item.category, research: found.results[0].sources[0] }])
    ).json(),
    { applied: 1 },
  );
  assert.equal((await command(search)).ok, false);
  const change = (await loadBook(env.DB)).changes.find((c) => c.type === "label");
  assert.equal(change?.research?.url, url);
  await save("undo-categories", { suggestedAt: change?.suggestedAt, ids: [id] });
  assert.deepEqual((await loadBook(env.DB)).changes, []);
  await command({ ...connect, mode: "zdr", consent: false });
  assert.equal((await command(search)).status, 409);
  fail = true;
  const failed = await command({ ...search, mode: "zdr" });
  assert.match(await failed.text(), /ZDR/);
  assert.equal(calls, 2);
  await command({ intent: "remove" });
  assert.equal(await searchMode(env.DB, "a"), null);
  assert.equal((await command(search)).ok, false);
  assert.equal(calls, 2);
  fail = false;
  await command(connect, "b");
  assert.equal(await searchMode(env.DB, "b"), "standard");
  await env.DB.exec("DELETE FROM member WHERE userId='b'");
  assert.equal(await searchMode(env.DB, "b"), null);
});

await test("merchant searches resume after a rate limit and reuse even an empty result only for its owner", async (t) => {
  const env = await household(t);
  await env.DB.exec("INSERT INTO member VALUES ('a','owner'),('b','member')");
  const names = ["Aspen GmbH", "Willow Bakery", "Ridge Ltd"];
  const entries = names.map((description) => ({
    date: "2026-06-01",
    description,
    category: "Uncategorised",
    cents: -300,
    flow: "expense",
  }));
  await updateBook(
    post({
      filename: "shops.csv",
      statement: { account: "Wallet", kind: "card", currency: "CHF", entries },
    }),
    env.DB,
    "/api/import",
    "owner",
  );
  const rows = makeLedger(await loadBook(env.DB)).rows;
  const terms = names.map((query) => ({ query, id: rows.find((r) => r.description === query)!.id }));
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/credit-usage"))
      return Response.json({ success: true, data: { remainingCredits: 50 } });
    assert.ok(url.endsWith("/search"));
    const { query } = await new Request(url, init).json<{ query: string }>();
    calls.push(query);
    if (calls.length === 2) return new Response(null, { status: 429, headers: { "Retry-After": "12" } });
    return Response.json({ success: true, creditsUsed: 2, data: { web: [] } });
  });
  const connect = { intent: "connect", mode: "standard", consent: true, key: "fc-" + crypto.randomUUID() };
  const search = async (user: string) => {
    const request = post({ intent: "search", mode: "standard", terms });
    return (await firecrawl(request, env, user)).json<SearchResponse>();
  };
  await firecrawl(post(connect), env, "a");
  const first = await search("a");
  assert.equal(first.retryAfter, 12);
  assert.equal(first.results.length, 1);
  assert.equal(first.credits, 2);
  const resumed = await search("a");
  assert.equal(resumed.credits, 4);
  assert.equal(resumed.results[0].cached, true);
  assert.deepEqual(calls, [names[0], names[1], names[1], names[2]]);
  assert.equal((await search("a")).credits, 0);
  assert.equal(calls.length, 4);
  await firecrawl(post(connect), env, "b");
  assert.equal((await search("b")).credits, 6);
  assert.equal(calls.length, 7);
  await firecrawl(post({ intent: "remove" }), env, "a");
  await env.DB.exec("DELETE FROM member WHERE userId='b'");
  assert.equal(await env.DB.prepare("SELECT count(*) n FROM merchant_cache").first("n"), 0);
});

await test("category checks send only unresolved payees and distinguish weak answers", async (t) => {
  const env = await household(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === "/api/v1/endpoints/zdr") return Response.json({ data: publicRoutes });
    if (pathname === "/api/v1/key") return Response.json({ data: {} });
    assert.equal(pathname, "/api/alpha/decisions");
    calls++;
    const text = await new Request(url, init).text();
    assert.doesNotMatch(text, /Old store|Mixed|123456|Secret account|2026-06|-5731/);
    const body = JSON.parse(text) as {
      questions: Record<string, { criteria: Record<string, string> }>;
      provider: { zdr: boolean; only: string[]; allow_fallbacks: boolean };
    };
    assert.equal(body.provider.zdr, true);
    assert.deepEqual(body.provider.only, ["cloudflare"]);
    assert.equal(body.provider.allow_fallbacks, false);
    assert.equal(Object.keys(body.questions).length, 3);
    const probabilities = Object.fromEntries(
      Object.keys(body.questions.q0.criteria).map((k) => [k, k === "c1" ? 0.45 : k === "c2" ? 0.55 : 0]),
    );
    return Response.json({
      model: defaults.categories,
      answers: {
        q0: { type: "choice", choice: "c2", probabilities },
        q1: { type: "choice", choice: "c1", probabilities: { ...probabilities, c1: 0.9, c2: 0.1 } },
        q2: { type: "choice", choice: "unknown" },
      },
      usage: { input_tokens: 200, output_tokens: 0, cost: 0.0001 },
    });
  });
  await aiSettings(post({ intent: "save", key: "sk-or-" + crypto.randomUUID(), models: defaults }), env, "a");
  const entries = [
    ["Old store", "Music"],
    ["Old store"],
    ["Mixed", "Books"],
    ["Mixed", "Electronics"],
    ["Mixed"],
    ["Arc 123456"],
    ["Arc 123456"],
    ["Bistro"],
    ["Other"],
  ].map(([description, category = "Uncategorised"], i) => ({
    date: "2026-06-0" + (i + 1),
    description,
    category,
    cents: -5731,
    flow: "expense",
  }));
  const file = { account: "Secret account", kind: "card", currency: "CHF", entries };
  await updateBook(post({ filename: "test.csv", statement: file }), env.DB, "/api/import", "owner");
  const rows = makeLedger(await loadBook(env.DB)).rows;
  await env.DB.exec("INSERT INTO member VALUES ('a','owner')");
  const task = { feature: "categories", ids: rows.map((r) => r.id) };
  assert.equal((await review(post({ ...task, model: "cloudflare/clef-flash" }), env, "a")).status, 409);
  const response = await review(post(task), env, "a");
  const answers = await response.json<{ id: string; uncertain: boolean }[]>();
  assert.equal(calls, 1);
  assert.equal(answers.length, 3);
  const matched = answers.map((a) => [rows.find((r) => r.id === a.id)?.description, a.uncertain]);
  assert.deepEqual(matched, [
    ["Arc 123456", true],
    ["Arc 123456", true],
    ["Bistro", false],
  ]);
  const again = await review(post(task), env, "a");
  assert.deepEqual(await again.json(), answers);
  assert.equal(calls, 1);
  await aiSettings(post({ intent: "remove" }), env, "a");
  assert.deepEqual(await (await review(post({ feature: "saved" }), env, "a")).json(), []);
});

await test("Ask accepts a new live tool model and blocks stale, safety-only, invented and disabled routes", async (t) => {
  const env = await household(t);
  let data = publicRoutes;
  let offline = false;
  let ignoreTools = false;
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/v1/endpoints/zdr") {
      assert.equal(new Headers(init.headers).has("Authorization"), false);
      assert.equal(init.body, undefined);
      return offline ? new Response(null, { status: 503 }) : Response.json({ data });
    }
    if (path === "/api/v1/key") return Response.json({ data: {} });
    sent.push(path);
    const body = await new Request(url, init).json<{
      model: string;
      tool_choice?: string;
      max_completion_tokens?: number;
      max_tokens?: number;
      provider: { only: string[]; zdr: boolean; data_collection: string; allow_fallbacks: boolean };
    }>();
    assert.equal(body.model, chatId);
    assert.deepEqual(body.provider.only, ["host/zdr"]);
    assert.equal(body.provider.zdr, true);
    assert.equal(body.provider.data_collection, "deny");
    assert.equal(body.provider.allow_fallbacks, false);
    if (ignoreTools) {
      assert.equal(body.tool_choice, undefined);
      assert.equal(body.max_tokens, undefined);
      assert.equal(body.max_completion_tokens, 1100);
      return Response.json({
        id: "t",
        object: "chat.completion",
        created: 1,
        model: chatId,
        choices: [
          { index: 0, finish_reason: "stop", message: { role: "assistant", content: "Unverified data." } },
        ],
        usage: { prompt_tokens: 25, completion_tokens: 10, total_tokens: 35 },
      });
    }
    assert.equal(body.tool_choice, "required");
    return Response.json({ error: { message: "Route unavailable" } }, { status: 404 });
  });
  const save = (model: string | null, key?: string) =>
    aiSettings(
      post({
        intent: "save",
        key,
        models: { ...defaults, ask: model },
      }),
      env,
      "a",
    );
  const request = () => ask(post({ question: "What did I spend?", period: "2025", history: [] }), env, "a");
  const key = "sk-or-" + crypto.randomUUID();
  const result = await save(chatId, key);
  assert.equal(result.status, 200);
  assert.equal((await userModels(env.DB, "a"))?.ask, chatId);
  assert.equal((await userModels(env.DB, "a"))?.askName, "New Model 12.5");
  await assert.rejects(save("fake/model"), /ZDR/);
  assert.equal((await userModels(env.DB, "a"))?.ask, chatId);
  assert.match(await (await request()).text(), /ZDR/);
  assert.deepEqual(sent, ["/api/v1/chat/completions"]);
  data = publicRoutes.filter((r) => r.tag !== "host/zdr" && r.tag !== "cloudflare");
  await assert.rejects(request, /ZDR/);
  await assert.rejects(review(post({ feature: "recurring" }), env, "a"), /ZDR/);
  offline = true;
  await assert.rejects(request, /ZDR/);
  assert.equal(sent.length, 1);
  offline = false;
  ignoreTools = true;
  data = [
    {
      ...route(chatId, "host/zdr"),
      supported_parameters: ["tools", "max_completion_tokens"],
      supports_tool_choice: { auto: true, required: false, none: true },
    },
  ];
  const unsupported = await (await request()).text();
  assert.match(unsupported, /"type":"error"/);
  assert.doesNotMatch(unsupported, /Unverified/);
  assert.equal(sent.length, 2);
  const [call] = await (await usage(env.DB, "a", post({}))).json<Usage[]>();
  assert.equal(call.status, "failed");
  assert.equal(call.source, "estimated");
  assert.ok(Math.abs((call.cost ?? 0) - 0.000045) < 1e-12);
  assert.equal((await aiSettings(post({ intent: "remove" }), env, "a")).status, 200);
});

await test("an IBKR export upgrades its exact masked predecessor once and preserves distinct account IDs", async (t) => {
  const { DB } = await household(t);
  const upload = async (brokerId?: string, cents = 200) => {
    const statement = {
      brokerId,
      kind: "broker",
      account: "IBKR …1234",
      currency: "CHF",
      balance: { date: "2025-01-31", cents },
      entries: [],
    };
    const reply = await updateBook(post({ filename: "broker.pdf", statement }), DB, "/api/import", "owner");
    assert.equal(reply.status, 200);
    return reply.json<{ id: string; added: boolean }>();
  };
  const id = "1".repeat(64);
  assert.equal((await upload()).added, true);
  assert.equal((await upload(id)).added, false);
  assert.equal((await upload(id)).added, false);
  assert.equal((await upload("2".repeat(64))).added, true);
  assert.equal((await upload(id, 300)).added, true);
  const { documents } = await loadBook(DB);
  assert.equal(documents.length, 3);
  assert.deepEqual(documents.map((d) => d.statement.brokerId).sort(), [id, id, "2".repeat(64)]);
  for (const doc of documents) assert.equal(documentId(doc.statement), doc.id);
});

await test("both holdings tools answer from statements in one call and keep historical analysis separate", async (t) => {
  const env = await household(t);
  const key = "sk-or-" + crypto.randomUUID();
  const file = {
    kind: "broker",
    account: "Broker",
    currency: "USD",
    entries: [],
    balance: {
      date: "2025-12-31",
      cents: 60000,
      cash: 10000,
      stocks: 50000,
      positions: [{ symbol: "SUN", quantity: 5, currency: "USD", price: 100, value: 50000, cost: 42000 }],
    },
  };
  const upload = (data: unknown) =>
    updateBook(post({ filename: "test.csv", statement: data }), env.DB, "/api/import", "owner");
  await upload(file);
  const named = {
    ...file,
    balance: { ...file.balance, positions: [{ ...file.balance.positions[0], instrumentName: "Sun Fund" }] },
  };
  const repeated = await upload(named);
  assert.equal((await repeated.json<{ added: boolean }>()).added, false);
  await upload(file);
  const { documents } = await loadBook(env.DB);
  assert.equal(documents.length, 1);
  assert.equal(documents[0].statement.balance?.positions?.[0].instrumentName, "Sun Fund");
  assert.equal(documents[0].statement.balance?.cents, 60000);
  let calls = 0;
  let method = "records";
  let args: Record<string, unknown> = { table: "holdings" };
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/v1/endpoints/zdr") return Response.json({ data: publicRoutes });
    if (path === "/api/v1/key") return Response.json({ data: {} });
    calls++;
    const body = await new Request(url, init).json<{
      model: string;
      messages: { role: string }[];
      provider: { zdr: boolean };
    }>();
    assert.equal(body.provider.zdr, true);
    const after = body.messages.some((m) => m.role === "tool");
    const message = after
      ? { role: "assistant", content: "**Analysis**" }
      : {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "t", type: "function", function: { name: method, arguments: JSON.stringify(args) } },
          ],
        };
    return Response.json({
      id: "test",
      object: "chat.completion",
      created: 1,
      model: body.model,
      choices: [{ index: 0, finish_reason: after ? "stop" : "tool_calls", message }],
      usage: { prompt_tokens: 30, completion_tokens: 25, total_tokens: 55, cost: 0.0001 },
    });
  });
  await aiSettings(post({ intent: "save", key, models: defaults }), env, "a");
  const query = async () => {
    calls = 0;
    const response = await ask(
      post({ question: "Which stocks do I own?", period: "2025", history: [] }),
      env,
      "a",
    );
    return (await response.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as AgentEvent);
  };
  for (const tool of ["reports", "records"]) {
    method = tool;
    args = tool === "reports" ? { tool: "portfolio" } : { table: "holdings", period: "2025" };
    const [source, answer] = await query();
    assert.equal(source.type, "tool");
    assert.equal(source.evidence.count, 1);
    assert.equal(source.evidence.report?.tool, "portfolio");
    assert.equal(source.evidence.report.period, args.period);
    assert.equal(answer.type, "answer");
    assert.doesNotMatch(answer.text, /Analysis|600\.00/);
    assert.equal(calls, 1);
  }
  for (const queryOptions of [{ history: true }, { analyze: true }, { period: "2024" }]) {
    args = { table: "holdings", ...queryOptions };
    const [source, answer] = await query();
    assert.equal(source.type, "tool");
    assert.equal(source.evidence.report, undefined);
    assert.deepEqual(answer, { type: "answer", text: "**Analysis**" });
    assert.equal(calls, 2);
  }
});

await test("a layout decision uses approved labels only and separates debit and credit from a single amount", async (t) => {
  const env = await household(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/v1/endpoints/zdr") return Response.json({ data: publicRoutes });
    if (path === "/api/v1/key") return Response.json({ data: {} });
    assert.equal(path, "/api/alpha/decisions");
    const body = await new Request(url, init).json<{
      model: string;
      provider: { zdr: boolean };
      state: string;
    }>();
    assert.equal(body.provider.zdr, true);
    assert.deepEqual(JSON.parse(body.state), {
      columns: ["Jour (date)", "Détail (text)", "Débit (number)", "Crédit (number)"],
      totals: ["Entrées", "Sorties"],
    });
    calls++;
    const choices = [
      "c0",
      "c1",
      "split",
      "missing",
      "missing",
      "missing",
      "missing",
      "missing",
      "c2",
      "c3",
      "missing",
      "missing",
      "c0",
      "c1",
    ];
    const answers = Object.fromEntries(choices.map((choice, i) => ["q" + i, { type: "choice", choice }]));
    return Response.json({
      id: "test",
      model: body.model,
      answers,
      usage: { input_tokens: 37, output_tokens: 0, cost: 0.0001 },
    });
  });
  await aiSettings(post({ intent: "save", models: defaults, key: "sk-or-" + crypto.randomUUID() }), env, "a");
  const input = {
    feature: "columns",
    model: defaults.columns,
    headers: ["Jour", "Détail", "Débit", "Crédit"],
    shapes: ["date", "text", "number", "number"],
    totals: ["Entrées", "Sorties"],
  };
  await assert.rejects(review(post({ ...input, rows: [["Private shop"]] }), env, "a"));
  assert.equal((await review(post({ ...input, totals: ["Account 12345"] }), env, "a")).status, 400);
  assert.equal((await review(post({ ...input, model: "cloudflare/clef-flash" }), env, "a")).status, 409);
  const result = await review(post(input), env, "a");
  assert.deepEqual(await result.json(), {
    Date: 0,
    Description: 1,
    Debit: 2,
    Credit: 3,
    TotalIn: 0,
    TotalOut: 1,
  });
  assert.equal(calls, 1);
});

await test("personal keys, tool evidence, billed failures and decision costs stay separate across members", async (t) => {
  const env = await household(t);
  const keys = ["a", "b"].map(() => "sk-or-" + crypto.randomUUID());
  const modeB = { ...defaults, columns: "cloudflare/clef-flash", recurring: null };
  const calls: string[] = [];
  let toolName = "reports";
  let skipTool = false;
  let repeatReport = false;
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, "https://openrouter.ai");
    if (endpoint.pathname === "/api/v1/endpoints/zdr") return Response.json({ data: publicRoutes });
    const member = keys.findIndex((k) => new Headers(init.headers).get("Authorization") === "Bearer " + k);
    assert.notEqual(member, -1);
    calls.push(endpoint.pathname);
    if (endpoint.pathname === "/api/v1/key") return Response.json({ data: {} });
    const text = await new Request(url, init).text();
    assert.ok(keys.every((k) => !text.includes(k)));
    const body = JSON.parse(text) as {
      model: string;
      provider: { zdr: boolean; data_collection: string; only: string[]; allow_fallbacks: boolean };
      questions: Record<string, unknown>;
      messages: { role: string; content: string }[];
    };
    assert.equal(body.provider.zdr, true);
    assert.equal(body.provider.data_collection, "deny");
    assert.equal(body.provider.allow_fallbacks, false);
    assert.deepEqual(
      body.provider.only,
      endpoint.pathname === "/api/alpha/decisions" ? ["cloudflare"] : ["host/region"],
    );
    const model = body.model;
    if (endpoint.pathname === "/api/alpha/decisions") {
      assert.equal(model, member ? modeB.columns : defaults.columns);
      const answers = Object.fromEntries(
        Object.keys(body.questions).map((id, i) => [
          id,
          { type: "choice", choice: i < 5 ? "c" + i : "missing" },
        ]),
      );
      return Response.json({
        id: "test",
        model,
        answers,
        usage: { input_tokens: 37, output_tokens: 0, cost: 0.0001 },
      });
    }
    assert.equal(endpoint.pathname, "/api/v1/chat/completions");
    assert.equal(member, 0);
    const step = body.messages.filter((m) => m.role === "tool").length;
    const requestData = !skipTool && step < (repeatReport ? 3 : 1);
    const call = {
      id: "t" + step,
      type: "function",
      function: {
        name: toolName,
        arguments: JSON.stringify(toolName === "reports" ? { tool: "spending" } : recipe),
      },
    };
    const message = requestData
      ? { role: "assistant", content: null, tool_calls: [call] }
      : { role: "assistant", content: repeatReport ? "" : "No receipts." };
    return Response.json({
      id: "test",
      object: "chat.completion",
      created: 1,
      model,
      choices: [{ index: 0, finish_reason: requestData ? "tool_calls" : "stop", message }],
      usage: { prompt_tokens: 17, completion_tokens: 3, total_tokens: 20, cost: 0.0002 },
    });
  });
  const askOnce = async () =>
    ask(post({ question: "How much did I spend?", history: [], period: "2025" }), env, "a");
  await assert.rejects(askOnce, /key/);
  assert.deepEqual(calls, []);
  await Promise.all(
    ["a", "b"].map((id, i) =>
      aiSettings(post({ intent: "save", models: i ? modeB : defaults, key: keys[i] }), env, id),
    ),
  );
  const changed = await ask(
    post({
      question: "Continue my private chat",
      model: chatId,
      history: [{ role: "user", content: "Prior question" }],
      period: "2025",
    }),
    env,
    "a",
  );
  assert.equal(changed.status, 409);
  await assert.rejects(review(post({ feature: "recurring" }), env, "b"), /Enable/);
  const columns = { feature: "columns", headers: ["Booking", "Details", "Amount", "Account", "Currency"] };
  await Promise.all(
    ["a", "b", "b", "a"].map(async (id) => {
      const result = await review(post(columns), env, id);
      assert.equal((await result.json<{ Amount: number }>()).Amount, 2);
    }),
  );
  const events = async () =>
    (await (await askOnce()).text())
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s) as AgentEvent);
  assert.deepEqual(
    (await events()).map((e) => e.type),
    ["tool", "answer"],
  );
  skipTool = true;
  assert.deepEqual(
    (await events()).map((e) => e.type),
    ["error"],
  );
  const history = async (id: string) => (await usage(env.DB, id, post({}))).json<Usage[]>();
  const first = await history("a"),
    second = await history("b");
  assert.equal(first.length, 5);
  assert.equal(second.length, 2);
  assert.ok(second.every((c) => c.model === modeB.columns && c.input === 37 && c.cost === 0.0001));
  assert.ok(first.every((c) => c.status === (c === first[0] ? "failed" : "ok") && c.source === "reported"));
  assert.equal(first[0].input, 17);
  assert.equal(first[0].cost, 0.0002);
  assert.equal(first[1].run, first[2].run);
  assert.equal(new Set(first.map((c) => c.run)).size, 4);
  toolName = "showView";
  skipTool = false;
  const [proof, answer] = await events();
  assert.ok(proof.type === "tool");
  assert.deepEqual(proof.evidence.view, recipe);
  assert.match(proof.evidence.summary ?? "", /No matching entries/);
  assert.ok(answer.type === "answer");
  assert.equal(answer.text, proof.evidence.summary);
  // The model proposed April through September. The tool must respect the selected year.
  const relative = await ask(
    post({ question: "Supermarkets over the last six months", period: "2024", history: [] }),
    env,
    "a",
  );
  const result = JSON.parse((await relative.text()).split("\n")[0]) as AgentEvent;
  assert.ok(result.type === "tool");
  assert.deepEqual(result.evidence.view, { ...recipe, from: "2024-07-01", to: "2024-12-31" });
  toolName = "reports";
  const total = await ask(
    post({ question: "What did I spend in the last 6 months?", period: "2024", history: [] }),
    env,
    "a",
  );
  const row = JSON.parse((await total.text()).split("\n")[0]) as AgentEvent;
  assert.ok(row.type === "tool");
  assert.deepEqual(row.evidence.view, {
    measure: "spending",
    from: "2024-07-01",
    to: "2024-12-31",
    blocks: ["Trend", "Categories"],
  });
  // Three identical tool calls followed by an empty final response used to lose the whole answer.
  const entry = { date: "2025-01-02", cents: -1150, description: "Shop", category: "Other", flow: "expense" };
  const card = { kind: "card", currency: "CHF", account: "Card", entries: [entry] };
  await updateBook(post({ filename: "card.csv", statement: card }), env.DB, "/api/import", "owner");
  repeatReport = true;
  const repeated = await events();
  assert.deepEqual(
    repeated.map((e) => e.type),
    ["tool", "answer"],
  );
  const [source, recovered] = repeated;
  assert.ok(source.type === "tool" && recovered.type === "answer");
  assert.equal(recovered.text, source.evidence.summary);
  assert.match(recovered.text, /CHF 11\.50 spent/);
  const withView = await history("a");
  assert.equal(withView.length, first.length + 3 + 4);
  await aiSettings(post({ intent: "remove" }), env, "a");
  await assert.rejects(askOnce, /key/);
  assert.deepEqual(await history("a"), withView);
  assert.equal(calls.length, 16);
});
