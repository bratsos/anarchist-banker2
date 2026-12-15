# Anarchist Banker

Drop a year of bank, card and Revolut statements into **Statements**. **Overview** shows where the money went. **Transfers** shows which entries prove it and where a statement is missing.

If CHF 1,000 moves from your bank to your card and then to Revolut, and you spend CHF 80 at a shop, spending is CHF 80. Open any entry to check the original amounts and matches. An unpaired transfer stays visible and outside spending until you review it.

## Start a household

Use Node 24, pnpm 9.6 and an authenticator app. On a Mac, double-click a launcher.

| Launcher | Where the records live |
| --- | --- |
| **Open.command** | This Mac at `http://127.0.0.1:5175`. Keep the terminal open. |
| **Deploy.command** | Your Cloudflare account. The launcher creates a Worker, its assets, a D1 database and private setup keys. Sign in to Cloudflare when prompted. |

1. Register the owner with an email address and a password of at least 12 characters. Pair the authenticator and save your recovery codes. There is no email reset. If asked for the first setup code, see `.dev.vars` locally or `.local/cloud/owner-setup.txt` after deployment.
2. To move between installations, download a **Household backup** in **Settings → Data** and restore it into an empty household. The JSON contains private records in plain text. It excludes chats, saved views, logins, connection secrets, AI usage and original files.
3. To share all accounts, use **Settings → General → Household**. Give the private link to the invited person yourself. It works once within 48 hours for that email address. Members can import, edit, export and use their own OpenRouter and Firecrawl keys with shared data. Only the owner manages access, connects IBKR, restores backups and deletes sources.

### Install on a phone

Open **Settings → Install app** on the deployed site to scan the address, or open the HTTPS address directly on the phone.

