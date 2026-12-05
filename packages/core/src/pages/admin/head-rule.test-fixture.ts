import type { Page } from "playwright";

/**
 * The head rule (maintainer, 29.11.): the admin bar is shared and its current entry names the place, so no admin
 * screen draws a head that only says where it stands. Without a workspace head the first pane starts at the top of the
 * workspace on every width: no row above it, also no empty one on the phone or for the admin bar's drawer button.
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

/**
 * No echo groups (maintainer, 05.12.): a group head names what several rows share. A group whose only row is named
 * with the head's own words ("Standard" over the row "Standard") repeats it and looks cheap; that row carries its mark at
 * itself and the list stays one list. Returns each echo as "head › row". It reads the table's public row contract (a
 * group head is a `tr[data-group]`), so it measures wide screens; the phone list shows the same groups.
 */
export const echoGroups = (page: Page) =>
  page.evaluate(() => {
    const first = (node: Element) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const words = text.textContent?.replace(/\s+/g, " ").trim();
        if (words) return words;
      }
      return "";
    };
    const found: string[] = [];
    for (const head of document.querySelectorAll("main tr[data-group]")) {
      if (head.getClientRects().length === 0) continue;
      const rows: Element[] = [];
      // the rows up to the next group head; spacer rows of a virtual table hold no words
      for (let next = head.nextElementSibling; next && !next.hasAttribute("data-group"); next = next.nextElementSibling)
        if (next.getAttribute("aria-hidden") !== "true" && first(next)) rows.push(next);
      const name = first(head);
      const only = rows.length === 1 ? first(rows[0]!) : "";
      if (name && only === name) found.push(`${name} › ${only}`);
    }
    return found;
  });
