import { registerSearchNavigation } from "../browser/search-bridge";
import { fixtureApps, mailboxFilters } from "./global-search.mockup-fixture";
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
// The shell data the layout renders: the apps in the person's navigation, whose Commands the search may offer.
const shell = document.createElement("script");
shell.id = "cloud-shell-data";
shell.type = "application/json";
shell.textContent = JSON.stringify({
  apps: fixtureApps.map((app) => ({
    id: app.id,
    label: app.name,
    iconClass: app.icon,
    href: `/app/${app.id}`,
    match: `/app/${app.id}`,
    defaultVisible: true,
  })),
  searchLinks: {},
  legalLinks: [],
  theme: "light",
});
document.body.append(shell);
const appId = params.get("app");
const list = params.get("list");
const host = createGlobalSearchHost(() => [], true, list ? Number(list) : undefined);
const open = () =>
  host.open({
    query: params.get("q") ?? "",
    ...(params.has("mailbox")
      ? // Mail's scope: the open mailbox, with the others as chips
        {
          scope: {
            ref: mailboxFilters[0]!.ref,
            label: mailboxFilters[0]!.label,
            icon: "ti ti-inbox",
            filters: mailboxFilters,
            filtersLabel: "Postfach",
          },
        }
      : appId
        ? { scope: { appId, label: params.get("label") ?? appId, icon: params.get("icon") ?? undefined } }
        : {}),
  });
Reflect.set(window, "reopen", open);
open();
