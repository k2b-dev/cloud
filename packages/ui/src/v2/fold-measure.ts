/**
 * The one measurement of a head's fold: what a bar's end folds into "…" (`measureBar`) and how many tabs of a row have
 * room (`measureTabs`). `bar-fold.ts` and `Tabs` call it once the page is alive, and the page's own script calls it
 * before the browser first paints (`prepaint`, sent by `Workspace`), so the server's page shows what the live page
 * keeps: no head jumps when the page comes alive.
 *
 * Each function reads only the elements it is given and the attributes the server writes (`data-k2-submenu` on a menu
 * that folds as a submenu, `data-k2-offers` on a "…" that takes the folded buttons). Nothing in them names anything
 * outside their own body, so the server can send them as their own text.
 */

/** What a bar folds: the parts of its end that go, and the "…" of the end that takes them (else the bar's own). */
export type BarFound = { folded: HTMLElement[]; host: HTMLElement | undefined };

/** The buttons a bar may fold into "…"; the one list for the fold and for `measureV2Layout`. */
export const foldable =
  '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup], [popover]), :is(button, a).k2-chip:not([popover])';

/**
 * What one bar folds, read while it is measured (`data-k2-measuring`: every part at its whole width): the parts of the
 * end from its last one on, until the end fits beside the whole start. The primary, the head's twin of the floating
 * button, a closing ×, a menu, a search and anything that is no button never fold; the people a head shows give way
 * with the buttons, and the "…" lists nothing for them.
 */
