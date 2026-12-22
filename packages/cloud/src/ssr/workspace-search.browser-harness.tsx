import { LocaleProvider } from "@k2b/ui";
import { phoneQuery } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { registerGlobalSearchHost } from "../browser/search-bridge";
import GlobalSearchTrigger from "./GlobalSearchTrigger";
import { createGlobalSearchHost } from "./global-search-host";
import { openCloudMobileMenu } from "./MobileNavigation";

// Separate bundle, as in the shell. The page supplies its own navigation and handles the chosen result.
const host = createGlobalSearchHost(() => []);
registerGlobalSearchHost(host.open, host.dispose);
if (matchMedia(phoneQuery).matches) {
  const bar = document.body.appendChild(document.createElement("header"));
  bar.style.cssText = "position:fixed;top:0;right:0";
  render(
    () => (
      <LocaleProvider locale="de">
        <button type="button" onClick={() => void openCloudMobileMenu({ apps: [], legalLinks: [] })}>
          App-Menü
        </button>
        <GlobalSearchTrigger variant="header" page />
      </LocaleProvider>
    ),
    bar,
  );
}
