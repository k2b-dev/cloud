import { createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { RAIL_PX } from "./behavior/resize";
import { useTip } from "./behavior/tip";

// The hints of a sidebar's rail (`Workspace collapsible`). `attachWorkspace` loads this module for such a sidebar only, so
// no other page carries it; without it the symbols show their names as titles.

/** Each symbol of the rail says its name beside it; the name is the symbol's own already, so the hint only shows it. */
const Hints = (props: { aside: HTMLElement }) => {
  const aside = props.aside;
  const [hint, setHint] = createSignal("");
  const [rtl, setRtl] = createSignal(false);
  const hinted = new Map<HTMLElement, { title: string | null; letGo: () => void }>();
  const places = new Map<string, HTMLElement>();
  let made = 0;
  const say = (place: HTMLElement | undefined) => {
    const name = place?.getAttribute("aria-label") ?? place?.querySelector(".k2-ni-name")?.textContent ?? "";
    const count = place?.querySelector(".k2-ni-count")?.textContent;
    return count ? `${name} · ${count}` : name;
  };
  const tip = useTip(() => ({ onPayloadChange: (payload) => setHint(say(places.get(String(payload)))) }), "visual");
  const hintAll = () => {
    const symbols = new Set(
      aside.clientWidth > 0 && aside.clientWidth <= RAIL_PX
        ? aside.querySelectorAll<HTMLElement>(".k2-ni:not([data-fold]), :is(.k2-nav-primary, .k2-nav-rail) > .k2-btn")
        : [],
    );
    for (const [place, hint] of hinted) {
      // a name that changes meanwhile comes with a title of its own: the latest one is what the open sidebar shows
      if (symbols.has(place) && place.hasAttribute("title")) {
        hint.title = place.getAttribute("title");
        place.removeAttribute("title");
      }
      if (symbols.has(place)) continue;
      hint.letGo();
      hinted.delete(place);
    }
    for (const place of symbols) {
      if (hinted.has(place)) continue;
      made += 1;
      const key = String(made);
      places.set(key, place);
      // the browser's own hint would show beside it; it comes back with the open sidebar
      const title = place.getAttribute("title");
      place.removeAttribute("title");
      const unbind = tip.bindTrigger(place, key);
      hinted.set(place, {
        title,
        letGo: () => {
          unbind();
          places.delete(key);
          // a title that came in this very task is the latest one
          const last = hinted.get(place)?.title ?? null;
          if (last !== null && !place.hasAttribute("title")) place.setAttribute("title", last);
        },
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
    for (const hint of hinted.values()) hint.letGo();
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
