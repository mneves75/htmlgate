// Makes a board quicker. A board is a form that the Worker answers with a page (src/board.ts): this sends the same form
// while it is used and puts the parts that changed in the page. What only the eye needs is kept here: the folded groups,
// the opened tags and the widths of the columns.
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("board"), rows = $("rows"), failed = $("failed");
const shell = form.parentElement!;
const pick = form.querySelector<HTMLSelectElement>("select[name=tag]"), order = form.querySelector<HTMLSelectElement>("select[name=sort]")!;

const shown = () => (rows.firstElementChild as HTMLElement).dataset.q!;
/** Not the address of this page: one that refused a form has the form's. */
const address = (query: string) => form.action + (query && `?${query}`);
const wait = (ms: number) => new Promise((over) => setTimeout(over, ms));
/** What a row is about: the Share's slug or the token's id. */
const rowOf = (el: Element) => el.closest("tr")?.querySelector(".flap")?.textContent ?? "";

/** What the board shows or, while a request runs, what that one asks. */
let asked = shown();
/** The page of what is asked, and nothing for the first one. */
const pageOf = () => new URLSearchParams(asked).get("page") ?? "";
/** The buttons pressed since the last answer. What is asked next still has them, except a page: that was one of another list. */
let pressed: [name: string, value: string][] = [];
const forget = (what: string) => { pressed = pressed.filter(([name]) => name !== what); };
let running: AbortController | undefined;
let typing: ReturnType<typeof setTimeout> | undefined;

function ask(button = "", value = ""): void {
  clearTimeout(typing);
  typing = undefined;
  forget("page");
  if (button) pressed.push([button, value]);
  const fields = [...(new FormData(form) as Iterable<[string, string]>), ...pressed].filter(([, value]) => value !== "");
  const query = new URLSearchParams(fields).toString();
  if (query !== asked || !failed.hidden) void send(query);
  else if (!running) shell.ariaBusy = null;
}

/** Asks once more before it gives up: a phone that wakes often drops the first request. */
async function send(query: string): Promise<void> {
  running?.abort();
  const mine = running = new AbortController();
  const late = setTimeout(() => mine.abort(), 15_000);
  const read = async () => {
    const res = await fetch(address(query), { redirect: "manual", signal: mine.signal });
    return res.status < 500 ? new DOMParser().parseFromString(await res.text(), "text/html") : null;
  };
  asked = query;
  shell.ariaBusy = "true";
  let answer = await read().catch(() => null);
  if (!answer && !mine.signal.aborted) {
    await wait(1000);
    answer = await read().catch(() => null);
  }
  clearTimeout(late);
  // A press counts only when it ends on what it began on, so one under way ends before anything is replaced. It has a
  // second: a finger can rest on the screen for long.
  for (let waits = 60; waits-- && document.querySelector(":active");) await wait(16);
  if (running !== mine) return;
  running = undefined;
  // No board in it: they signed out, or it is no longer theirs to read. Going there says which, and leaves nothing here.
  if (answer && !answer.getElementById("rows")) return location.assign(address(query));
  shell.ariaBusy = null;
  failed.hidden = answer !== null;
  if (answer) show(answer);
}

/** Tells a control in the page before and after its part is replaced. */
const same = (el: Element) => el.id || [(el as HTMLButtonElement).value, el.getAttribute("href"), el.ariaLabel, rowOf(el)].join();

function show(answer: Document): void {
  const at = document.activeElement, part = at?.closest("[data-part]"), was = at && same(at);
  // A shorter list does not pull up what is under it on the screen.
  shell.style.minBlockSize = `${Math.min(shell.offsetHeight, innerHeight)}px`;
  for (const next of answer.querySelectorAll("[data-part]")) $(next.id)?.replaceChildren(...next.childNodes);
  asked = shown();
  pressed = [];
  if (pick) pick.value = "";
  order.value = new URLSearchParams(asked).get("sort") ?? "";
  history.replaceState(null, "", address(asked));
  dress();
  if (!part) return;
  // The pressed button went with its part: its twin takes the focus, or what comes nearest where it is gone or disabled.
  const twin = [...part.querySelectorAll<HTMLElement>("a, button, [tabindex]")].find((el) => same(el) === was);
  for (const el of part.id === "pager" ? [twin, $("previous"), $("next")] : [twin, pick]) {
    el?.focus({ preventScroll: true });
    if (el && el === document.activeElement) break;
  }
}

const folded = new Set<string>(), opened = new Set<string>();
/** Of each column: the width the style sheet gave it, and the one it has since a column was resized by hand. */
const widths = new Map<string, { own: number; now: number }>();