export function measureBar(bar: HTMLElement): BarFound {
  // the buttons that fold (`foldable` above, kept in one text so this body stays its own)
  const plain =
    '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup], [popover]), :is(button, a).k2-chip:not([popover])';
  const givesWay = ":is(.k2-av, .k2-avs):not(button, a)";
  // what stands after the "…" that takes the folded buttons without folding itself
  const neverFolds = '[data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]';
  const folds = (part: Element) => part.matches(plain) || part.hasAttribute("data-k2-submenu");
  const offers = (part: Element) => part.hasAttribute("data-k2-offers");
  // the parts of an element as laid out in its row: an island (`display: contents`) and a line of things (`Inline`)
  // are looked through; the bar's own "…", a popup and whatever stands out of the flow are left out
  const laidOut = (element: Element): HTMLElement[] =>
    [...element.children].flatMap((child) => {
      if (!(child instanceof HTMLElement) || child.classList.contains("k2-bar-fold") || child.hasAttribute("popover")) return [];
      const style = getComputedStyle(child);
      if (style.display === "contents" || child.classList.contains("k2-inline")) return laidOut(child);
      return style.position === "absolute" || style.position === "fixed" ? [] : [child];
    });
  const none: BarFound = { folded: [], host: undefined };
  const start = bar.querySelector<HTMLElement>(":scope > .k2-bar-start");
  const end = bar.querySelector<HTMLElement>(":scope > .k2-bar-end");
  if (!end) return none;
  const style = getComputedStyle(bar);
  // A bar that wraps (a line of things in a narrow column) has the room of its lines; a record's head (`RecordHead`)
  // keeps its own way: its name gives way beside its actions, and on the phone it wraps.
  if (style.flexWrap !== "nowrap" || start?.querySelector(".k2-record-name")) return none;
  const room = bar.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const endStyle = getComputedStyle(end);
  const endGap = Number.parseFloat(endStyle.columnGap) || 0;
  // the end's room for the rings of its buttons (v2.css: 4 px inside its cut, the one at the far edge outside the bar)
  const rings =
    (Number.parseFloat(endStyle.paddingLeft) || 0) +
    (Number.parseFloat(endStyle.paddingRight) || 0) +
    (Number.parseFloat(endStyle.marginRight) || 0);
  const controls = laidOut(end).filter((control) => control.getClientRects().length > 0);
  // the room a part takes in the row: a head's search open over its neighbours takes its 36 px place, not its field
  // (its negative margins). A positive margin is never counted: an `auto` one, such as the way out of a selection at
  // the bar's end, reads back as the free room itself, and counting it folds the bar, frees room and unfolds it again
  const widths = controls.map((control) => {
    const own = getComputedStyle(control);
    const pulled = Math.min(0, Number.parseFloat(own.marginLeft) || 0) + Math.min(0, Number.parseFloat(own.marginRight) || 0);
    return control.getBoundingClientRect().width + pulled;
  });
  // A pane's toolbar that the head's bar holds in its own row (`Pane`'s head block, wide or beside a head of actions
  // only) shares the room with the end: it counts whole, as the start does (v2.css measures it at its whole width), so
  // the end's buttons fold before the toolbar gives way. Below the head's row it takes none of it.
  const toolbar = bar.querySelector<HTMLElement>(':scope > [data-slot="status"] > :is(.k2-fbar, .k2-bar)');
  const toolbarBox = toolbar?.getBoundingClientRect();
  const endBox = end.getBoundingClientRect();
  const beside = toolbarBox && toolbarBox.top < endBox.bottom && toolbarBox.bottom > endBox.top ? toolbarBox.width + gap : 0;
  // the gap before each part: its own line's (the chips of an `Inline` stand at that line's gap), the end's between
  // parts of different lines
  const gaps = controls.map((control, index) => {
    if (index === 0) return 0;
    const parent = control.parentElement;
    return parent && parent === controls[index - 1]!.parentElement && parent !== end
      ? Number.parseFloat(getComputedStyle(parent).columnGap) || 0
      : endGap;
  });
  // the end's last "…" menu, after which stand only parts that never fold (a closing ×, the primary, a menu of its
  // own), takes the folded buttons: nothing new stands beside it, and nothing after the ×
  const last = [...controls].reverse().find((control) => offers(control) || folds(control) || !control.matches(neverFolds));
  const host = last && offers(last) ? last : undefined;
  // the bar's own "…" (the server sends it hidden) is as wide as it is drawn, else a button of the bar's own height
  // for controls, as square as an icon button, not as low a chip as the end may hold
  const own = bar.querySelector<HTMLElement>(":scope > .k2-bar-end > .k2-bar-fold .k2-btn");
  const control = Number.parseFloat(style.getPropertyValue("--k2-h-control")) || 0;
  const moreWidth = host
    ? 0
    : own && own.getClientRects().length > 0
      ? own.getBoundingClientRect().width
      : Math.max(control, ...controls.map((part) => part.getBoundingClientRect().height));
  let used =
    rings +
    beside +
    (start ? start.getBoundingClientRect().width + gap : 0) +
    widths.reduce((sum, width) => sum + width, 0) +
    gaps.reduce((sum, width) => sum + width, 0);
  const folded: HTMLElement[] = [];
  // not a fraction over: the start would give that fraction, and a tab of it would hide
  for (let index = controls.length - 1; index >= 0 && used > room; index--) {
    const part = controls[index]!;
    const listed = folds(part);
    if (!listed && !part.matches(givesWay)) continue;
    folded.unshift(part);
    used -= widths[index]! + gaps[index]!;
    // the "…" comes with the first part that is listed in it
    if (listed && !folded.slice(1).some(folds) && moreWidth) used += moreWidth + endGap;
  }
  // a fold that gives no room (one icon button into a "…" as wide) is none: the start gives way instead
  const saved =
    folded.reduce((sum, part) => {
      const index = controls.indexOf(part);
      return sum + widths[index]! + gaps[index]!;
    }, 0) - (moreWidth && folded.some(folds) ? moreWidth + endGap : 0);
  if (saved <= 0) return none;
  // a "…" takes only what it lists: people who gave way alone leave it as it is
  return { folded, host: folded.some(folds) ? host : undefined };
}

/** How many tabs of a row stand, from the first on (`fit`, Infinity for all), and the open tab that stays (`kept`). */
export type TabsFound = { fit: number; kept: number };

/**
 * How many tabs of a row have room, each whole (the first one too, so none is ever cut); the rest wrap below the
 * line of the tabs, where nothing shows. The open tab (`aria-current`) stays: where it would hide, it takes its place
 * right after the tabs before it that still leave it room. "Mehr", which holds the hidden tabs, takes their room
 * itself: where every tab fits in the room it and its gap take, all of them show and it goes.
 */
