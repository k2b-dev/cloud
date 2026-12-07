import { measureBar, measureTabs, settleTabs } from "./fold-measure";

/**
 * The page's script before its first paint (`foldScript`, once in the page's head; each `Workspace` calls it after its
 * markup): it folds every head with the measuring of fold-measure.ts, so the server's page shows what the live page
 * keeps. A module of the server alone: the browser's build of @k2b/ui sends an empty text in its place
 * (scripts/build.ts), since a page in the browser never makes this script again.
 */

/**
 * Before the first paint, every head in `scope` that comes alive folds as the live page will (bar-fold.ts), and every
 * row of tabs in it shows as it will (`Tabs`). A head comes alive inside an island (`solid-island`, `solid-client`) or
 * on a page that hydrates whole (Solid's hydration script, `_$HY`); a head of a page without scripts of its own is left
 * as it is, since nothing would ever open its "…". It sets attributes, the quiet toolbar's least and the counts of
 * "Mehr" only, never makes or moves a node, and leaves a bar already measured (`data-k2-fitted`, by the script of a
 * workspace inside) as it is; until the first head comes alive, a late font or a new width folds them all again. The
 * measuring functions come as arguments, so its text can be sent.
 */
export function prepaint(scope: Element | null, bars: typeof measureBar, tabs: typeof measureTabs, settle: typeof settleTabs): void {
  if (!scope) return;
  const live = (element: Element) => element.closest("solid-island, solid-client") !== null || "_$HY" in globalThis;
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
    for (const part of bar.querySelectorAll("[data-k2-folded]")) part.removeAttribute("data-k2-folded");
    bar.setAttribute("data-k2-measuring", "");
    const found = bars(bar, { start: ":scope > .k2-bar-start", end: ":scope > .k2-bar-end" }, true, more);
    bar.removeAttribute("data-k2-measuring");
    if (found.least === undefined) bar.style.removeProperty("--k2-quiet-least");
    else bar.style.setProperty("--k2-quiet-least", `${Math.ceil(found.least)}px`);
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
  const rows = (root: Element) => root.querySelectorAll<HTMLElement>(".k2-tabs-nav > .k2-tabs");
  // `again`: a bar this script measured before folds anew (a late font, a new width)
  const run = (again: boolean) => {
    // the tabs first: a row that already hides what has no room gives the bar the width it will have
    for (const row of rows(scope)) if (live(row)) showTabs(row);
    for (const bar of scope.querySelectorAll<HTMLElement>(`.k2-bar[data-k2-part="Bar"]${again ? "" : ":not([data-k2-fitted])"}`)) {
      if (!live(bar) || !bar.querySelector(":scope > .k2-bar-end")) continue;
      // as the live page settles: the bar folds with its "Mehr" as wide as it stands, its tabs then take the room it
      // leaves, and where that changes "Mehr" the bar folds once more
      let more = moreOf(bar);
      for (let round = 0; round < 3; round++) {
        fold(bar, more);
        for (const row of rows(bar)) showTabs(row);
        const now = moreOf(bar);
        if (now === more) break;
        more = now;
      }
    }
  };
  run(false);
  // Until a head of the workspace comes alive (`Bar` and `Tabs` send "k2-alive" as they mount, before they measure), a
  // font that arrives late or a new width folds its heads again, so the page that hydrates finds them as it will keep
  // them. Then the live heads fold themselves.
  if (![...rows(scope), ...scope.querySelectorAll(".k2-bar-end")].some(live)) return;
  let width = scope.getBoundingClientRect().width;
  const sizes =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          const now = scope.getBoundingClientRect().width;
          if (now === width) return;
          width = now;
          run(true);
        })
      : undefined;
  sizes?.observe(scope);
  // once the fonts that started loading are ready (WebKit tells "loading" but never "loadingdone")
  let alive = false;
  const fonts = () => document.fonts.ready.then(() => alive || run(true));
  document.fonts?.addEventListener("loading", fonts);
  // a font this script's own measuring started (WebKit tells of it before the listener above stands)
  if (document.fonts?.status === "loading") fonts();
  scope.addEventListener(
    "k2-alive",
    () => {
      alive = true;
      sizes?.disconnect();
      document.fonts?.removeEventListener("loading", fonts);
    },
    { once: true },
  );
}

/**
 * A script for the page's `<head>`, inline and once per document, as `popupPropertiesScript`: it defines `k2Fold`, which
 * the one-line script every `Workspace` sends after its markup calls, so each head folds before the browser first
 * paints it. Without it a page works the same: its heads fold once they are alive, and until then they stand unfolded
 * (the tabs before the open tab narrowed on a wide screen). The functions go as their own text, so they name nothing
 * of their module (fold-prepaint.test.ts).
 * @example `<head><script>${foldScript}</script>…`
 */
export const foldScript = `self.k2Fold=function(scope){(${prepaint})(scope,${measureBar},${measureTabs},${settleTabs})}`;
