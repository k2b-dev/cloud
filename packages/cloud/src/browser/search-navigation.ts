import type { CloudResourceRef } from "../contracts";

// How a search result opens, beside the search itself: a map in the chat asks for it without the search (#7431).

export type SearchNavigationTarget = { href: string; ref?: CloudResourceRef };
type NavigationRequest = { target: SearchNavigationTarget; handled?: Promise<boolean> };

declare global {
  interface WindowEventMap {
    "cloud.search.navigate": CustomEvent<NavigationRequest>;
  }
}

const REPLACE_NAVIGATION = "cloud.search.replace-navigation";

export const registerSearchNavigation = (handler: (target: SearchNavigationTarget) => boolean | Promise<boolean>): (() => void) => {
  window.dispatchEvent(new Event(REPLACE_NAVIGATION));
  let active = true;
  const listener = (event: CustomEvent<NavigationRequest>) => {
    if (event.detail.handled) return;
    event.detail.handled = Promise.resolve().then(async () => {
      if (!active) return true; // An unmounted page must not start a late navigation.
      const handled = await handler(event.detail.target);
      return !active || handled;
    });
  };
  const cleanup = () => {
    active = false;
    window.removeEventListener("cloud.search.navigate", listener);
    window.removeEventListener(REPLACE_NAVIGATION, cleanup);
  };
  window.addEventListener("cloud.search.navigate", listener);
  window.addEventListener(REPLACE_NAVIGATION, cleanup);
  return cleanup;
};

export const requestSearchNavigation = async (target: SearchNavigationTarget): Promise<boolean> => {
  const detail: NavigationRequest = { target };
  window.dispatchEvent(new CustomEvent("cloud.search.navigate", { detail }));
  return (await detail.handled) ?? false;
};