- **[iPhone or iPad](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/27/ios/27)** — In Safari, open Share, then Add to Home Screen. Tap View More if needed. Leave Open as Web App on and tap Add.
- **[Android](https://support.google.com/chrome/answer/9658361?hl=en&co=GENIE.Platform%3DAndroid)** — In Chrome, tap Install app or open the menu and choose Add to Home screen → Install.

Open Banker and sign in. You need a connection to read records. The service worker stores only a generic offline page and icon.

## Import and check

Files are read on your device. Banker saves the filename, extracted entries and balances in D1. Keep the originals. Use the same owner label on a person’s bank, card, wallet and broker accounts. Leave it blank for shared accounts.

**Settings → Data → Reports start** sets the first month for the whole household. Older entries stay in **Statements** and can still match transfers. Choose **All history** to include them in reports again.

| Source | Format |
| --- | --- |
| Revolut | PDF or CSV per currency with timestamps, fees and balances |
| Swisscard, Cembra, ABS | Swisscard PDF, CSV or XLSX, Cembra bill PDF, detailed ABS CHF PDF or XLSX |
| Interactive Brokers | Activity Flex XML or an English single-account [Activity Statement](https://www.interactivebrokers.com/support/faq/content/export-activity-statements-71863275) in CSV or PDF with net asset value, open positions and deposits and withdrawals |
| NBG | EUR account XLSX with both sheets, transfer receipt PDF or mortgage notice PDF |
| Other PDFs | DEGIRO CHF portfolio or Neon annual balance |
| Other bank accounts | CSV, XLSX or a text PDF with one headed table per page. Use one account and currency per file, with signed amounts (withdrawals negative) or separate money in and money out columns. |

For a new bank layout, open **Review layout**. Match the columns by hand or choose **Match with AI** after checking the labels it will see. Confirm the preview to import the selected files together. Banker remembers the column roles and date order for this household. The next export can use that layout without a key, even if the columns move. **Forget layout** removes that mapping and keeps your transactions.

Amounts come from the file. Inconsistent balances or totals block the import. If a PDF has no totals to check, review the entries against the original. Use a spreadsheet export for scans or tables that do not line up.

Each file can contain one statement, up to 25 MB and 25,000 entries. Split larger reports if they exceed the [D1 row limit](https://developers.cloudflare.com/d1/platform/limits/). Scans and mixed tax bundles need separate exports. Restore files can be up to 16 MB.

**Transfers** separates matched pairs from missing counterparts. Review unpaired payments, including money sent to other people. You can edit a category, match a transfer or create a merchant rule. **Plan** keeps expected rent, insurance and other bills separate from actual receipts.

After an import or in **Transactions**, open **Enrich categories**. Banker preselects consistent past categories. **Auto-categorize** checks the remaining payees using their names, any saved web results and your category options. It works without Firecrawl. Only confident suggestions start checked. **Apply** counts the expenses for checked payees within your filters. You can edit a category before applying or undo it later.

Optional **Search web** is available with a Firecrawl key in **Settings → AI**. Use it before or after Auto-categorize. Review the exact terms first. **Select all** includes possible personal names. Leave **Auto-categorize web matches** checked to get suggestions for matches in the same run. Otherwise, review the sources yourself or use **Auto-categorize** later. A rate limit pauses the run. You can stop, reopen and search the remaining terms. Applying a suggestion saves its first source with the shared entry. **Undo latest review** removes the suggestion and source together.

Banker skips transfers, manual edits, and payees with conflicting categories. Expand **mixed past categories** and pick a payee to review those expenses individually.

In **Transactions → Suggested categories**, open **Edit entry** to confirm or undo one suggestion. **Undo latest review** removes suggestions from the latest review within your filters. Confirmed categories and later edits stay in place.

**Net worth** uses the latest available balance for each account. Check the dates. Holdings are already included in the broker balance. The investment result in the statement currency is closing value less opening value and net transfers. It is an amount over that report period. Export holdings here or filtered transactions from **Transactions**.

Past activity uses [ECB reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html) via [Frankfurter](https://frankfurter.dev/) on or before the entry date, up to seven days earlier. Current estimates use [Kraken](https://docs.kraken.com/api/docs/rest-api/get-ticker-information/) bid/ask midpoints for EUR and USD against CHF when available. **Settings → Data** shows sources and dates. Rate requests contain no transaction amounts.

## Connect IBKR

1. In **Settings → IBKR → Connect IBKR**, copy the instructions. In IBKR, go to **Performance & Reports → Flex Queries**. Use [Configure with AI](https://www.ibkrguides.com/clientportal/configure-flex-with-ai.htm) or [create an Activity Flex Query manually](https://www.ibkrguides.com/clientportal/performanceandstatements/activityflex.htm). Use the pencil to [edit an existing query](https://www.ibkrguides.com/clientportal/performanceandstatements/editflextemplate.htm).
2. Check the six sections listed in Banker. Choose **Select All** for the fields in each section except Account Information. Verify **FX Rate to Base** in both [Open Positions](https://www.ibkrguides.com/reportingreference/reportguide/open%20positionsfq.htm) and [Cash Transactions](https://www.ibkrguides.com/reportingreference/reportguide/cash%20transactionsfq.htm). Cash Transactions needs **Detail** and **Transaction ID**. In [Trades](https://www.ibkrguides.com/reportingreference/reportguide/tradesfq.htm), choose **Executions** only, include **Trade ID** and **Buy/Sell**, and exclude cancelled trades. Save each section, then save the query as **Banker**.
3. Return to **Flex Queries**. Under **Activity Flex Query**, click **ⓘ** beside **Banker** to copy the numeric **Query ID**.
4. On the same page, click the gear beside **[Flex Web Service Configuration](https://www.ibkrguides.com/clientportal/performanceandstatements/flex-web-service.htm)**. Enable the service and save. Copy **Current Token** and check its expiry. Generating another token invalidates the previous one.
5. Enter both values in Banker. Use the same owner label as your bank statements. Choose **Connect & sync**.

Banker requests up to 365 days through the previous business day. It can read reports and has no trading tools. One connection is active per household. Deployed Workers [refresh daily](https://developers.cloudflare.com/workers/configuration/cron-triggers/) at 06:15 UTC. Use **Refresh IBKR** anytime, including on a local installation.

Disconnecting deletes the token and leaves the reports. A failed refresh keeps the last saved report. You can import an XML file directly without connecting.

## Assistant

Open **Assistant** or press **⌘ K** on Mac or **Ctrl K** elsewhere. Try “How much did I spend at supermarkets in the last 6 months?” Then ask “Only Revolut” or “By month.” These work on your device without an API key.

- With **Full year 2025** selected, “last six months” means July through December 2025. For a period still in progress, Banker counts back from the last finished month. Dates you type take priority. If a relative range has no entries, Banker can show earlier dates and labels the change. A partial statement can still leave gaps.
- Supermarkets are identified by store name. Use **Groceries** for the broader category. Select a month, store or total to check the entries. Refunds reduce spending. Unpaired transfers and missing conversions are flagged.
- “Which stocks do I own?” groups the latest reported positions by broker and currency. Each group has a statement date. Open a holding for its cost and unrealised gain. Cash stays separate. To fill in missing names, import the same IBKR or DEGIRO report again. Banker reads names from the statement when available.
- Pin a view to keep its filters, dates and layout in your account. Reopening it recalculates the amounts from current records. On a phone, find saved views under **More**. Changing dates or switching the chart to a table updates the same answer.
- **History** lets you search by the first question, reopen a chat or delete it. **New chat** starts a separate conversation. Completed chats are encrypted in D1 for your login, including chats without an AI key. Text answers stay as written. Charts keep the dates you chose and use your current records on every device. Removing a member deletes their chats.

## Optional AI

To ask open-ended questions or check new payees with AI, add a [limited OpenRouter key](https://openrouter.ai/settings/keys) in **Settings → AI**. Search Ask Banker by model name or OpenRouter ID. **GLM 5.3 Flash** is the default for new connections. Each feature can be switched **Off**.

Banker checks [OpenRouter’s ZDR endpoints](https://openrouter.ai/docs/guides/features/zdr) before sending data. Ask Banker lists models with tool support. Every OpenRouter feature requires zero data retention, excludes Safety Retention and stops if no eligible provider can be verified. OpenRouter and the selected provider receive the inputs below. [OpenRouter account logging](https://openrouter.ai/settings/privacy) is separate.

| Feature | What goes to the provider |
| --- | --- |
| Ask Banker | Question, selected period, first and last ledger dates, up to three prior exchanges with the same model, previous view filters and results from read-only tools. Those results can include transaction descriptions, amounts and notes. |
| Statement layouts | The displayed column headings, value types (such as date or number) and printed total labels. Payment rows, filenames and amounts stay out of the request. |
| Categories | Payee names and category choices. If you opt to classify web matches, the approved terms and matching public titles, domains and snippets are included. |
| Recurring payments | Payee, direction, frequency, count and dates of a repeated series |

The assistant can choose charts, breakdowns, tables and entry lists from a [json-render](https://github.com/vercel-labs/json-render) catalog. Banker calculates the figures and provides the links. For a transfer, open the two statement entries to check both sides.

The three review features use [decision models](https://openrouter.ai/docs/guides/features/decisions) through [workflow-engine](https://github.com/bratsos/workflow-engine), with Clef 2 selected by default. You approve changes. File parsing, amounts, balances and transfer matching use fixed calculations. **AI usage & cost** separates a request from its model calls and identifies estimates and missing prices. It records usage metadata without question or answer text. Removing the key stops new calls. Your cost log and saved chats remain available.

### Optional merchant search

[Firecrawl](https://www.firecrawl.dev/app/api-keys) works independently of OpenRouter. Connecting a key and importing statements never start a search. Firecrawl bills searches in its own credits, separate from AI usage.

Banker encrypts saved searches and category answers for your login in D1 and excludes them from household backups. Identical searches reuse the saved results, including empty results. Failed requests can be retried. Changing the model, category options or evidence can trigger a new category check. Removing the Firecrawl key or switching privacy modes clears saved searches and related answers. Removing the OpenRouter key clears cached category answers. Applied suggestions stay in the book.

- **Standard** requires explicit consent. Firecrawl and its search providers may retain the approved merchant names, domains and locations. Banker omits payment amounts, account identifiers, transaction dates and notes from the search request.
- **Enterprise ZDR only** requires a team with [end-to-end zero retention](https://www.firecrawl.dev/blog/zero-data-retention) enabled. If Firecrawl rejects this mode, Banker stops without retrying in Standard.

## Run and update

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm check && pnpm test
pnpm exec playwright install chromium webkit
pnpm test:e2e
ENGINE=webkit pnpm test:e2e
pnpm deploy:check
```

The test suite uses local D1 databases and simulated model and broker responses. No provider keys are required. `pnpm deploy:check` packages the app without publishing. Use `pnpm run deploy` or **Deploy.command** from the same folder to publish or update. Keep `.local/cloud/` private and backed up. For local use keep `.dev.vars` and `.wrangler/state/`. Changing `BETTER_AUTH_SECRET` can make existing credentials and chats unreadable.

Cloudflare usage can incur charges. Check [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) before using the free tier for password hashing or large imports. The launcher does not change your plan.

For a [Deploy to Cloudflare button](https://developers.cloudflare.com/workers/platform/deploy-buttons/), use the URL of a clean public source repository. Workers Builds uses `wrangler.jsonc` and `.dev.vars.example`. Choose a new D1 database and generate two separate values with `openssl rand -hex 32` for `BETTER_AUTH_SECRET` and `SETUP_CODE`. Save the second value for owner registration. Never publish financial exports, keys, backups or a Git history containing them.
