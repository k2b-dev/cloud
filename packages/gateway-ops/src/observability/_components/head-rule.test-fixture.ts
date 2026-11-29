import type { Page } from "playwright";

/**
 * The head rule (maintainer, 29.11.): the admin bar is shared and its current entry names the place, so a screen of
 * Observability draws no head that only says where it stands. Without a workspace head the first pane starts at the
 * top of the main column at 1440 and 390 px: no row above it, also no empty one on the phone. (Between them, where
 * the admin bar becomes a drawer, the workspace keeps a row for the drawer's button; that row is the shell's.)
 */
export const paneStartsAtTop = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("[data-k2-workspace] .k2-ws-main");
    // the first pane in sight: on the phone an open entry is the page and the list beside it is away
    const pane = [...(main?.querySelectorAll(".k2-pane") ?? [])].find((each) => each.getClientRects().length > 0);
    if (!main || !pane) return "no workspace or pane";
    const gap = Math.round(pane.getBoundingClientRect().top - main.getBoundingClientRect().top);
    return gap === 0 ? true : `the first pane starts ${gap} px below the main column`;
  });
