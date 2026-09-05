/**
 * DOCUMENT EXPORT
 * ===============
 *
 * One document model, two renderers. Callers describe *what* they are
 * exporting — a heading, some figures, some tables — and never touch HTML,
 * so an invoice and a sales report come out looking like the same product.
 *
 * PDF is produced through the browser's own print pipeline rather than a
 * bundled PDF library. That is a deliberate trade: the print path renders real
 * text (selectable, searchable, and correct for any font or script the page
 * already displays), paginates tables with repeating headers for free, and
 * adds nothing to the bundle. The cost is one extra click in the print dialog,
 * which is a fair price for a document that actually looks designed.
 *
 * XLS is an Excel-readable HTML workbook. Numbers are emitted unformatted so
 * they arrive as numbers a recipient can sum, while the display formatting
 * lives in a neighbouring column where it cannot poison the arithmetic.
 */

export interface ExportColumn<T> {
  header: string;
  /** Display text. Used verbatim in the PDF. */
  value: (row: T) => string;
  /**
   * The underlying number, when the cell is one. Supplying it makes the
   * spreadsheet cell numeric and right-aligns the printed column.
   */
  numeric?: (row: T) => number | null;
}

export interface ExportSection<T = never> {
  title: string;
  columns: ExportColumn<T>[];
  rows: T[];
  /** Rendered under the section heading. */
  note?: string;
  /** A closing row (totals). Values align to the columns by index. */
  total?: string[];
}

export interface ExportDocument {
  /** Used for the page heading, the print title and the file name. */
  title: string;
  subtitle?: string;
  /** Label/value pairs shown in the document header block. */
  meta?: Array<[string, string]>;
  /** Headline figures shown as cards above the tables. */
  highlights?: Array<{ label: string; value: string; note?: string }>;
  // Sections are heterogeneous by nature; each carries its own row type.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sections: Array<ExportSection<any>>;
  footer?: string;
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

const fileStem = (title: string) =>
  title
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase() || "export";

const printedOn = () =>
  new Date().toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

// ------------------------------------------------------------------
// PDF
// ------------------------------------------------------------------

/**
 * The print stylesheet. Colours match the application's own palette so an
 * exported document is recognisably from the same system, and the whole thing
 * degrades to legible black-on-white when a printer drops backgrounds.
 */
const printStyles = `
  @page { size: A4; margin: 14mm 12mm 16mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: "Inter", "Segoe UI", system-ui, sans-serif;
    font-size: 11px;
    line-height: 1.5;
    color: #23324b;
    background: #fff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet { max-width: 860px; margin: 0 auto; padding: 8px 0 0; }
  .masthead {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    padding-bottom: 16px;
    border-bottom: 3px solid #2864d7;
  }
  .brand { display: flex; align-items: center; gap: 9px; }
  .brand-mark {
    width: 30px; height: 30px; border-radius: 8px;
    background: #2864d7; color: #fff;
    display: flex; align-items: center; justify-content: center;
    font-weight: 700; font-size: 13px; letter-spacing: .5px;
  }
  .brand-name { font-size: 15px; font-weight: 700; letter-spacing: -.2px; }
  .brand-name span { color: #2864d7; }
  .brand-tag { font-size: 9.5px; color: #738099; letter-spacing: .3px; text-transform: uppercase; }
  .headline { text-align: right; }
  .headline h1 { margin: 0; font-size: 21px; letter-spacing: -.4px; }
  .headline p { margin: 3px 0 0; color: #738099; font-size: 11px; }
  .meta {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px 22px;
    margin: 16px 0 0;
    padding: 13px 15px;
    background: #f6f8fc;
    border: 1px solid #e4e9f1;
    border-radius: 10px;
  }
  .meta div { min-width: 0; }
  .meta dt { font-size: 9px; text-transform: uppercase; letter-spacing: .6px; color: #738099; }
  .meta dd { margin: 2px 0 0; font-weight: 600; font-size: 11.5px; word-break: break-word; }
  .highlights { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
  .highlight {
    flex: 1 1 150px;
    border: 1px solid #e4e9f1;
    border-left: 3px solid #2864d7;
    border-radius: 10px;
    padding: 11px 13px;
  }
  .highlight span { font-size: 9px; text-transform: uppercase; letter-spacing: .6px; color: #738099; }
  .highlight strong { display: block; font-size: 17px; margin-top: 3px; letter-spacing: -.3px; }
  .highlight small { color: #738099; }
  section { margin-top: 20px; break-inside: auto; }
  section h2 { margin: 0 0 3px; font-size: 12.5px; letter-spacing: -.1px; }
  section p.note { margin: 0 0 8px; color: #738099; font-size: 10px; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  th {
    text-align: left;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: .6px;
    color: #55617a;
    background: #f6f8fc;
    padding: 7px 9px;
    border-bottom: 1px solid #dce3ee;
  }
  td { padding: 7px 9px; border-bottom: 1px solid #eef1f7; vertical-align: top; }
  tr { break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #fbfcfe; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  tfoot td { font-weight: 700; border-top: 2px solid #23324b; border-bottom: none; background: #fff; }
  .empty { padding: 14px 9px; color: #738099; font-style: italic; }
  footer {
    margin-top: 26px; padding-top: 10px;
    border-top: 1px solid #e4e9f1;
    display: flex; justify-content: space-between; gap: 16px;
    color: #738099; font-size: 9.5px;
  }
`;

function sectionHtml<T>(section: ExportSection<T>): string {
  const head = section.columns
    .map((c) => `<th class="${c.numeric ? "num" : ""}">${escapeHtml(c.header)}</th>`)
    .join("");

  const body = section.rows.length
    ? section.rows
        .map(
          (row) =>
            `<tr>${section.columns
              .map((c) => `<td class="${c.numeric ? "num" : ""}">${escapeHtml(c.value(row))}</td>`)
              .join("")}</tr>`,
        )
        .join("")
    : `<tr><td class="empty" colspan="${section.columns.length}">No records for this selection.</td></tr>`;

  const foot = section.total
    ? `<tfoot><tr>${section.total
        .map((v, i) => `<td class="${section.columns[i]?.numeric ? "num" : ""}">${escapeHtml(v)}</td>`)
        .join("")}</tr></tfoot>`
    : "";

  return `<section>
    <h2>${escapeHtml(section.title)}</h2>
    ${section.note ? `<p class="note">${escapeHtml(section.note)}</p>` : ""}
    <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>
  </section>`;
}

function documentHtml(doc: ExportDocument): string {
  const meta = doc.meta?.length
    ? `<dl class="meta">${doc.meta
        .map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`)
        .join("")}</dl>`
    : "";

  const highlights = doc.highlights?.length
    ? `<div class="highlights">${doc.highlights
        .map(
          (h) =>
            `<div class="highlight"><span>${escapeHtml(h.label)}</span><strong>${escapeHtml(h.value)}</strong>${
              h.note ? `<small>${escapeHtml(h.note)}</small>` : ""
            }</div>`,
        )
        .join("")}</div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(doc.title)}</title>
