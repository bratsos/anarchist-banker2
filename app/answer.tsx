import Markdown from "markdown-to-jsx";
import type { ComponentProps, PropsWithChildren } from "react";

// Keep the real column headings for assistive technology. On a narrow
// screen the same labels also sit next to the values in each row.
function labelColumns(table: HTMLTableElement | null) {
  const headings = table?.tHead?.rows[0]?.cells;
  if (!table || !headings || headings.length < 4) return;
  table.className = "wide-answer";
  for (const row of table.tBodies[0]?.rows ?? []) {
    for (const cell of row.cells) cell.dataset.label = headings[cell.cellIndex]?.textContent ?? "";
  }
}

// Model output can format text, never fetch images or create links. Sources
// come from the application's own report filters.
const options = {
  disableParsingRawHTML: true,
  ignoreHTMLBlocks: true,
  disableAutoLink: true,
  disableFrontmatter: true,
  forceBlock: true,
  sanitizer: () => null,
  overrides: {
    a: ({ children }: PropsWithChildren) => <>{children}</>,
    td: ({ children, style }: ComponentProps<"td">) => (
      <td style={style}>
        <span>{children}</span>
      </td>
    ),
    img: ({ alt }: { alt?: string }) => alt ?? null,
    table: ({ children }: PropsWithChildren) => (
      <div className="answer-table" role="region" aria-label="Answer table" tabIndex={0}>
        <table ref={labelColumns}>{children}</table>
      </div>
    ),
  },
};

export default function Answer({ text }: { text: string }) {
  return (
    <div className="answer">
      <Markdown options={options}>{text}</Markdown>
    </div>
  );
}