export function measureTabs(row: HTMLElement): TabsFound {
  const all: TabsFound = { fit: Number.POSITIVE_INFINITY, kept: -1 };
  const tabs = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
  const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
  const widths = tabs.map((tab) => tab.getBoundingClientRect().width);
  const room = row.getBoundingClientRect().width + 0.5;
  // the room of the first `count` tabs with the gaps between them
  const span = (count: number) => widths.slice(0, count).reduce((sum, width) => sum + width, 0) + gap * Math.max(0, count - 1);
  let count = 0;
  while (count < tabs.length && span(count + 1) <= room) count += 1;
  if (count === tabs.length) return all;
  const more = row.parentElement?.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]:not([hidden])");
  const navGap = Number.parseFloat(getComputedStyle(row.parentElement!).columnGap) || 0;
  if (more && span(tabs.length) <= room + navGap + more.getBoundingClientRect().width) return all;
  // the open tab that would hide stays, after as many tabs before it as leave it room
  const open = tabs.findIndex((tab) => tab.getAttribute("aria-current") === "page");
  if (open >= count && widths[open] !== undefined && widths[open] <= room) {
    let before = count;
    while (before > 0 && span(before) + gap + widths[open] > room) before -= 1;
    return { fit: before, kept: open };
  }
  return { fit: count, kept: -1 };
}

/**
 * Before the first paint: every bar of the page folds as the live page will, and every row of tabs shows as it will.
 * It sets attributes and the count of "Mehr" only, never makes or moves a node, and does nothing twice: a bar already
 * measured (`data-k2-fitted`) is left as it is. The measuring functions come as arguments, so its text can be sent.
 */
export function prepaint(bars: typeof measureBar, tabs: typeof measureTabs): void {
  const doc = document;
  // the tabs first: a row that already hides what has no room gives the bar the width it will have
  const showTabs = (row: HTMLElement) => {
    const nav = row.parentElement;
    const more = nav?.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]");
    // "Mehr" and its count change the room it stands in: measured again until nothing changes (at most four times),
    // as the live page does frame by frame
    // measured from every tab in sight, as the live `Tabs` starts: marks of an earlier measuring shrink the start to
    // what they leave, and the measuring would only confirm them
    for (const tab of row.children) {
      tab.removeAttribute("data-overflow");
      tab.removeAttribute("data-kept");
    }
    if (more) more.hidden = true;
    let last = "";
    for (let round = 0; round < 4; round++) {
      const { fit, kept } = tabs(row);
      if (`${fit} ${kept}` === last) return;
      last = `${fit} ${kept}`;
      let hidden = 0;
      [...row.children].forEach((tab, index) => {
        const away = index >= fit && index !== kept;
        tab.toggleAttribute("data-overflow", away);
        tab.toggleAttribute("data-kept", index === kept);
        if (away) hidden += 1;
      });
      if (!more) return;
      more.hidden = hidden === 0;
      const count = more.querySelector(".k2-tab-count");
      if (count) count.textContent = `+${hidden}`;
    }
  };
  for (const row of doc.querySelectorAll<HTMLElement>(".k2-tabs-nav > .k2-tabs")) showTabs(row);
  for (const bar of doc.querySelectorAll<HTMLElement>('.k2-bar[data-k2-part="Bar"]:not([data-k2-fitted])')) {
    bar.setAttribute("data-k2-measuring", "");
    const { folded, host } = bars(bar);
    bar.removeAttribute("data-k2-measuring");
    for (const part of folded) part.setAttribute("data-k2-folded", "");
    const own = bar.querySelector<HTMLElement>(":scope > .k2-bar-end > .k2-bar-fold");
    if (own) own.hidden = host !== undefined || !folded.some((part) => !part.matches(":is(.k2-av, .k2-avs):not(button, a)"));
    bar.setAttribute("data-k2-fitted", "");
    for (const row of bar.querySelectorAll<HTMLElement>(".k2-tabs-nav > .k2-tabs")) showTabs(row);
  }
}

/** The script a page runs before its first paint: `prepaint` with the measuring functions, as text. */
export const prepaintScript = () => `(${prepaint})(${measureBar},${measureTabs})`;
