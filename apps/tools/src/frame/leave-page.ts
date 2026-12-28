import { onCleanup, onMount } from "solid-js";
import { whileAsking } from "./page-keys";

/** What the open tool asks before its page is left. It resolves to false when the person stays. */
type Ask = () => Promise<boolean>;
let open: { holds: () => boolean; ask: Ask } | undefined;

/**
 * The one way to another page of the site. The open tool is asked first, so every way out goes through here: the browser
 * asks by itself only where it asks at all, and Safari on the phone does not.
 */
export const leavePage = async (href: string) => {
  if (open?.holds()) {
    const { ask } = open;
    const leaves = await whileAsking(async () => {
      // A moment later: a question that opens while Enter is still being pressed would take that press as its answer.
      await new Promise((resolve) => setTimeout(resolve));
      return ask();
    });
    if (!leaves) return;
  }
  location.assign(href);
};

/**
 * For a tool that holds what a person can lose. While `holds` says so, `leavePage` and every link of the page ask first.
 * `ask` also lets go of what it asked about, so that the browser does not ask a second time.
 */
export const askBeforeLeaving = (holds: () => boolean, ask: Ask) =>
  onMount(() => {
    const own = { holds, ask };
    open = own;
    const clicked = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      if (!holds()) return;
      event.preventDefault();
      void leavePage(link.href);
    };
    document.addEventListener("click", clicked, true);
    onCleanup(() => {
      document.removeEventListener("click", clicked, true);
      if (open === own) open = undefined;
    });
  });
