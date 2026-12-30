/** Markup that may be placed in a page as it is. Only `html` makes one. */
export class Safe {
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
}
export type Part = Safe | string | number | null | undefined | false | readonly Part[];

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const text = (p: Part): string =>
  p instanceof Safe ? p.s
    : Array.isArray(p) ? p.map(text).join("")
      : p == null || p === false ? ""
        : String(p).replace(/[&<>"']/g, (c) => ESC[c]!);

/** Every value is escaped unless it is markup made here: a title or a tag cannot become an element. */
export const html = (lit: TemplateStringsArray, ...parts: Part[]): Safe =>
  new Safe(lit.reduce((out, s, i) => out + text(parts[i - 1]) + s));

/** An icon drawn with one line. It says nothing: what it stands for is in words beside it. */
export const ico = (d: Part): Safe =>
  html`<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true">${typeof d === "string" ? html`<path d="${d}"/>` : d}</svg>`;
