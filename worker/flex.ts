import { SaxesParser } from "saxes";
import { FlexError, parseFlex } from "../core/flex.ts";

const messages: Record<string, string> = {
  "1003": "This report is unavailable. Check the query period in IBKR.",
  "1010": "Choose an Activity Flex Query.",
  "1011": "Enable Flex Web Service in IBKR.",
  "1012": "Your Flex token expired. Update the connection with a new token.",
  "1013": "IBKR blocked this IP address. Check your Flex token’s IP restriction.",
  "1014": "Check the Activity Flex Query ID.",
  "1015": "Check the Flex token. IBKR rejected it.",
  "1016": "Check the account selected in your IBKR query.",
  "1018": "IBKR’s request limit was reached. Wait a minute before refreshing.",
};
const unavailable = "IBKR could not provide the report. Try again shortly.";

// Ignore the service's <url> and free text, which may contain credentials.
// Only the numeric reference and documented error codes affect the next request.
function reply(xml: string) {
  const parser = new SaxesParser({ xmlns: false });
  let field = "",
    status = "",
    code = "",
    reference = "";
  function invalid() {
    throw new FlexError("Choose XML as the output format of your Activity Flex Query.");
  }
  parser.on("doctype", invalid);
  parser.on("error", invalid);
  parser.on("opentag", ({ name }) => {
    field = name;
  });
  parser.on("text", (value) => {
    if (field === "Status") status += value.trim();
    if (field === "ErrorCode") code += value.trim();
    if (field === "ReferenceCode") reference += value.trim();
  });
  parser.on("closetag", () => {
    field = "";
  });
  parser.write(xml).close();
  if (status === "Success" && /^\d{1,64}$/.test(reference)) return reference;
  if (code === "1019") return null;
  throw new FlexError(/^\d{4}$/.test(code) ? (messages[code] ?? unavailable) : unavailable);
}

async function readReport(response: Response) {
  const reader = response.body?.getReader();
  if (!response.ok || !reader) throw new FlexError(unavailable);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    xml = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return xml + decoder.decode();
    size += value.byteLength;
    if (size > 12 * 1024 * 1024) {
      await reader.cancel();
      throw new FlexError("The IBKR report exceeds 12 MB. Remove unused sections from the query.");
    }
    xml += decoder.decode(value, { stream: true });
  }
}

export type Credentials = { token: string; query: string };

export async function downloadFlex(
  credentials: Credentials,
  request: typeof fetch = fetch,
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
) {
  const signal = AbortSignal.timeout(90000);
  async function ask(step: "SendRequest" | "GetStatement", q: string) {
    const url = new URL("https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/" + step);
    url.search = new URLSearchParams({ t: credentials.token, q, v: "3" }).toString();
    if (step === "SendRequest") url.searchParams.set("p", "365");
    try {
      const res = await request(url, {
        headers: { "User-Agent": "AnarchistBanker/1.0", Accept: "application/xml" },
        redirect: "manual",
        cache: "no-store",
        signal,
      });
      return await readReport(res);
    } catch (error) {
      if (error instanceof FlexError) throw error;
      throw new FlexError("Could not reach IBKR. Try again shortly.");
    }
  }
  const reference = reply(await ask("SendRequest", credentials.query));
  if (!reference) throw new FlexError(unavailable);
  // No more than ten calls per minute or one per second, including the first request.
  for (const seconds of [2, 3, 4, 6, 9, 12, 16]) {
    await wait(seconds * 1000);
    const xml = await ask("GetStatement", reference);
    if (!/<FlexStatementResponse\b/.test(xml)) return parseFlex(xml);
    if (reply(xml) !== null) throw new FlexError(unavailable);
  }
  throw new FlexError("IBKR is still preparing the report. Try again in a few minutes.");
}
