// Makes a board quicker. A board is a form that the Worker answers with a page (src/board.ts): this sends the same form
// while it is used and puts the parts that changed in the page. What only the eye needs is kept here: the folded groups,
// the opened tags and the widths of the columns.
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("board"), rows = $("rows"), failed = $("failed");
const shell = form.parentElement!;
const pick = form.querySelector<HTMLSelectElement>("select[name=tag]");

const shown = () => (rows.firstElementChild as HTMLElement).dataset.q!;
const address = (query: string) => (query ? `?${query}` : location.pathname);
/** What a row is about: the Share's slug or the token's id. */
const rowOf = (el: Element) => el.closest("tr")?.querySelector(".flap")?.textContent ?? "";

/** What the board shows or, while a request runs, what that one asks. */
let asked = shown();
/** The buttons pressed since the last answer. What is asked next still has them, except a page: that was one of another list. */
let pressed: [name: string, value: string][] = [];
let running: AbortController | undefined;
let typing: ReturnType<typeof setTimeout> | undefined;

function ask(button?: HTMLButtonElement | null): void {
  clearTimeout(typing);
  pressed = pressed.filter(([name]) => name !== "page");
  if (button?.name) pressed.push([button.name, button.value]);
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
    await new Promise((again) => setTimeout(again, 1000));
    answer = await read().catch(() => null);
  }
  clearTimeout(late);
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
const widths = new Map<string, number>();

/** New rows are folded, opened and sized as the ones before them were. Only this script can use the handles, so it makes them. */
function dress(): void {
  for (const th of rows.querySelectorAll(".hg-th:not(:has(.hg-resizer))")) {
    th.append(Object.assign(document.createElement("span"), {
      className: "hg-resizer", role: "separator", tabIndex: 0, ariaOrientation: "vertical", ariaLabel: shell.dataset.resize!.replace("%", th.textContent),
      ariaValueMin: "64", ariaValueMax: "640", ariaValueNow: "64",
    }));
  }
  for (const b of rows.querySelectorAll<HTMLButtonElement>(".hg-group-toggle")) b.ariaExpanded = String(!folded.has(b.value));
  for (const tags of rows.querySelectorAll(".hg-row-tags-inline")) tags.classList.toggle("is-open", opened.has(rowOf(tags)));
  size();
}

function size(): void {
  const table = rows.querySelector("table");
  if (!table) return;
  let total = 0;
  for (const th of table.tHead!.rows[0]!.cells) {
    const width = widths.get(th.className);
    th.style.inlineSize = width ? `${width}px` : "";
    if (widths.size) total += width ?? th.offsetWidth;
    if (width) th.lastElementChild!.ariaValueNow = String(width);
  }
  table.style.inlineSize = widths.size ? `${total}px` : "";
  table.parentElement!.classList.toggle("is-sized", widths.size > 0);
}

/** A width set by hand fixes every column: until then the style sheet shares the room between them. */
function resize(th: HTMLElement, width: number): void {
  if (!widths.size) for (const each of (th.parentElement as HTMLTableRowElement).cells) widths.set(each.className, each.offsetWidth);
  widths.set(th.className, Math.round(Math.min(Math.max(width, 64), 640)));
  size();
}

dress();
form.addEventListener("submit", (e) => {
  e.preventDefault();
  ask(e.submitter as HTMLButtonElement | null);
});
form.addEventListener("input", (e) => {
  if ((e.target as HTMLInputElement).type !== "search") return;
  shell.ariaBusy = "true";
  clearTimeout(typing);
  typing = setTimeout(ask, 160);
});
shell.addEventListener("change", (e) => {
  const { name } = e.target as HTMLInputElement;
  if (name === "group") folded.clear();
  // These two only show the same rows another way, so the page stays.
  ask(name === "group" || name === "hide" ? $("pager").querySelector<HTMLButtonElement>("[aria-current]") : null);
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
rows.addEventListener("pointerdown", (e) => {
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
  if (!handle(e)) return;
  widths.clear();
  size();
});
rows.addEventListener("keydown", (e) => {
  const th = handle(e)?.parentElement;
  const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
  if (!th || (!step && e.key !== "Home")) return;
  e.preventDefault();
  if (step) return resize(th, th.offsetWidth + step * (e.shiftKey ? 32 : 20));
  widths.clear();
  size();
});
