import { measureBar, measureRecordHead, measureSteps, measureTabs, settleTabs } from "./fold-measure";
import { measureRowDeeds } from "./row-deed";

/**
 * The page's script before its first paint (`foldScript`, once in the page's head; each `Workspace` calls it after its
 * markup): it folds every head with the measuring of fold-measure.ts, so the server's page shows what the live page
 * keeps. A module of the server alone: the browser's build of @k2b/ui sends an empty text in its place
 * (scripts/build.ts), since a page in the browser never makes this script again.
 */

/**
 * Before the first paint, every head in `scope` that comes alive (a `Bar` with an end or tabs, a record's own head) folds as
 * the live page will (bar-fold.ts), and every row of tabs in it shows as it will (`Tabs`). A head comes alive inside an island (`solid-island`, `solid-client`) or
 * on a page that hydrates whole (Solid's hydration script, `_$HY`); a head of a page without scripts of its own is left
 * as it is, since nothing would ever open its "…". It sets attributes, the quiet toolbar's least and the counts of
 * "Mehr" only, never makes or moves a node, and leaves a bar already measured (`data-k2-fitted`, by the script of a
 * workspace inside) as it is; until each head comes alive, a late font or a new width folds it again. The
 * measuring functions come as arguments, so its text can be sent.
 */
