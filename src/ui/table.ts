/**
 * A board as markup. The Worker writes the first page with this and the browser writes every later one, so what the
 * script draws is what was already there and nothing moves when it starts. Strings only: no DOM in this file.
 * Node also loads it as it is (scripts/bench.ts imports the pages): only syntax that can be erased, and `.ts` in
 * every import of a value here and in what this board imports.
 */
import type { BoardSort } from "./components/board-utils";

/** Markup that may be placed in a page as it is. Only `html` makes one. */
export class Safe {
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
}
export type Part = Safe | string | number | null | undefined | false | readonly Part[];

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const text = (p: Part): string =>
  p instanceof Safe ? p.s
    : Array.isArray(p) ? p.map(text).join("")
      : p == null || p === false ? ""
        : String(p).replace(/[&<>"']/g, (c) => ESC[c]!);
/** Every value is escaped unless it is markup made here: a title or a tag cannot become an element. */
export const html = (lit: TemplateStringsArray, ...parts: Part[]): Safe =>
  new Safe(lit.reduce((out, s, i) => out + text(parts[i - 1]) + s));

const ico = (d: string) => html`<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const OPEN = ico("m6 9 6 6 6-6");
const SHUT = ico("m9 6 6 6-6 6");
const SORT = html`<svg class="ui-ico ui-sort-ico" viewBox="0 0 16 16" aria-hidden="true"><path class="sort-up" d="M5 6.5 8 3.5l3 3"/><path class="sort-down" d="M5 9.5 8 12.5l3-3"/></svg>`;

/** 08:00 on flaps over its date, both read from the one instant. */
export const time = (ms: number): Safe => {
  const iso = new Date(ms).toISOString();
  return html`<time datetime="${iso}"><span class="flap">${iso.slice(11, 16)}</span> <span class="date">${iso.slice(0, 10)} UTC</span></time>`;
};

export interface Column<T> {
  id: string;
  head: string;
  /** The direction of the first click on its heading. Absent: the column does not sort. */
  sort?: "asc" | "desc";
  /** It cannot be hidden. */
  fixed?: boolean;
  cell: (row: T) => Part;
}

export interface Rows<T> {
  caption: string;
  captionId: string;
  cols: Column<T>[];
  id: (row: T) => string;
  rowClass?: (row: T) => string;
  /** More attributes for a row: what the script reads back instead of receiving the rows twice. */
  attrs?: (row: T) => Part;
}

export interface View<T> {
  sort: BoardSort;
  cols?: Column<T>[];
  group?: { col: string; of: (row: T) => string; open: (label: string) => boolean; count: (n: number) => string; toggle: (label: string) => string };
}

/** With no view the page has no script: its headings are text, not buttons that would do nothing. */
export function table<T>(b: Rows<T>, rows: T[], view?: View<T>): Safe {
  const cols = view?.cols ?? b.cols;
  const g = view?.group;
  const tr = (r: T) => {
    const cls = b.rowClass?.(r);
    return html`<tr class="hg-data-row${cls ? ` ${cls}` : ""}" data-id="${b.id(r)}"${b.attrs?.(r)}>${cols.map((c) => html`<td class="hg-col-${c.id}" data-l="${c.head}">${c.id === g?.col ? "" : c.cell(r)}</td>`)}</tr>`;
  };
  const th = (c: Column<T>) => {
    const dir = view?.sort?.id === c.id ? (view.sort.desc ? "descending" : "ascending") : "";
    return html`<th scope="col" class="hg-th hg-col-${c.id}"${dir && html` aria-sort="${dir}"`}>${view && c.sort ? html`<button type="button" class="hg-sort-btn" data-sort="${c.id}"><span>${c.head}</span>${SORT}</button>` : html`<span class="hg-th-plain">${c.head}</span>`}</th>`;
  };
  let body: Part = rows.map(tr);
  if (g) {
    const groups = new Map<string, T[]>();
    for (const r of rows) {
      const label = g.of(r);
      const list = groups.get(label);
      if (list) list.push(r);
      else groups.set(label, [r]);
    }
    body = [...groups].map(([label, list]) => {
      const open = g.open(label);
      return [
        html`<tr class="hg-group-row"><td colspan="${cols.length}"><button type="button" class="hg-group-toggle" aria-expanded="${String(open)}" aria-label="${g.toggle(label)}" data-group="${label}">${open ? OPEN : SHUT}<span class="hg-group-label">${label}</span><span class="hg-group-count">${g.count(list.length)}</span></button></td></tr>`,
        open && list.map(tr),
      ];
    });
  }
  return html`<div class="board hg-table-wrap"><table class="hg-table"><caption id="${b.captionId}" class="lbl">${b.caption}</caption><thead><tr>${cols.map(th)}</tr></thead><tbody>${body}</tbody></table></div>`;
}
