import { measureBar, measureTabs, settleTabs } from "./fold-measure";

/**
 * The page's script before its first paint (sent by `Workspace` at its end): it folds every head with the measuring of
 * fold-measure.ts, so the server's page shows what the live page keeps. A module of the server alone: the browser's
 * build of @k2b/ui sends an empty script in its place (scripts/browser-stubs.ts), since a page in the browser never
 * makes this script again.
 */

/**
 * Before the first paint: every bar that comes alive folds as the live page will, and every row of tabs shows as it
 * will. A bar comes alive inside an island (`solid-island`, `solid-client`) or on a page that hydrates whole (Solid's
 * hydration script, `_$HY`); a bar of a page without scripts of its own is left as it is, since nothing would ever
 * open its "…". It sets attributes and the counts of "Mehr" only, never makes or moves a node, and does nothing twice:
 * a bar already measured (`data-k2-fitted`) is left as it is. The measuring functions come as arguments, so its text
 * can be sent.
 */
export function prepaint(bars: typeof measureBar, tabs: typeof measureTabs, settle: typeof settleTabs): void {
  const doc = document;
  const live = (element: Element) => element.closest("solid-island, solid-client") !== null || "_$HY" in globalThis;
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
    // measured from every tab in sight, as the live `Tabs` starts: marks of an earlier measuring shrink the start to
    // what they leave, and the measuring would only confirm them
    for (const tab of row.children) {
      tab.removeAttribute("data-overflow");
      tab.removeAttribute("data-kept");
    }
    if (more) more.hidden = true;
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
      if (own) own.textContent = grown(own.dataset.k2Base ?? "", hidden, own.dataset.k2Locale ?? "");
      else if (more) {
        more.hidden = hidden === 0;
        // "Mehr" stands for the open tab where even it has no room
        if (open) more.setAttribute("aria-current", "page");
        else more.removeAttribute("aria-current");
        const count = more.querySelector(".k2-tab-count");
        if (count) count.textContent = `+${hidden}`;
      }
    });
  };
  // the tabs first: a row that already hides what has no room gives the bar the width it will have
  for (const row of doc.querySelectorAll<HTMLElement>(".k2-tabs-nav > .k2-tabs")) if (live(row)) showTabs(row);
  for (const bar of doc.querySelectorAll<HTMLElement>('.k2-bar[data-k2-part="Bar"]:not([data-k2-fitted])')) {
    if (!live(bar) || !bar.querySelector(":scope > .k2-bar-end")) continue;
    bar.setAttribute("data-k2-measuring", "");
    const { folded, host, listed, least } = bars(bar);
    bar.removeAttribute("data-k2-measuring");
    // the least of a quiet toolbar in the head's row, for its column (v2.css), as the live fold writes it
    if (least !== undefined) bar.style.setProperty("--k2-quiet-least", `${Math.ceil(least)}px`);
    for (const part of folded) part.setAttribute("data-k2-folded", "");
    const fold = bar.querySelector<HTMLElement>(":scope > .k2-bar-end > .k2-bar-fold");
    if (fold) fold.hidden = host !== undefined || !listed;
    bar.setAttribute("data-k2-fitted", "");
    for (const row of bar.querySelectorAll<HTMLElement>(".k2-tabs-nav > .k2-tabs")) showTabs(row);
  }
}

/** The script a page runs before its first paint: `prepaint` with the measuring functions, as text. */
export const prepaintScript = () => `(${prepaint})(${measureBar},${measureTabs},${settleTabs})`;
