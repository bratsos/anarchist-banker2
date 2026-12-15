import { expect, test, type Page } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { defaults } from "../core/ai.ts";
import { bank, card, wallet } from "../tests/samples.ts";

// Generate codes independently of the authenticator implementation.
function totp(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const token = Uint8Array.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const now = new Uint8Array(8);
  new DataView(now.buffer).setBigUint64(0, BigInt(Math.floor(Date.now() / 30000)));
  const sig = createHmac("sha1", token).update(now).digest();
  return String((sig.readUInt32BE(sig[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function enrol(page: Page, url: string, email: string, password: string) {
  await page.route("**/api/quotes", (route) =>
    route.fulfill({ json: { EUR: { value: 0.94, asOf: "2025-05-01", source: "ECB" } } }),
  );
  await page.goto(url);
  await page.getByLabel("Your name").fill(email.split("@")[0]);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password").fill(password);
  await button(page, "Continue").click();
  await page.getByText("Manual key").click();
  const secret = await page.locator("details code").first().innerText();
  const codes = await page.locator(".recovery code").allTextContents();
  expect(codes).toHaveLength(10);
  expect((await page.request.get("/api/book")).status()).toBe(401);
  expect((await page.request.get("/api/views")).status()).toBe(401);
  expect((await page.request.get("/api/chats")).status()).toBe(401);
  expect((await page.request.get("/api/ai/models")).status()).toBe(401);
  await page.getByRole("checkbox").check();
  await page.getByLabel("6-digit authenticator code").fill(totp(secret));
  await button(page, "Verify").click();
  await expect(page.getByRole("navigation", { name: "Phone" })).toBeVisible();
  return codes[0];
}

async function navigate(page: Page, name: string) {
  if (["Settings", "Transfers", "Statements", "Net worth"].includes(name)) await button(page, "More").click();
  await page.getByRole("link", { name, exact: true }).last().click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test("two phones can share one household while statements are counted once", async ({
  page,
  browser,
}, testInfo) => {
  const email = "robin@example.com",
    password = randomUUID();
  const owner = readFileSync(".local/e2e/.dev.vars", "utf8").split("SETUP_CODE=")[1].trim();
  const recovery = await enrol(page, "/#setup=" + owner, email, password);

  await test.step("Upload a bank, card and wallet twice, with a rejected file", async () => {
    await expect(page.getByRole("button", { name: /Choose files/ })).toBeVisible();
    const files = [bank, card, wallet, "bad data"].map((text, i) => {
      const path = testInfo.outputPath(i + ".csv");
      writeFileSync(path, text);
      return path;
    });
    const picker = page.locator("input[type=file][multiple]");
    await picker.setInputFiles(files);
    await expect(page.getByText("3 added · 0 already saved · 1 rejected")).toBeVisible();
    await picker.setInputFiles(files.slice(0, 3).reverse());
    await expect(page.getByText("0 added · 3 already saved · 0 rejected")).toBeVisible();
    await page.getByLabel("Statement owner").fill("Shared");
    await picker.setInputFiles(files[0]);
    await expect(page.getByText("0 added · 1 already saved · 0 rejected")).toBeVisible();
    await page.getByLabel("Statement owner").fill("Another person");
    await picker.setInputFiles(files[0]);
    await expect(page.getByText(/Already imported under another owner/)).toBeVisible();
    await expect(page.getByText("8 entries · 2 transfer pairs")).toBeVisible();
    await navigate(page, "Overview");
    await expect(page.getByRole("link", { name: "CHF 1,000.00", exact: true })).toBeVisible();
    await page.getByLabel("Reporting period").selectOption("2025-05");
    await page.getByRole("link", { name: "CHF 992.00", exact: true }).click();
    await expect(page.getByText("3 entries")).toBeVisible();
    const filtered = page.url();
    await page
      .getByRole("button", { name: /Market/ })
      .first()
      .click();
    await button(page, "Edit entry").click();
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(filtered);
    await expect(page.getByText("3 entries")).toBeVisible();
    await page
      .getByRole("button", { name: /Market/ })
      .first()
      .click();
    await button(page, "Edit entry").click();
    await page.getByRole("dialog").getByLabel("Category").fill("Fruit");
    await page.getByRole("dialog").getByLabel("Note for this entry").fill("Weekend market");
    await button(page, "Save changes").click();
    await page.getByRole("button", { name: /Fruit/ }).first().click();
    await button(page, "Edit entry").click();
    await expect(page.getByLabel("Note for this entry")).toHaveValue("Weekend market");
    await button(page, "Undo individual edit").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await navigate(page, "Transfers");
    await expect(page.getByLabel("Reporting period")).toHaveValue("2025-05");
    await page.getByLabel("Reporting period").selectOption("2025");
    await page.getByText("2 matched pairs").click();
    const payment = page.locator(".receipt").filter({ hasText: "Checking" });
    await expect(payment.locator(".receipt-day")).toContainText("29 Apr");
    await expect(payment).toContainText("Received 30 Apr 2025");
    await expect(payment).toContainText("+CHF 1,000.00");
    await page
      .getByRole("button", { name: /Revolut/ })
      .first()
      .click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("Counted as spending")).toBeVisible();
    await expect(sheet.getByText("CHF 0.00", { exact: true })).toBeVisible();
    expect(
      await sheet.evaluate((el) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return left >= 0 && top >= 0 && right <= innerWidth + 1 && bottom <= innerHeight + 1;
      }),
    ).toBe(true);
    for (const posting of await sheet.locator(".posting").all()) await posting.click();
    await expect(sheet.locator(".proof-entry a")).toHaveCount(2);
    await button(page, "Unlink entries").click();
    await expect(page.getByText("1 pair", { exact: true })).toBeVisible();
    await navigate(page, "Transactions");
    await page
      .getByRole("button", { name: /Revolut.*Unpaired/i })
      .filter({ hasText: "Swisscard" })
      .last()
      .click();
    await button(page, "Allow automatic matching").click();
    await navigate(page, "Transfers");
    await expect(page.getByText("2 matched pairs")).toBeVisible();
  });

  await test.step("An expected EUR payment creates no income", async () => {
    await navigate(page, "Plan");
    await button(page, "Schedule").click();
    await button(page, "Income").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("Athens rent");
    await dialog.getByLabel("Amount").fill("700");
    await dialog.getByLabel("Currency").fill("EUR");
    await dialog.getByLabel("First date").fill("2025-05-01");
    await button(page, "Save schedule").click();
    await expect(page.getByLabel("Reporting period")).toHaveValue("2025");
    await expect(page.getByText("EUR 700.00")).toHaveCount(8);
    await button(page, "First month").click();
    await expect(page.getByLabel("Reporting period")).toHaveValue("2025-05");
    await expect(page.getByText("EUR 700.00")).toBeVisible();
    await expect(page.getByText("Not confirmed", { exact: true })).toBeVisible();
    await button(page, "Budget").click();
    await dialog.getByLabel("Category").fill("uncategorised");
    await dialog.getByLabel("CHF per month").fill("400");
    await button(page, "Save budget").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".budget").getByText("Uncategorised")).toBeVisible();
    await expect(page.locator(".budget")).toContainText("CHF 992.00 spent");
    await navigate(page, "Overview");
    await expect(page.getByRole("link", { name: "CHF 0.00", exact: true })).toBeVisible();
  });

  await test.step("Invite, verify, share, then revoke the member’s session", async () => {
    await navigate(page, "Settings");
    const guest = "casey@example.com";
    await page.getByLabel("Invite by email").fill(guest);
    await button(page, "Create invitation link").click();
    const url = await page.getByLabel("Private invitation").inputValue();
    const second = await browser.newPage({
      viewport: { width: 390, height: 844 },
      baseURL: new URL(url).origin,
    });
    const guestPassword = randomUUID();
    const guestRecovery = await enrol(second, url, guest, guestPassword);
    await expect(second.getByRole("link", { name: "CHF 1,000.00", exact: true })).toBeVisible();
    expect((await second.request.get("/api/members")).status()).toBe(403);
    await navigate(second, "Assistant");
    await second.getByRole("button", { name: "Which stocks do I own?" }).click();
    await expect(button(second, "New chat")).toBeEnabled();
    const personal = (await (await second.request.get("/api/chats")).json()) as { id: string }[];
    expect(personal).toHaveLength(1);
    expect(await (await page.request.get("/api/chats")).json()).toEqual([]);
    expect((await page.request.get("/api/chats?id=" + personal[0].id)).status()).toBe(404);
    await page.reload();
    await button(page, "Remove").click();
    await button(page, "Remove member").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await second.request.get("/api/book")).status()).toBe(401);
    // A fresh invitation must work with the original login after removal.
    await page.getByLabel("Invite by email").fill(guest);
    await button(page, "Create invitation link").click();
    const again = await page.getByLabel("Private invitation").inputValue();
    expect(again).not.toBe(url);
    await second.goto(again);
    await button(second, "I already have a login").click();
    await second.getByLabel("Email", { exact: true }).fill(guest);
    await second.getByLabel("Password").fill(guestPassword);
    await button(second, "Sign in").click();
    await button(second, "Use a recovery code").click();
    await second.getByLabel("Unused recovery code").fill(guestRecovery);
    await button(second, "Verify").click();
    await expect(button(second, "Join household")).toBeVisible();
    expect((await second.request.get("/api/book")).status()).toBe(403);
    expect((await second.request.get("/api/chats")).status()).toBe(403);
    await button(second, "Join household").click();
    await expect(second.getByRole("link", { name: "CHF 1,000.00", exact: true })).toBeVisible();
    expect(await (await second.request.get("/api/chats")).json()).toEqual([]);
    await second.close();
  });

  await test.step("Correct a mistyped cash amount and add a missing balance to the existing account", async () => {
    await navigate(page, "Statements");
    await button(page, "Add cash").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Description").fill("Local market");
    await dialog.getByLabel("Amount").fill("25");
    await dialog.getByLabel("Date").fill("2025-05-01");
    await button(page, "Save transaction").click();
    await expect(dialog).toHaveCount(0);
    await navigate(page, "Transactions");
    await page.getByRole("button", { name: /Local market/ }).click();
    await button(page, "Correct cash transaction").click();
    await dialog.getByLabel("Amount").fill("12.50");
    await button(page, "Save transaction").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Local market/ })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Local market/ })).toContainText("12.50");
    await navigate(page, "Net worth");
    const checking = page.locator("details.position").filter({ hasText: "Checking" });
    await checking.locator("summary").click();
    await checking.getByRole("button", { name: "Add balance" }).click();
    await dialog.getByLabel("Balance").fill("1234.56");
    await button(page, "Save balance").click();
    await expect(dialog).toHaveCount(0);
    await expect(checking).toHaveCount(1);
    await expect(checking).toContainText("1,234.56");
    await navigate(page, "Settings");
  });

  await test.step("The offline page contains no financial data, recovery works on sign-in", async () => {
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByText("You’re offline")).toBeVisible();
    const saved = await page.evaluate(async () =>
      Promise.all(
        (await caches.keys()).map(async (name) =>
          (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname),
        ),
      ),
    );
    expect(saved.flat().sort()).toEqual(["/mark.svg", "/offline"]);
    await page.context().setOffline(false);
    await page.getByText("Try again").click();
    await navigate(page, "Settings");
    await button(page, "Sign out").click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password").fill(password);
    await button(page, "Sign in").click();
    await button(page, "Use a recovery code").click();
    await page.getByLabel("Unused recovery code").fill(recovery);
    await button(page, "Verify").click();
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  });

  await test.step("Assistant composes a view, opens its receipts and remembers the pinned filters after reload", async () => {
    await navigate(page, "Statements");
    const file = testInfo.outputPath("stores.csv");
    writeFileSync(
      file,
      [
        "Date,Description,Account,Amount,Currency",
        "2025-06-05,Coop,Card,-32,CHF",
        "2025-07-09,Migros,Card,-15,CHF",
        "2025-08-10,Coop Vitality,Card,-17,CHF",
        "2025-09-11,Coop,Card,-12,CHF",
        "2025-10-15,Aldi,Card,-10,CHF",
        "2025-10-20,Claude,Card,-21.50,CHF",
        "2025-11-15,Coop,Card,-20,CHF",
        "2025-11-19,Corner Dining,Card,-17.45,CHF",
      ].join("\n"),
    );
    await page.locator("input[type=file][multiple]").setInputFiles(file);
    await expect(page.getByText("1 added · 0 already saved · 0 rejected")).toBeVisible();
    await page.clock.setFixedTime(new Date("2025-12-12T12:00:00Z"));
    await navigate(page, "Assistant");
    await page
      .getByLabel("Question", { exact: true })
      .fill("how much money do I spent in supermarkets in the last 6 motnhs");
    await button(page, "Send question").click();
    await expect(button(page, "CHF 89.00")).toBeVisible();
    await page.getByRole("button", { name: /Change dates/ }).click();
    await button(page, "3 months").click();
    await button(page, "Apply dates").click();
    await expect(button(page, "CHF 42.00")).toBeVisible();
    await expect(page.locator("article")).toHaveCount(1);
    await button(page, "Compare with dining").click();
    await button(page, "Show as a table").click();
    const current = page.locator("article").last();
    await expect(current.getByRole("table")).toContainText("17.45");
    await button(page, "Receipts").click();
    await expect(current.locator(".view-comparison .figure")).toHaveText(["CHF 42.00", "CHF 17.45"]);
    await expect(current.locator(".view-rows > button")).toHaveCount(3);
    await current.getByRole("button", { name: "Dining", exact: true }).click();
    await expect(current.locator(".view-rows > button")).toHaveCount(1);
    await expect(current.locator(".view-rows")).toContainText("Corner Dining");
    await button(page, "New chat").click();
    await page.getByRole("button", { name: /How much did I spend at supermarkets/ }).click();
    await button(page, "5 purchases").click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.locator(".view-rows > button")).toHaveCount(5);
    await expect(sheet).not.toContainText("Vitality");
    await sheet.getByRole("button", { name: "Close" }).click();
    await button(page, "Show as a table").click();
    await expect(page.getByRole("table")).toContainText("Jun 2025");
    await page.getByRole("button", { name: "Pin view", exact: true }).last().click();
    await expect(button(page, "Unpin view")).toBeVisible();
    await expect(button(page, "Chat history")).toBeEnabled();
    await page.reload();
    await expect(page.locator("article")).toHaveCount(2);
    await expect(page.getByRole("table")).toContainText("Jun 2025");
    await button(page, "More").click();
    await page.getByRole("link", { name: "Supermarkets", exact: true }).last().click();
    await expect(page.getByRole("heading", { level: 1, name: "View" })).toBeVisible();
    await expect(button(page, "CHF 89.00")).toBeVisible();
    await expect(page.getByRole("table")).toBeVisible();
    await page.reload();
    await expect(button(page, "CHF 89.00")).toBeVisible();
    const pinned = page.url();
    await navigate(page, "Statements");
    const late = testInfo.outputPath("late.csv");
    writeFileSync(late, "Date,Description,Account,Amount,Currency\n2025-08-20,Lidl,Card,-11,CHF");
    await page.locator("input[type=file][multiple]").setInputFiles(late);
    await expect(page.getByText("1 added · 0 already saved · 0 rejected")).toBeVisible();
    await page.goto(pinned);
    await expect(button(page, "CHF 100.00")).toBeVisible();
    await expect(page.getByRole("table")).toContainText("11.00");
    await button(page, "Unpin view").click();
    await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  });

  await test.step("Search, resume and delete a private chat. Earlier answers use the current ledger.", async () => {
    await button(page, "Chat history").click();
    const list = page.getByRole("dialog");
    await expect(list.locator(".history-open")).toHaveCount(2);
    await list.getByRole("searchbox").fill("motnhs");
    await expect(list.locator(".history-open")).toHaveCount(1);
    await list.locator(".history-open").click();
    await expect(page.locator("article")).toHaveCount(4);
    await expect(page.locator("article").first()).toContainText("42.00");
    await button(page, "Show as a table").click();
    await expect(page.locator("article").last().getByRole("table")).toContainText("17.45");
    await button(page, "New chat").click();
    await expect(page.locator("article")).toHaveCount(0);
    await page.reload();
    await button(page, "Chat history").click();
    await expect(list.locator(".history-open").first()).toContainText("5 questions");
    await list.locator(".history-open").last().click();
    await expect(page.getByRole("table")).toContainText("11.00");
    await button(page, "Chat history").click();
    const active = list.locator('[aria-current=true] button[title="Delete chat"]');
    await active.click();
    await button(page, "Cancel").click();
    await active.click();
    await button(page, "Delete").click();
    await expect(list.locator(".history-open")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("article")).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("Explore your finances")).toBeVisible();
  });

  async function aiPage() {
    const session: unknown = await (await page.request.get("/api/session")).json();
    if (!session || typeof session !== "object") throw new Error("Missing test session.");
    // The installed worker on the first phone can bypass WebKit request interception.
    const agent = await browser.newPage({
      serviceWorkers: "block",
      storageState: await page.context().storageState(),
      viewport: page.viewportSize(),
    });
    await agent.route("**/api/quotes", (route) => route.fulfill({ json: {} }));
    await agent.route("**/api/session", (route) => route.fulfill({ json: { ...session, ai: defaults } }));
    return agent;
  }

  await test.step("Model-selected components use ledger amounts. Invalid views show no answer.", async () => {
    const agent = await aiPage();
    const filters = {
      measure: "spending",
      subject: "Supermarkets",
      from: "2025-06-01",
      to: "2025-11-30",
      blocks: ["Accounts", "Trend", "Entries"],
    };
    let malformed = false;
    await agent.route("**/api/ask", (route) => {
      const view = malformed ? { ...filters, total: 999 } : filters;
      const messages = [
        { type: "tool", evidence: { label: "Supermarkets", count: 6, view } },
        { type: "answer", text: "Unverified figure CHF 999" },
      ];
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: messages.map((m) => JSON.stringify(m) + "\n").join(""),
      });
    });
    await agent.goto(page.url());
    await expect(agent.getByRole("link", { name: "GLM 5.3 Flash" })).toBeVisible();
    const question = agent.getByLabel("Question", { exact: true });
    await question.fill("Show accounts, trend and entries for supermarkets");
    await button(agent, "Send question").click();
    await expect(button(agent, "CHF 100.00")).toBeVisible();
    await expect(agent.locator(".view-blocks > *")).toHaveCount(3);
    await expect(agent.locator(".view-blocks > :first-child")).toContainText("Accounts");
    await expect(agent.locator(".view-rows button")).toHaveCount(6);
    await expect(agent.getByText("Unverified figure", { exact: false })).toHaveCount(0);
    await expect(button(agent, "Chat history")).toBeEnabled();
    await agent.reload();
    await expect(button(agent, "CHF 100.00")).toBeVisible();
    await expect(agent.locator(".view-rows button")).toHaveCount(6);
    await button(agent, "New chat").click();
    malformed = true;
    await question.fill("Try again");
    await button(agent, "Send question").click();
    await expect(agent.getByRole("alert")).toContainText("verify this view");
    await expect(agent.locator("article")).toHaveCount(0);
    await expect(question).toHaveValue("Try again");
    await agent.route("**/api/ask", (route) =>
      route.fulfill({
        contentType: "application/x-ndjson",
        body: [
          { type: "answer", text: "Incomplete answer" },
          { type: "error", message: "Interrupted response" },
        ]
          .map((m) => JSON.stringify(m) + "\n")
          .join(""),
      }),
    );
    await question.fill("Interrupted question");
    await button(agent, "Send question").click();
    await expect(agent.getByRole("alert")).toHaveText("Interrupted response");
    await expect(agent.locator("article")).toHaveCount(0);
    await agent.route("**/api/ask", (route) =>
      route.fulfill({
        contentType: "application/x-ndjson",
        body: [
          { type: "tool", evidence: { label: "Holdings", count: 1 } },
          {
            type: "answer",
            text: "As of **30 November**\n\n| Account | Symbol | Qty | Value |\n|---|---|---:|---:|\n| Broker | **SUN** | 5 | EUR 500 |\n\n- One holding\n\n![pixel](/private.png) <img src='/private.png'> [link](/private)",
          },
        ]
          .map((m) => JSON.stringify(m) + "\n")
          .join(""),
      }),
    );
    await question.fill("What did I hold previously?");
    await button(agent, "Send question").click();
    const answer = agent.locator(".answer");
    await expect(answer.locator("strong")).toHaveText(["30 November", "SUN"]);
    await expect(answer.locator("td")).toHaveText(["Broker", "SUN", "5", "EUR 500"]);
    await expect(answer.locator("li")).toHaveCount(1);
    await expect(answer.locator("img,a")).toHaveCount(0);
    expect(await answer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    await expect(button(agent, "Chat history")).toBeEnabled();
    await agent.reload();
    await expect(answer.locator("strong")).toHaveText(["30 November", "SUN"]);
    await expect(answer.locator("img,a")).toHaveCount(0);
    await button(agent, "Chat history").click();
    await expect(agent.locator(".history-open")).toHaveCount(3);
    await expect(agent.getByRole("dialog")).not.toContainText("Try again");
    await agent.keyboard.press("Escape");

    // A known merchant total still works with AI enabled and the model unavailable.
    let requests = 0;
    await agent.route("**/api/ask", (route) => {
      requests++;
      return route.abort();
    });
    await question.fill("how much money have I spent in Anthropic in 2025?");
    await button(agent, "Send question").click();
    await expect(button(agent, "CHF 21.50")).toBeVisible();
    await button(agent, "CHF 21.50").click();
    await expect(agent.getByRole("dialog")).toContainText("Claude");
    await agent.keyboard.press("Escape");
    expect(requests).toBe(0);

    const next = { id: "example/recent-model", name: "New Tool Model" };
    await agent.route("**/api/ai/models", (route) =>
      route.fulfill({
        json: {
          ask: [{ id: defaults.ask, name: "GLM 5.3 Flash" }, next],
          decisions: [defaults.columns],
        },
      }),
    );
    await agent.route("**/api/ai", (route) => {
      const { models } = route.request().postDataJSON() as { models: unknown };
      expect(models).toEqual({ ...defaults, ask: next.id });
      return route.fulfill({ json: { ...defaults, ask: next.id, askName: next.name } });
    });
    await agent.getByRole("link", { name: "GLM 5.3 Flash" }).click();
    await expect(agent.getByText("Zero data retention (ZDR) only")).toBeVisible();
    await button(agent, "Choose models").click();
    await agent.locator("#model-ask").click();
    const search = agent.getByRole("combobox", { name: "Search Ask Banker models" });
    await search.fill("no such model");
    await expect(agent.getByText("No matching ZDR models")).toBeVisible();
    await search.press("Enter");
    await expect(search).toHaveAttribute("aria-expanded", "true");
    await search.fill("example/recent");
    await expect(agent.locator(".model-option")).toHaveCount(1);
    await search.press("Enter");
    await button(agent, "Save models").click();
    await expect(agent.locator(".configured-model").first()).toHaveText(next.name);
    await agent.close();
  });

  await test.step("Review a whole import by payee and undo one suggestion", async () => {
    const agent = await aiPage();
    const batches: string[][] = [];
    await agent.route("**/api/ai/review", (route) => {
      const { ids, feature } = route.request().postDataJSON() as { ids: string[]; feature: string };
      if (feature === "saved") return route.fulfill({ json: [] });
      batches.push(ids);
      return route.fulfill({
        json: ids.map((id, i) => ({ id, category: "Shopping", uncertain: batches.length === 1 && i === 0 })),
      });
    });
    await agent.goto("/#/files");
    const file = testInfo.outputPath("review.csv");
    writeFileSync(
      file,
      [
        "Date,Description,Account,Amount,Currency,Category",
        "2025-04-01,Quill,Wallet,-5,CHF,Books",
        "2025-04-02,Square,Wallet,-4,CHF,Dining",
        "2025-04-03,Square,Wallet,-3,CHF,Groceries",
        "2025-04-04,Square,Wallet,-6,CHF,",
        "2025-05-01,Quill,Wallet,-7,CHF,",
        "2025-06-01,Quill,Wallet,-3,CHF,",
        "2025-06-01,Vendor 1,Wallet,-1,CHF,",
        ...Array.from({ length: 17 }, (_, i) => `2025-05-15,Vendor ${i + 1},Wallet,-9,CHF,`),
      ].join("\n"),
    );
    await agent.locator("input[type=file][multiple]").setInputFiles(file);
    await button(agent, "Enrich categories").click();
    const dialog = agent.getByRole("dialog");
    await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(1);
    await expect(dialog).toContainText("Books");
    await expect(button(agent, "Apply 2")).toBeEnabled();
    await expect(button(agent, "Search web")).toHaveCount(0);
    expect(batches).toHaveLength(0);
    await button(agent, "Auto-categorize").click();
    await expect(button(agent, "Apply 18")).toBeEnabled();
    await expect(dialog).toContainText("17 payees checked · 16 confident · 1 to review · 0 no match");
    const vendor = dialog.getByLabel("Category for Vendor 1", { exact: true });
    await expect(vendor).toHaveValue("Shopping");
    await vendor.selectOption("Dining");
    expect(batches.map((batch) => batch.length)).toEqual([16, 1]);
    expect(new Set(batches.flat()).size).toBe(17);
    await button(agent, "Apply 20").click();
    await expect(agent.getByRole("status")).toContainText("20 categorised.");
    await agent.getByText("1 expense has mixed past categories").click();
    await agent.getByRole("link", { name: "Square (1)" }).click();
    await expect(agent.locator(".receipt")).toHaveCount(1);
    await expect(agent.locator(".receipt")).toContainText("Square");
    await expect(button(agent, "Enrich categories")).toHaveCount(0);
    await agent.goto("/#/activity?scope=suggested&q=Quill");
    const entries = agent.locator(".receipt");
    await expect(entries).toHaveCount(2);
    await entries.first().click();
    await button(agent, "Edit entry").click();
    await button(agent, "Undo suggestion").click();
    await expect(entries).toHaveCount(1);
    await button(agent, "Undo latest review").click();
    await expect(dialog).toContainText("Remove 1 suggestion");
    await button(agent, "Undo suggestions").click();
    await expect(entries).toHaveCount(0);
    await agent.goto("/#/activity?scope=suggested&q=Vendor&category=Dining");
    await expect(entries).toHaveCount(2);
    await agent.close();
  });

  await test.step("Firecrawl previews all terms, batches approved searches and keeps sources reversible", async () => {
    const agent = await aiPage();
    const searches: string[][] = [];
    const query = "Ridgeline GmbH";
    const otherNames = ["Alex Example", "Canyon", "Kestrel", "Juniper", "Seabreeze"];
    const source = {
      title: "Ridgeline",
      description: "Swiss climbing equipment",
      url: "https://ridgeline.example/",
    };
    await agent.route("**/api/ai/review", (route) => {
      const { feature, ids, matchesOnly } = route.request().postDataJSON() as {
        feature: string;
        ids: string[];
        matchesOnly: string;
      };
      if (feature === "saved") return route.fulfill({ json: [] });
      expect(matchesOnly).toBe("standard");
      expect(ids).toHaveLength(1);
      return route.fulfill({
        json: [{ id: ids[0], category: "Shopping", uncertain: false, sources: [source] }],
      });
    });
    await agent.route("**/api/firecrawl", async (route) => {
      const action = route.request().postDataJSON() as {
        intent: string;
        mode: string;
        consent?: boolean;
        terms: { query: string }[];
      };
      if (action.intent === "remove") return route.fulfill({ body: "null", contentType: "application/json" });
      expect(action.mode).toBe("standard");
      if (action.intent === "connect") {
        expect(action.consent).toBe(true);
        return route.fulfill({ json: "standard" });
      }
      const requested = action.terms.map((t) => t.query);
      const limited = !searches.length;
      const terms = limited ? requested.slice(0, 2) : requested;
      searches.push(terms);
      return route.fulfill({
        json: {
          results: terms.map((name) =>
            name === query ? { query, sources: [source] } : { query: name, sources: [] },
          ),
          credits: 2 * terms.length,
          ...(limited ? { retryAfter: 1, error: "Rate limit" } : {}),
        },
      });
    });
    await agent.goto("/#/settings#ai");
    await button(agent, "Add Firecrawl key").click();
    const dialog = agent.getByRole("dialog");
    const field = dialog.getByLabel("Firecrawl API key");
    await expect(field).toHaveAttribute("type", "password");
    await field.fill("fc-" + crypto.randomUUID());
    const connect = button(agent, "Connect Firecrawl");
    await expect(connect).toBeDisabled();
    await dialog.getByRole("checkbox").check();
    await connect.click();
    await expect(dialog).toHaveCount(0);
    await expect(agent.getByRole("link", { name: "Review uncategorised expenses" })).toHaveAttribute(
      "href",
      /activity\?category=Uncategorised$/,
    );
    await agent.goto("/#/files");
    const file = testInfo.outputPath("merchant.csv");
    writeFileSync(
      file,
      [
        "Date,Description,Account,Amount,Currency",
        "2025-05-10,Ridgeline GmbH,Card,-12.50,CHF",
        "2025-05-11,Ridgeline GmbH,Card,-33.20,CHF",
        ...otherNames.map((name) => `2025-05-12,${name},Card,-15.00,CHF`),
      ].join("\n"),
    );
    await agent.locator("input[type=file][multiple]").setInputFiles(file);
    await button(agent, "Enrich categories").click();
    await button(agent, "Search web").click();
    await expect(dialog.getByRole("checkbox", { name: /Ridgeline/ })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /Alex Example/ })).not.toBeChecked();
    await expect(dialog).not.toContainText("33.20");
    await button(agent, "Select all").click();
    await expect(dialog).toContainText("6 of 6 selected");
    await expect(dialog.getByRole("checkbox", { name: /Alex Example/ })).toBeChecked();
    await button(agent, "Clear all").click();
    await expect(button(agent, "Search selected")).toBeDisabled();
    await button(agent, "Likely businesses").click();
    await expect(button(agent, "Search 1 merchant")).toBeEnabled();
    await button(agent, "Select all").click();
    expect(searches).toHaveLength(0);
    await expect(dialog.getByRole("checkbox", { name: /Auto-categorize web matches/ })).toBeChecked();
    await button(agent, "Search 6 merchants").click();
    await expect(dialog.getByRole("status")).toContainText("Resuming in");
    await expect(button(agent, "Apply 2")).toBeEnabled();
    await expect(dialog.locator("a[href='https://ridgeline.example/']")).toHaveCount(1);
    expect(searches.map((batch) => batch.length)).toEqual([2, 4]);
    expect(searches.flat().sort()).toEqual([query, ...otherNames].sort());
    await expect(dialog.getByRole("status")).toContainText("6 searched · 12 Firecrawl credits");
    await button(agent, "Apply 2").click();
    await expect(dialog).toHaveCount(0);
    await expect(agent.getByRole("status")).toContainText("2 categorised.");
    await agent.goto("/#/activity?scope=suggested&q=Ridgeline");
    const rows = agent.locator(".receipt");
    await expect(rows).toHaveCount(2);
    await rows.first().click();
    await expect(dialog).toContainText(source.description);
    await expect(dialog.getByRole("link", { name: source.title, exact: true })).toHaveAttribute(
      "href",
      source.url,
    );
    await agent.keyboard.press("Escape");
    await button(agent, "Undo latest review").click();
    await button(agent, "Undo suggestions").click();
    await expect(rows).toHaveCount(0);
    await agent.goto("/#/settings#ai");
    await button(agent, "Remove Firecrawl key").click();
    await dialog.getByRole("button", { name: "Remove key", exact: true }).click();
    await expect(button(agent, "Add Firecrawl key")).toBeVisible();
    await agent.goto("/#/activity?category=Uncategorised");
    await button(agent, "Enrich categories").click();
    await expect(button(agent, "Search web")).toHaveCount(0);
    expect(searches).toHaveLength(2);
    await agent.close();
  });

  await test.step("One layout review imports two exports. After a reload no key or repeat call is needed.", async () => {
    const agent = await aiPage();
    const header = "Datum;Zweck;Soll;Haben;Währung;Konto;Saldo";
    function file(month: string, reverse = false) {
      const lines = [
        header,
        `14.${month}.2026;Private shop;25,00;;CHF;Private account;975,00`,
        `15.${month}.2026;Deposit;;40,00;CHF;Private account;1.015,00`,
      ];
      const text = lines.map((l) => (reverse ? l.split(";").reverse().join(";") : l)).join("\n");
      const path = testInfo.outputPath("layout-" + month + ".csv");
      writeFileSync(path, text);
      return path;
    }
    let calls = 0;
    await agent.route("**/api/ai/review", (route) => {
      calls++;
      expect(route.request().postDataJSON()).toEqual({
        feature: "columns",
        model: defaults.columns,
        headers: header.split(";"),
        totals: [],
        shapes: ["date", "text", "number", "number", "text", "text", "number"],
      });
      return route.fulfill({
        json: { Date: 0, Description: 1, Debit: 2, Credit: 3, Currency: 4, Account: 5, Balance: 6 },
      });
    });
    await agent.goto("/#/files");
    const picker = agent.getByLabel("Statement files");
    await picker.setInputFiles([file("03"), file("04", true)]);
    await button(agent, "Review layout").click();
    expect(calls).toBe(0);
    await button(agent, "Match with AI").click();
    await expect(agent.getByRole("dialog")).toContainText("4 entries");
    await button(agent, "Save layout & import 2").click();
    await expect(agent.getByText("2 added · 0 already saved · 0 rejected")).toBeVisible();
    await agent.unroute("**/api/session");
    await agent.reload();
    await picker.setInputFiles([file("03", true), file("05")]);
    await button(agent, "Review layout").click();
    await expect(agent.getByRole("dialog")).toContainText("Saved household layout");
    await expect(agent.getByRole("dialog")).toContainText("1 duplicate statement");
    await button(agent, "Import 2").click();
    await expect(agent.getByText("1 added · 1 already saved · 0 rejected")).toBeVisible();
    expect(calls).toBe(1);
    await agent.close();
  });

  await test.step("IBKR instructions fit the prompt and explain where to find both credentials", async () => {
    await navigate(page, "Settings");
    await page.getByRole("link", { name: "IBKR", exact: true }).click();
    await button(page, "Connect IBKR").click();
    const dialog = page.getByRole("dialog");
    // Inspect the copy fallback without touching the system clipboard.
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
    await button(page, "Copy instructions").click();
    const prompt = await dialog.getByLabel("Copy manually").inputValue();
    expect(prompt.length).toBeLessThanOrEqual(200);
    for (const name of [
      "Account Info",
      "NAV Summary",
      "Change in NAV",
      "Open Positions",
      "Cash Transactions",
      "Trades",
      "FX Rate to Base",
      "Transaction ID",
      "Trade ID",
      "Buy/Sell",
    ])
      expect(prompt).toContain(name);
    await dialog.getByText("Check the six sections and report settings").click();
    await expect(dialog.locator("li")).toHaveCount(6);
    await expect(dialog.locator("li").filter({ hasText: "FX Rate to Base" })).toHaveCount(2);
    await expect(dialog.locator("li").filter({ hasText: "Cash Transactions" })).toContainText(
      "Transaction ID",
    );
    await expect(dialog.locator("li").filter({ hasText: "Trades" })).toContainText("Buy/Sell");
    await expect(dialog).toContainText("Activity Flex Query");
    await expect(dialog).toContainText("Flex Web Service Configuration");
    await expect(dialog).toContainText("Current Token");
    await expect(dialog.getByLabel("Flex Web Service token")).toHaveAttribute("type", "password");
  });
});