<style>${printStyles}</style>
</head>
<body>
<div class="sheet">
  <div class="masthead">
    <div class="brand">
      <div class="brand-mark">DF</div>
      <div>
        <div class="brand-name">DealFlow<span>360</span></div>
        <div class="brand-tag">Sales operations</div>
      </div>
    </div>
    <div class="headline">
      <h1>${escapeHtml(doc.title)}</h1>
      ${doc.subtitle ? `<p>${escapeHtml(doc.subtitle)}</p>` : ""}
    </div>
  </div>
  ${meta}
  ${highlights}
  ${doc.sections.map(sectionHtml).join("")}
  <footer>
    <span>${escapeHtml(doc.footer ?? "Generated by DealFlow360.")}</span>
    <span>Generated ${escapeHtml(printedOn())}</span>
  </footer>
</div>
</body>
</html>`;
}

/**
 * Renders the document and opens the print dialog.
 *
 * This deliberately does NOT use window.open. A popup is blockable, arrives
 * behind the current tab, and — the reason this was broken — window.open with
 * `noopener` in its feature string is specified to return null, so the caller
 * could never tell a blocked popup from a successful one and always reported
 * failure. An off-screen iframe has none of those problems: it is same-origin,
 * needs no user permission, and cannot be blocked.
 *
 * Returns false only if the iframe's document is genuinely unreachable, which
 * would mean something is very wrong with the page.
 */
export function exportPdf(doc: ExportDocument): boolean {
  const frame = document.createElement("iframe");
  // Kept in the layout but out of sight: `display: none` stops some browsers
  // from laying the document out at all, which prints a blank page.
  frame.setAttribute("aria-hidden", "true");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "1px";
  frame.style.height = "1px";
  frame.style.opacity = "0";
  frame.style.border = "0";
  document.body.appendChild(frame);

  const inner = frame.contentWindow;
  const innerDoc = inner?.document;
  if (!inner || !innerDoc) {
    frame.remove();
    return false;
  }

  innerDoc.open();
  innerDoc.write(documentHtml(doc));
  innerDoc.close();

  const print = () => {
    inner.focus();
    inner.print();
    // The dialog is modal, so removal happens after it closes. The delay
    // covers browsers that return from print() before the dialog is done.
    setTimeout(() => frame.remove(), 1000);
  };

  // Wait for the iframe's own load event where possible, so fonts and layout
  // are settled before the dialog measures the page.
  if (innerDoc.readyState === "complete") setTimeout(print, 50);
  else frame.addEventListener("load", () => setTimeout(print, 50), { once: true });

  return true;
}

// ------------------------------------------------------------------
// XLS
// ------------------------------------------------------------------

function worksheetHtml<T>(section: ExportSection<T>): string {
  const head = section.columns.map((c) => `<th>${escapeHtml(c.header)}</th>`).join("");

  const rows = section.rows
    .map(
      (row) =>
        `<tr>${section.columns
          .map((c) => {
            const n = c.numeric?.(row);
            // A numeric cell carries the raw number so the recipient can sum,
            // sort and chart it; the formatted string would arrive as text.
            return n == null || !Number.isFinite(n)
              ? `<td>${escapeHtml(c.value(row))}</td>`
              : `<td class="n" x:num>${n}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");

  const foot = section.total
    ? `<tr class="total">${section.total.map((v) => `<td>${escapeHtml(v)}</td>`).join("")}</tr>`
    : "";

  return `<table><thead><tr>${head}</tr></thead><tbody>${rows}${foot}</tbody></table>`;
}

/**
 * Writes an Excel-readable workbook.
 *
 * Each section becomes its own named worksheet, so a report's summary and its
 * detail do not end up stacked in one sheet with blank rows between them.
 */
export function exportXls(doc: ExportDocument) {
  const sheets = doc.sections
    .map(
      (section, i) => `
      <x:ExcelWorksheet>
        <x:Name>${escapeHtml(sheetName(section.title, i))}</x:Name>
        <x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions>
      </x:ExcelWorksheet>`,
    )
    .join("");

  const header = `<table>
    <tr><td class="h1">${escapeHtml(doc.title)}</td></tr>
    ${doc.subtitle ? `<tr><td class="sub">${escapeHtml(doc.subtitle)}</td></tr>` : ""}
    <tr><td class="sub">Generated ${escapeHtml(printedOn())}</td></tr>
    ${(doc.meta ?? []).map(([k, v]) => `<tr><td class="k">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join("")}
    ${(doc.highlights ?? [])
      .map((h) => `<tr><td class="k">${escapeHtml(h.label)}</td><td>${escapeHtml(h.value)}</td></tr>`)
      .join("")}
  </table>`;

  const body = doc.sections
    .map((section) => `<h3>${escapeHtml(section.title)}</h3>${worksheetHtml(section)}`)
    .join("<br/>");

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head>
<meta charset="utf-8">
<!--[if gte mso 9]><xml>
  <x:ExcelWorkbook><x:ExcelWorksheets>${sheets}</x:ExcelWorksheets></x:ExcelWorkbook>
</xml><![endif]-->
<style>
  td, th { font-family: Calibri, sans-serif; font-size: 11pt; }
  th { background: #2864d7; color: #ffffff; font-weight: bold; text-align: left; }
  .h1 { font-size: 16pt; font-weight: bold; }
  .sub { color: #738099; }
  .k { font-weight: bold; }
  .n { mso-number-format: "0.00"; }
  .total { font-weight: bold; background: #f6f8fc; }
</style>
</head>
<body>${header}<br/>${body}</body>
</html>`;

  download(
    new Blob(["﻿" + html], { type: "application/vnd.ms-excel;charset=utf-8" }),
    `${fileStem(doc.title)}.xls`,
  );
}

/** Excel forbids these characters in a sheet name and caps it at 31 chars. */
function sheetName(title: string, index: number) {
  const cleaned = title.replace(/[\\/?*[\]:]/g, " ").trim();
  return (cleaned || `Sheet ${index + 1}`).slice(0, 31);
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked on the next tick: revoking synchronously can beat the download
  // in some browsers and produce an empty file.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
