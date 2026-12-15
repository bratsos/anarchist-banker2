import { bankTable, checkedHeadings, looksDated, shortDate } from "./layout.ts";

// PDF text has coordinates, not cells. Keep empty money columns empty rather
// than shifting a credit into the debit column on a short line.
type Line = { x: number; right: number; y?: number; text: string }[];

function cells(line: Line, header: Line) {
  const row = header.map(() => "");
  for (const span of line) {
    const [best, next] = header
      .map((h, i) => ({
        i,
        distance: Math.min(
          Math.abs(span.x - h.x),
          Math.abs(span.right - h.right),
          Math.abs(span.x + span.right - h.x - h.right) / 2,
        ),
      }))
      .sort((a, b) => a.distance - b.distance);
    if (best.distance > 15 || next.distance - best.distance < 2 || row[best.i])
      throw new Error("Some PDF values do not line up with a single column. Use a spreadsheet export.");
    row[best.i] = span.text;
  }
  return row;
}

const amount = /^[+\-−(]?\p{Sc}?\s*\d[\d ',.’\u00a0\u202f]*[.,]\d{1,2}[+\-−)]?$/u;

export function pdfTable(pages: Line[][]) {
  const rows: string[][] = [];
  const totals: { label: string; value: string }[] = [];
  const period = new Set<string>();
  let headers: string[] = [];
  let wrappedColumn: number | undefined;
  for (const [index, page] of pages.entries()) {
    const problem = (message: string) => new Error("Page " + (index + 1) + " — " + message);
    if (!page.length) throw problem("No readable text. Use a text PDF or a spreadsheet export.");
    const dated = page.flatMap((line, i) =>
      line.length > 1 && line.some(({ text }) => looksDated(text) || shortDate.test(text)) ? [i] : [],
    );
    // A statement period can put a date beside a label above the table.
    // Anchor on a dated payment, then account for every line under its header.
    const anchor = dated.find((i) => page[i].length >= 3 || page[i].some((c) => amount.test(c.text)));
    const start = page.slice(0, anchor).findLastIndex((line) => line.length >= 3);
    const dates = dated.filter((i) => i > start);
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (anchor == null || start < 0)
      throw problem("Use a PDF with one headed transaction table on each page.");
    const header = page[start];
    const names = checkedHeadings(header.map((c) => c.text));
    if (index && JSON.stringify(headers) !== JSON.stringify(names))
      throw problem("The table headings changed. Use one statement per file.");
    headers = names;
    const payments = dates.map((i) => cells(page[i], header));
    let next = 0;
    for (const [i, line] of page.entries()) {
      if (i === dates[next]) {
        next++;
        continue;
      }
      if (i === start) continue;
      if (i < start || i > last)
        for (const { text } of line)
          for (const hit of text.matchAll(/\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20|21)\d{2}\b/g))
            period.add(hit[0]);

      // An undated, aligned text fragment may wrap above or below a payment.
      // The mapping must confirm that it belongs to the description column.
      const span = line[0];
      const y = span.y;
      if (i > start && line.length === 1 && y !== undefined && /\p{L}/u.test(span.text)) {
        const col = header.findIndex((h) => Math.abs(h.x - span.x) < 2);
        const distance = (n: number) => Math.abs((page[dates[n]]?.[0].y ?? Infinity) - y);
        const before = distance(next - 1),
          after = distance(next);
        if (col >= 0 && Math.min(before, after) <= 16) {
          if (Math.abs(before - after) < 1 || (wrappedColumn !== undefined && col !== wrappedColumn))
            throw problem("A description overlaps two payments. Use a spreadsheet export.");
          wrappedColumn = col;
          const row = payments[before < after ? next - 1 : next];
          row[col] = (before < after ? row[col] + " " + span.text : span.text + " " + row[col]).trim();
          continue;
        }
      }
      if (i >= first && i <= last) throw problem("A row has no clear date. Check the statement.");
      // Printed controls may share a line with account metadata. Keep just
      // the adjacent label and the local value. Dates are never part of a label.
      for (const [j, cell] of line.entries()) {
        if (!amount.test(cell.text)) continue;
        if (!j || (i > start && line.length !== 2) || !/\p{L}/u.test(line[j - 1].text))
          throw problem("There are amounts outside the transaction table. Check the statement.");
        const label = line[j - 1].text.replace(/\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b/g, "").trim();
        totals.push({ label, value: cell.text });
      }
    }
    rows.push(...payments);
  }
  return { ...bankTable([headers, ...rows], "pdf", totals), wrappedColumn, period: [...period] };
}
