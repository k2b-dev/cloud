import { createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { RAIL_PX } from "./behavior/resize";
import { useTip } from "./behavior/tip";

// The hints of a sidebar's rail (`Workspace collapsible`). `rail-base.ts` loads this module for such a sidebar only, so
// no other page carries it; without it the symbols show their names as titles.

/** Each symbol of the rail says its name beside it; the name is the symbol's own already, so the hint only shows it. */
const Hints = (props: { aside: HTMLElement }) => {
  const aside = props.aside;
  const [hint, setHint] = createSignal("");
  const [rtl, setRtl] = createSignal(false);
  const places = new Map<string, HTMLElement>();
  let made = 0;
  const say = (place: HTMLElement | undefined) => {
    const name = place?.getAttribute("aria-label") ?? place?.querySelector(".k2-ni-name")?.textContent ?? "";
    const count = place?.querySelector(".k2-ni-count")?.textContent;
    return count ? `${name} · ${count}` : name;
  };
  const tip = useTip(() => ({ onPayloadChange: (payload) => setHint(say(places.get(String(payload)))) }), "visual");
  // The browser's own titles rest while the hints are there: an entry's everywhere, since the open sidebar shows its words,
  // a button's while it is a symbol of the rail. A title that comes meanwhile (a new name) is the latest one.
  const titles = new Map<HTMLElement, string>();
  const rest = (quiet: ReadonlySet<HTMLElement>) => {
    for (const place of quiet) {
      const title = place.getAttribute("title");
      if (title === null) continue;
      titles.set(place, title);
      place.removeAttribute("title");
    }
    for (const [place, title] of titles) {
      if (quiet.has(place)) continue;
      titles.delete(place);
      if (!place.hasAttribute("title")) place.setAttribute("title", title);
    }
  };
  const hinted = new Map<HTMLElement, () => void>();
  const hintAll = () => {
    const narrow = aside.clientWidth > 0 && aside.clientWidth <= RAIL_PX;
    const entries = aside.querySelectorAll<HTMLElement>(".k2-ni");
    const buttons = narrow ? aside.querySelectorAll<HTMLElement>(":is(.k2-nav-primary, .k2-nav-rail) > .k2-btn") : [];
    rest(new Set([...entries, ...buttons]));
    const symbols = new Set(narrow ? [...entries, ...buttons].filter((place) => place.dataset.fold === undefined) : []);
    for (const [place, letGo] of hinted) {
      if (symbols.has(place)) continue;
      letGo();
      hinted.delete(place);
    }
    for (const place of symbols) {
      if (hinted.has(place)) continue;
      made += 1;
      const key = String(made);
      places.set(key, place);
      const unbind = tip.bindTrigger(place, key);
      hinted.set(place, () => {
        unbind();
        places.delete(key);
      });
    }
    setRtl(getComputedStyle(aside).direction === "rtl");
  };
  const narrowed = new ResizeObserver(hintAll);
  narrowed.observe(aside);
  const changed = new MutationObserver(hintAll);
  changed.observe(aside, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });
  onCleanup(() => {
    narrowed.disconnect();
    changed.disconnect();
    for (const letGo of hinted.values()) letGo();
    rest(new Set());
  });
  return (
    <tip.Popup class="k2-tip" data-k2-part="Popover" side={rtl() ? "left" : "right"} sideOffset={8} collisionPadding={8} aria-hidden="true">
      {hint()}
    </tip.Popup>
  );
};

/** Brings the hints alive; returns their end. */
export const mountHints = (aside: HTMLElement, host: HTMLElement): (() => void) => {
  const box = document.createElement("div");
  box.style.display = "contents";
  host.append(box);
  const unmount = render(() => <Hints aside={aside} />, box);
  return () => {
    unmount();
    box.remove();
  };
};
