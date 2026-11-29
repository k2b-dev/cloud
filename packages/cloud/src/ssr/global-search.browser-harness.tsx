import { registerSearchNavigation } from "../browser/search-bridge";
import { createGlobalSearchHost } from "./global-search-host";

/**
 * Opens the real v2 global search for a browser test that answers `/api/search` and `/api/search/preview` with
 * invented rows. `?q=` fills the input, `?app=&label=&icon=` opens it in a scope, `?list=` is the width the server read
 * from `k2b-search-layout`. Opened hits and new tabs land in `window.searchOpened` instead of leaving the page.
 */
const params = new URLSearchParams(location.search);
const opened: string[] = [];
Reflect.set(window, "searchOpened", opened);
registerSearchNavigation((target) => {
  opened.push(target.href);
  return true;
});
window.open = (url?: string | URL) => {
  opened.push(`tab:${String(url)}`);
  return null;
};
const appId = params.get("app");
const list = params.get("list");
const host = createGlobalSearchHost(() => [], true, list ? Number(list) : undefined);
const open = () =>
  host.open({
    query: params.get("q") ?? "",
    ...(appId ? { scope: { appId, label: params.get("label") ?? appId, icon: params.get("icon") ?? undefined } } : {}),
  });
Reflect.set(window, "reopen", open);
open();