export function prepaint(
  scope: Element | null,
  bars: typeof measureBar,
  tabs: typeof measureTabs,
  settle: typeof settleTabs,
  steps: typeof measureSteps,
  deeds: typeof measureRowDeeds,
  place: typeof measureRecordHead,
): void {
  if (!scope) return;
  // the height of a list's search, under which its column heads stand while the search stays (filter-hold.ts)
  for (const box of scope.querySelectorAll<HTMLElement>(".k2-filters"))
    box.parentElement?.style.setProperty("--k2-filters-h", `${box.getBoundingClientRect().height}px`);
  // the height of what an app draws above the rows of its list, under which the heads of groups stand (virtual-list.tsx)
  for (const head of scope.querySelectorAll<HTMLElement>(".k2-virtual-head + .k2-virtual"))
    head.style.setProperty("--k2-virtual-head", `${head.previousElementSibling?.getBoundingClientRect().height ?? 0}px`);
  // the phone rows of a table in an application's own scroll area: what stays at the top of the record's column does not
  // stand in there, so the headings of their groups begin at the area's top, as `ownArea` says it live (table-room.ts)
  for (const list of scope.querySelectorAll<HTMLElement>(".k2-scroll[data-head] .k2-table-phone[data-grouped]")) {
    let area = list.parentElement;
    while (
      area &&
      !area.matches(".k2-scroll, .k2-table-phone, .k2-table-scroll") &&
      !/^(auto|scroll)$/.test(getComputedStyle(area).overflowY)
    )
      area = area.parentElement;
    if (area && !area.matches(".k2-scroll, .k2-table-phone, .k2-table-scroll")) list.style.setProperty("--k2-table-offset", "0px");
  }
  // A row's deed goes below its text where the name would get too little room (row-deed.ts), and until the row comes
  // alive a new width places it again. All rows are measured together.
  const acts = [...scope.querySelectorAll<HTMLElement>(".k2-row[data-action]:not([data-lines='1']):is([data-time], [data-beside])")].filter(
    (row) => !("k2Alive" in row),
  );
  const placeDeeds = (some: HTMLElement[]) => deeds(some.filter((row) => row.isConnected && !("k2Alive" in row)));
  placeDeeds(acts);
  if (acts.length > 0 && typeof ResizeObserver === "function") {
    const watch = new ResizeObserver((changes) => {
      const changed: HTMLElement[] = [];
      for (const { target } of changes) {
        if (!(target instanceof HTMLElement)) continue;
        if ("k2Alive" in target || !target.isConnected) watch.unobserve(target);
        else changed.push(target);
      }
      if (changed.length > 0) requestAnimationFrame(() => placeDeeds(changed));
    });
    for (const row of acts) watch.observe(row);
    // A late font makes the amount and the deed wider without changing the row's size. In the next frame, as above: the
    // fonts may be ready while a resize is delivered.
    document.fonts?.ready.then(() => requestAnimationFrame(() => placeDeeds(acts)));
  }
  // A way of steps (`Steps`) runs across where its words fit and down where they do not, as the live way does once it
  // comes alive (`k2Alive`, components.tsx). Until then a new width or a late font folds it again, also on a page that
  // never comes alive, since a way that runs down needs no script.
  const ways = [...scope.querySelectorAll<HTMLElement>(".k2-steps:not([data-vertical])")].filter((list) => !("k2Alive" in list));
  const foldWay = (list: HTMLElement) => {
    if (list.isConnected && !("k2Alive" in list)) list.toggleAttribute("data-fold", !steps(list));
  };
  for (const list of ways) foldWay(list);
  if (ways.length > 0 && typeof ResizeObserver === "function") {
    const watch = new ResizeObserver((changes) => {
      for (const { target } of changes) {
        if (!(target instanceof HTMLElement)) continue;
        if ("k2Alive" in target || !target.isConnected) watch.unobserve(target);
        // in the next frame: a fold inside this delivery changes the height it watches, which stays undelivered
        else requestAnimationFrame(() => foldWay(target));
      }
    });
    for (const list of ways) watch.observe(list);
    document.fonts?.ready.then(() => {
      for (const list of ways) foldWay(list);
    });
  }
  const live = (element: Element) => element.closest("solid-island, solid-client") !== null || "_$HY" in globalThis;
  // A head is a bar that comes alive, or tabs where no such bar holds them (an island of tabs in a bar of the server's
  // page alone). A head that came alive (`Bar` and `Tabs` mark themselves `k2Alive` as they mount, also before this
  // script ran, and send "k2-alive") folds itself from then on, and this script leaves it as it is.
  const headOf = (part: Element) => {
    const bar = part.closest('.k2-bar[data-k2-part="Bar"]');
    return bar && live(bar) ? bar : part;
  };
  const awake = (head: Element) => "k2Alive" in head;
  const asleep = (part: Element) => live(part) && !awake(headOf(part));
  // a count's words in the text node Solid holds, so the live page writes on in the same node, and their room: one
  // figure per sign (`--k2-digits`), as `digitsRoom` gives it live
  const write = (element: HTMLElement, words: string) => {
    const only = element.childNodes.length === 1 ? element.firstChild : null;
    if (only && only.nodeType === 3) (only as Text).data = words;
    else element.textContent = words;
    element.style.setProperty("--k2-digits", String(words.length));
  };
  const showTabs = (row: HTMLElement) => {
    const nav = row.parentElement;
    const more = nav?.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]");
    // the views' own menu tab, which holds the hidden tabs where there is one: its count grows by them (`countWith`)
    const own = [
      ...(nav?.querySelectorAll<HTMLElement>(":scope > .k2-tab[data-menu]:not([data-k2-more]) .k2-tab-count[data-k2-base]") ?? []),
    ].at(-1);
    // the count as `countWith` and `countIn` make it: a number grows and is written in the locale, "+n" grows, other
    // words stay (the base comes as JSON, so a number and words of digits stay apart)
    const grown = (base: string, hidden: number, locale: string) => {
      const count: unknown = JSON.parse(base || '""');
      if (typeof count === "number") return (count + hidden).toLocaleString(locale);
      const plus = typeof count === "string" && hidden > 0 ? /^\+(\d+)$/.exec(count) : null;
      return plus ? `+${Number(plus[1]) + hidden}` : String(count);
    };
    // measured from every tab in sight and the counts as they start, as the live `Tabs` starts: marks and counts of an
    // earlier measuring shrink the start to what they leave ("+10" is a figure wider than "+8"), and the measuring
    // would only confirm them
    for (const tab of row.children) {
      tab.removeAttribute("data-overflow");
      tab.removeAttribute("data-kept");
    }
    if (more) {
      more.hidden = true;
      const count = more.querySelector<HTMLElement>(".k2-tab-count");
      if (count) write(count, "+0");
    }
    if (own) write(own, grown(own.dataset.k2Base ?? "", 0, own.dataset.k2Locale ?? ""));
    settle(row, tabs, ({ fit, kept }) => {
      let hidden = 0;
      let open = false;
      [...row.children].forEach((tab, index) => {
        const away = index >= fit && index !== kept;
        tab.toggleAttribute("data-overflow", away);
        tab.toggleAttribute("data-kept", index === kept);
        if (away) hidden += 1;
        if (away && tab.getAttribute("aria-current") === "page") open = true;
      });
      if (own) write(own, grown(own.dataset.k2Base ?? "", hidden, own.dataset.k2Locale ?? ""));
      else if (more) {
        more.hidden = hidden === 0;
        // "Mehr" stands for the open tab where even it has no room
        if (open) more.setAttribute("aria-current", "page");
        else more.removeAttribute("aria-current");
        const count = more.querySelector<HTMLElement>(".k2-tab-count");
        if (count) write(count, `+${hidden}`);
      }
    });
  };
  // the width of a start's "Mehr" where it stands, else 0
  const moreOf = (bar: HTMLElement) =>
    bar.querySelector<HTMLElement>(":scope > .k2-bar-start .k2-tab[data-k2-more]:not([hidden])")?.getBoundingClientRect().width ?? 0;
  const fold = (bar: HTMLElement, more: number) => {
    // its own marks only: a bar inside it may have come alive and folded itself
    for (const part of bar.querySelectorAll('[data-k2-folded="pre"]')) part.removeAttribute("data-k2-folded");
    bar.setAttribute("data-k2-measuring", "");
    const found = bars(bar, { start: ":scope > .k2-bar-start", end: ":scope > .k2-bar-end" }, true, more);
    bar.removeAttribute("data-k2-measuring");
    if (found.least === undefined) bar.style.removeProperty("--k2-quiet-least");
    else bar.style.setProperty("--k2-quiet-least", `${Math.ceil(found.least)}px`);
    if (bar.matches('.k2-pane > [data-slot="head"] > .k2-bar'))
      bar.parentElement?.parentElement?.toggleAttribute("data-k2-tabs-below", found.below === true);
    // marked `pre`: as the page comes alive, `Bar` takes back the script's marks only, never a live fold's
    for (const part of found.folded) part.setAttribute("data-k2-folded", "pre");
    // the bar's own "…" shows where it lists a part and no menu of the end takes them; an end the server sent hidden (a
    // head without one) shows with it
    const own = bar.querySelector<HTMLElement>(":scope > .k2-bar-end > .k2-bar-fold");
    if (own) own.hidden = !found.listed || found.host !== undefined;
    const end = bar.querySelector<HTMLElement>(":scope > .k2-bar-end");
    if (end && own && !end.querySelector(":scope > :not(.k2-bar-fold)")) end.hidden = own.hidden;
    bar.toggleAttribute("data-k2-fitted", found.fitted !== false);
  };
  // A record's own head (`RecordHead` as a pane's head) folds its deeds beside its name as the live head does
  // (components.tsx, `useHeadFold`).
  const recordParts = {
    start: ":scope > :is(.k2-av, .k2-mk, .k2-ohead-name, .k2-chip)",
    end: ":scope > .k2-ohead-end",
  };
  const records = (root: Element) =>
    [...root.querySelectorAll<HTMLElement>(".k2-ohead-top")].filter((row) => row.querySelector(":scope > .k2-ohead-end"));
  const foldRecord = (row: HTMLElement) => {
    for (const part of row.querySelectorAll('[data-k2-folded="pre"]')) part.removeAttribute("data-k2-folded");
    row.setAttribute("data-k2-measuring", "");
    const found = bars(row, recordParts, false, 0);
    row.removeAttribute("data-k2-measuring");
    for (const part of found.folded) part.setAttribute("data-k2-folded", "pre");
    const own = row.querySelector<HTMLElement>(":scope > .k2-ohead-end > .k2-bar-fold");
    if (own) own.hidden = !found.listed || found.host !== undefined;
    row.toggleAttribute("data-k2-fitted", found.fitted !== false);
  };
  const rows = (root: Element) => root.querySelectorAll<HTMLElement>(".k2-tabs-nav > .k2-tabs");
  // a bar the live page measures: one with an end, or with tabs in its start (`Bar`, layout.tsx)
  const folds = (bar: Element) => bar.querySelector(":scope > .k2-bar-end, :scope > .k2-bar-start .k2-tabs-nav") !== null;
  // `again`: a bar this script measured before folds anew (a late font, a new width)
  const run = (again: boolean) => {
    // A wide split already draws table rows before its resize observer takes over.
    for (const pane of scope.querySelectorAll<HTMLElement>(".k2-pane[data-tabular-first]")) {
      pane.toggleAttribute("data-tabular", window.matchMedia("(min-width: 64rem)").matches && pane.clientWidth >= 768);
    }
    // the tabs first: a row that already hides what has no room gives the bar the width it will have
    for (const row of rows(scope)) if (asleep(row.parentElement ?? row)) showTabs(row);
    for (const bar of scope.querySelectorAll<HTMLElement>(`.k2-bar[data-k2-part="Bar"]${again ? "" : ":not([data-k2-fitted])"}`)) {
      if (!asleep(bar) || !folds(bar)) continue;
      // as the live page settles: the bar folds with its "Mehr" as wide as it stands, its tabs then take the room it
      // leaves, and where that changes "Mehr" the bar folds once more
      let more = moreOf(bar);
      for (let round = 0; round < 3; round++) {
        fold(bar, more);
        for (const row of rows(bar)) if (asleep(row.parentElement ?? row)) showTabs(row);
        const now = moreOf(bar);
        if (now === more) break;
        more = now;
      }
    }
    for (const row of records(scope)) if (asleep(row) && (again || !row.hasAttribute("data-k2-fitted"))) foldRecord(row);
    placeHeads();
  };
  // Then where a record's facts stand, and whether its name stands whole: also in a head of a page without scripts of
  // its own, which nothing else would place, and until a head comes alive at every new width and late font.
  const places = [...scope.querySelectorAll<HTMLElement>(".k2-ohead")];
  const sleeps = (head: HTMLElement) => head.isConnected && !("k2Alive" in (head.firstElementChild ?? head));
  const placeHeads = () => {
    for (const head of places) if (sleeps(head)) place(head);
  };
  run(false);
  if (places.length > 0 && typeof ResizeObserver === "function") {
    const watch = new ResizeObserver((changes) => {
      for (const { target } of changes) if (!target.parentElement || !sleeps(target.parentElement)) watch.unobserve(target);
      // in the next frame, after the fold of the deeds, as above
      requestAnimationFrame(placeHeads);
    });
    for (const head of places) if (head.firstElementChild) watch.observe(head.firstElementChild);
    document.fonts?.ready.then(() => requestAnimationFrame(placeHeads));
  }
  // Until a head comes alive (before it measures), a font that arrives late or a new width folds it again, so the page
  // that hydrates finds it as it will keep it. Each head on its own: a head in an island of its own may come alive long
  // after another. The script lets go of the window's fonts and the workspace's size once every head is alive, or once
  // the workspace has left the page (an island's error fallback took its place).
  // the heads this script folds: bars with an end or tabs, tabs and records' own heads (the end of a pane's foot or a status row
  // is no head)
  const heads = () =>
    [
      ...[...scope.querySelectorAll('.k2-bar[data-k2-part="Bar"]')].filter(folds),
      ...[...rows(scope)].map((row) => row.parentElement ?? row),
      ...records(scope),
    ]
      .map(headOf)
      .filter(live);
  if (heads().every(awake)) return;
  let done = false;
  const again = () => {
    if (done) return;
    if (scope.isConnected) run(true);
    else stop();
  };
  // a hidden workspace (no size) tells its size nothing more as it leaves the page: while it is hidden, the page's
  // changes tell whether it is still there
  let gone: MutationObserver | undefined;
  const hidden = (now: boolean) => {
    if (!now || typeof MutationObserver !== "function") {
      gone?.disconnect();
      gone = undefined;
    } else
      gone ??= new MutationObserver(() => {
        if (!scope.isConnected) stop();
      });
    gone?.observe(document, { childList: true, subtree: true });
  };
  let width = scope.getBoundingClientRect().width;
  const sizes =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((changes) => {
          const now = scope.getBoundingClientRect().width;
          if (now === width && scope.isConnected && !changes.some(({ target }) => target.hasAttribute("data-tabular-first"))) return;
          width = now;
          hidden(now === 0 && scope.isConnected);
          again();
        })
      : undefined;
  sizes?.observe(scope);
  // WebKit can resolve a container's width after its workspace already has its final size.
  for (const pane of scope.querySelectorAll(".k2-pane[data-tabular-first]")) sizes?.observe(pane);
  if (width === 0) hidden(true);
  // once the fonts that started loading are ready (WebKit tells "loading" but never "loadingdone")
  const fonts = () => document.fonts.ready.then(again);
  const came = () => {
    if (heads().every(awake)) stop();
  };
  const stop = () => {
    done = true;
    sizes?.disconnect();
    gone?.disconnect();
    document.fonts?.removeEventListener("loading", fonts);
    scope.removeEventListener("k2-alive", came);
  };
  document.fonts?.addEventListener("loading", fonts);
  // a font this script's own measuring started (WebKit tells of it before the listener above stands)
  if (document.fonts?.status === "loading") fonts();
  scope.addEventListener("k2-alive", came);
}

/**
 * A script for the page's `<head>`, inline and once per document, as `popupPropertiesScript`: it defines `k2Fold`, which
 * the one-line script every `Workspace` sends after its markup calls, so each head folds before the browser first
 * paints it. Without it a page works the same: its heads fold once they are alive, and until then they stand unfolded
 * (the tabs before the open tab narrowed on a wide screen). The functions go as their own text, so they name nothing
 * of their module (fold-prepaint.test.ts).
 * @example `<head><script>${foldScript}</script>…`
 */
export const foldScript = `self.k2Fold=function(scope){(${prepaint})(scope,${measureBar},${measureTabs},${settleTabs},${measureSteps},${measureRowDeeds},${measureRecordHead})}`;
