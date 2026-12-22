import { bottomSheetOptions, type DialogRender, dialogCore } from "@k2b/ui";

let running: Promise<void> | undefined;

/** Let the dialog settle history before a selection opens a page or another dialog. */
export function openMobileMenu(view: (beforeSelect: () => Promise<boolean>) => DialogRender<void>) {
  if (running) return running;
  const abort = new AbortController();
  const mobile = window.matchMedia("not all and (min-width: 64rem)");
  const resize = () => {
    if (!mobile.matches) abort.abort();
  };
  let leaving = false;
  const leave = () => {
    leaving = true;
    abort.abort();
  };
  mobile.addEventListener("change", resize);
  window.addEventListener("pagehide", leave);
  const menu: Promise<void> = dialogCore
    .open<void>(
      (close, context) =>
        view(async () => {
          close();
          await menu;
          return !abort.signal.aborted;
        })(close, context),
      {
        ...bottomSheetOptions,
        history: true,
        primary: "blue",
        panelClassName: `${bottomSheetOptions.panelClassName} cloud-mobile-menu`,
        signal: abort.signal,
      },
    )
    .finally(() => {
      window.removeEventListener("pagehide", leave);
      mobile.removeEventListener("change", resize);
      if (!mobile.matches && !leaving) {
        document.querySelector<HTMLButtonElement>(".layout-rail [data-cloud-launchpad]")?.focus({ preventScroll: true });
      }
      running = undefined;
    });
  running = menu;
  return menu;
}
