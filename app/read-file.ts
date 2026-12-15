import { csvRows, readCsvRows, readPdf, readTable, UnknownLayout } from "../core/statements.ts";
import type { Statement } from "../core/model.ts";
import { bankTable } from "../core/layout.ts";
import type { BankTable } from "../core/layout.ts";
import { pdfTable } from "../core/pdf-table.ts";
import { accountStatement } from "../core/nbg.ts";

async function readDocument(file: File, progress: (text: string) => void) {
  const [pdf, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    useSystemFonts: true,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    if (document.numPages > 500) throw new Error("Split this PDF into statements of at most 500 pages.");
    const pages: Parameters<typeof pdfTable>[0] = [];
    for (let i = 1; i <= document.numPages; i++) {
      progress(`Page ${i} of ${document.numPages}`);
      const page = await document.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      const spans = (await page.getTextContent()).items.flatMap((item) => {
        if (!("str" in item) || !item.str.trim()) return [];
        const point: unknown = viewport.convertToViewportPoint(
          Number(item.transform[4]),
          Number(item.transform[5]),
        );
        if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
          throw new Error("Invalid PDF text coordinates.");
        }
        const x = Number(point[0]),
          y = Number(point[1]);
        return [
          {
            x: Math.round(x * 10) / 10,
            right: x + item.width,
            y: Math.round(y * 10) / 10,
            text: item.str.trim(),
          },
        ];
      });
      const lines: (typeof spans)[] = [];
      for (const span of spans.sort((a, b) => a.y - b.y)) {
        let line = lines.at(-1);
        if (!line || Math.round((span.y - line[0].y) * 10) > 20) {
          line = [];
          lines.push(line);
        }
        line.push(span);
      }
      pages.push(lines.map((line) => line.sort((a, b) => a.x - b.x)));
      page.cleanup();
    }
    try {
      return readPdf(pages.flat());
    } catch (error) {
      if (!(error instanceof UnknownLayout)) throw error;
      return pdfTable(pages);
    }
  } finally {
    await task.destroy();
  }
}

export async function parseFile(
  file: File,
  progress: (text: string) => void,
): Promise<Statement | BankTable> {
  if (!file.size || file.size > 25 * 1024 * 1024) throw new Error("Choose a non-empty file up to 25 MB.");
  switch (file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase()) {
    case "xml": {
      const { parseFlex } = await import("../core/flex.ts");
      return parseFlex(await file.text()).statement;
    }
    case "pdf":
      return readDocument(file, progress);
    case "csv":
    case "xlsx": {
      const bytes = file.name.toLowerCase().endsWith(".xlsx") ? await file.arrayBuffer() : null;
      const table = bytes ? await worksheet(bytes) : csvRows(await csvText(file));
      if (bytes && table[0]?.includes("Ποσό συναλλαγής") && table[0].includes("Χρέωση / Πίστωση"))
        return accountStatement(table, await worksheet(bytes, 2));
      try {
        return bytes ? readTable(table) : readCsvRows(table);
      } catch (error) {
        if (!(error instanceof UnknownLayout)) throw error;
        return bankTable(table);
      }
    }
    default:
      throw new Error("Use a PDF, XLSX, CSV or IBKR Flex XML file.");
  }
}

async function csvText(file: File) {
  const bytes = await file.arrayBuffer();
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    source = new TextDecoder("windows-1252").decode(bytes);
  }
  return source;
}

async function worksheet(bytes: ArrayBuffer, index = 1) {
  const { readSheet } = await import("read-excel-file/universal");
  const rows = await readSheet(bytes, index);
  return rows.map((row) =>
    Array.from(row, (value) =>
      value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? ""),
    ),
  );
}
