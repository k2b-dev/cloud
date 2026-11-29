import type { Page } from "playwright";

/**
 * The head rule (maintainer, 29.11.): the admin bar is shared and its current entry names the place, so no admin
 * screen draws a head that only says where it stands. Without a workspace head the first pane starts at the top of the
 * main column at 1440 and 390 px: no row above it, also no empty one on the phone. (Between them, where the admin bar
 * becomes a drawer, the workspace keeps a row for the drawer's button; that row is the shell's, not the screen's.)
 */
export const paneStartsAtTop = (page: Page) =>
  page.evaluate(() => {
    const workspace = document.querySelector("main.k2-ui [data-k2-workspace]");
    // the first pane in sight: on the phone an open entry is the page and the list beside it is away
    const pane = [...(workspace?.querySelectorAll('[data-k2-part="Pane"]') ?? [])].find((each) => each.getClientRects().length > 0);
    if (!workspace || !pane) return "no workspace or pane";
    const gap = Math.round(pane.getBoundingClientRect().top - workspace.getBoundingClientRect().top);
    // the workspace's own frame line may stand above it (1 px); a head row is 48 px or more
    return gap <= 1 ? true : `the first pane starts ${gap} px below the top of the workspace`;
  });