/** New rows are folded, opened and sized as the ones before them were. Only this script can fold and resize, so it makes what does. */
function dress(): void {
  for (const th of rows.querySelectorAll(".hg-th:not(:has(.hg-resizer))")) {
    th.append(Object.assign(document.createElement("span"), {
      className: "hg-resizer", role: "separator", tabIndex: 0, ariaOrientation: "vertical", ariaLabel: shell.dataset.resize!.replace("%", th.textContent),
      ariaValueMin: "64", ariaValueMax: "640",
    }));
  }
  for (const head of rows.querySelectorAll("span.hg-group-toggle")) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: head.className, value: head.firstElementChild!.textContent });
    b.append(...head.childNodes);
    head.replaceWith(b);
  }
  for (const b of rows.querySelectorAll<HTMLButtonElement>(".hg-group-toggle")) b.ariaExpanded = String(!folded.has(b.value));
  for (const tags of rows.querySelectorAll(".hg-row-tags-inline")) tags.classList.toggle("is-open", opened.has(rowOf(tags)));
  size();
}

function size(): void {
  const table = rows.querySelector("table");
  if (!table) return;
  let total = 0;
  const { cells } = table.tHead!.rows[0]!;
  for (const th of cells) {
    const width = widths.get(th.className)?.now;
    th.style.inlineSize = width ? `${width}px` : "";
    if (widths.size) total += width ?? th.offsetWidth;
  }
  table.style.inlineSize = widths.size ? `${total}px` : "";
  table.parentElement!.classList.toggle("is-sized", widths.size > 0);
  for (const th of cells) th.lastElementChild!.ariaValueNow = String(th.offsetWidth);
}

/**
 * A width set by hand fixes every column: until then the style sheet shares the room between them. With no width named
 * the column has its own again, and once each has, the style sheet has them back.
 */
function resize(th: HTMLElement, to?: number): void {
  for (const { className, offsetWidth } of (th.parentElement as HTMLTableRowElement).cells) {
    if (!widths.has(className)) widths.set(className, { own: offsetWidth, now: offsetWidth });
  }
  const width = widths.get(th.className)!;
  width.now = to === undefined ? width.own : Math.round(Math.min(Math.max(to, 64), 640));
  if ([...widths.values()].every(({ own, now }) => own === now)) widths.clear();
  size();
}

dress();
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const b = e.submitter as HTMLButtonElement | null;
  // Pressed again before the next page came, it is the one after that.
  const step = b?.id === "next" ? 1 : b?.id === "previous" ? -1 : 0;
  ask(b?.name, step ? String(Math.max(1, Number(pageOf() || 1) + step)) : b?.value);
});
form.addEventListener("input", (e) => {
  if ((e.target as HTMLInputElement).type !== "search") return;
  shell.ariaBusy = "true";
  clearTimeout(typing);
  typing = setTimeout(() => ask(), 160);
});
shell.addEventListener("change", (e) => {
  const { name, value } = e.target as HTMLInputElement;
  // Like one pressed in a row, a tag is added to what is asked: the next one chosen does not take its place.
  if (name === "tag") {
    pick!.value = "";
    return ask(name, value);
  }
  // Chosen last, an order holds over the headings pressed before it.
  if (name === "sort") forget("by");
  if (name === "group") folded.clear();
  // These two only show the same rows another way, so the page stays: the one shown, or the one on its way.
  if ((name === "group" || name === "hide") && !typing) ask("page", pageOf());
  else ask();
});
failed.querySelector("button")!.addEventListener("click", () => void send(asked));

rows.addEventListener("click", (e) => {
  const b = (e.target as Element).closest("button");
  if (b?.matches(".hg-group-toggle")) {
    if (!folded.delete(b.value)) folded.add(b.value);
    dress();
  } else if (b?.matches(".hg-row-more")) {
    opened.add(rowOf(b));
    dress();
    (b.parentElement!.children[3] as HTMLElement).focus();
  }
});

const handle = (e: Event) => ((e.target as Element).matches(".hg-resizer") ? e.target as HTMLElement : null);
// Heard on the whole page: only then does Safari on a phone say what is being pressed, which send() asks.
addEventListener("pointerdown", (e) => {
  const bar = handle(e);
  if (!bar || e.button !== 0) return;
  const th = bar.parentElement!, from = e.clientX, width = th.offsetWidth;
  const drag = new AbortController();
  bar.setPointerCapture(e.pointerId);
  bar.addEventListener("pointermove", (move) => resize(th, width + move.clientX - from), drag);
  bar.addEventListener("lostpointercapture", () => drag.abort(), drag);
});
rows.addEventListener("focusin", (e) => {
  const bar = handle(e);
  if (bar) bar.ariaValueNow = String(bar.parentElement!.offsetWidth);
});
rows.addEventListener("dblclick", (e) => {
  const bar = handle(e);
  if (bar) resize(bar.parentElement!);
});
rows.addEventListener("keydown", (e) => {
  const th = handle(e)?.parentElement;
  const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
  if (!th || (!step && e.key !== "Home")) return;
  e.preventDefault();
  resize(th, step ? th.offsetWidth + step * (e.shiftKey ? 32 : 20) : undefined);
});
