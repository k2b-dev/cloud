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
 * group head is a `tr[data-group]`, a row's name its first cell), so it measures wide screens; the phone list shows the
 * same groups. Whole names are compared: the head's words without its figures and its deed, the row's whole first cell,
 * so "Standard" over "Standard · integriert" is no echo, and "Standard 1" (a head with its count) over "Standard" is one.
 */
export const echoGroups = (page: Page) =>
  page.evaluate(() => {
    const words = (node: Node | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    // a head's name: its words without the quiet figures, the deed and a loading bar after them
    const headName = (head: Element) => {
      const cell = head.querySelector(":scope > td, :scope > th")?.cloneNode(true) as Element | undefined;
      for (const part of cell?.querySelectorAll('[class*="meta"], button, a, [aria-hidden="true"]') ?? []) part.remove();
      return words(cell);
    };
    const rowName = (row: Element) => words(row.querySelector(":scope > td, :scope > th"));
    const found: string[] = [];
    for (const head of document.querySelectorAll("main tr[data-group]")) {
      if (head.getClientRects().length === 0) continue;
      const rows: Element[] = [];
      // the rows up to the next group head; spacer rows of a virtual table hold no words
      for (let next = head.nextElementSibling; next && !next.hasAttribute("data-group"); next = next.nextElementSibling)
        if (next.getAttribute("aria-hidden") !== "true" && words(next)) rows.push(next);
      const name = headName(head);
      const only = rows.length === 1 ? rowName(rows[0]!) : "";
      if (name && only === name) found.push(`${name} › ${only}`);
    }
    return found;
  });

/**
 * Never cut (maintainer, 05.12.): a pane's status row is its list's title row, so its words are read whole. Returns the
 * words of each part in sight that ends with "…" because its words are wider than its room. Controls fold by their own
 * rule and do not count.
 */
export const cutStatusWords = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main [data-k2-part="StatusRow"] *')]
      .filter(
        (node) =>
          node instanceof HTMLElement &&
          !node.closest("button, a") &&
          node.getClientRects().length > 0 &&
          getComputedStyle(node).textOverflow === "ellipsis" &&
          node.scrollWidth > node.clientWidth + 1,
      )
      .map((node) => node.textContent?.replace(/\s+/g, " ").trim() ?? ""),
  );

/**
 * The last part draws no line (maintainer, 05.12.): a line parts one thing from the next, so the last section, row or
 * bar of a pane draws none below it. Each pane's own scroll area (its direct child that scrolls, never a table's or a
 * code block's scroller inside it) is followed down the chain of last parts in sight; a part placed out of the flow or a
 * dialog does not count. Returns each part on that chain that draws a bottom border at the end of the content, as its
 * part name and first words.
 */
export const trailingLines = (page: Page) =>
  page.evaluate(() => {
    const words = (node: Element) => node.textContent?.replace(/\s+/g, " ").trim().slice(0, 40) ?? "";
    const inSight = (node: Element) =>
      node.tagName !== "DIALOG" && node.getClientRects().length > 0 && !["absolute", "fixed"].includes(getComputedStyle(node).position);
    const found: string[] = [];
    for (const pane of document.querySelectorAll('main [data-k2-part="Pane"]')) {
      if (pane.getClientRects().length === 0) continue;
      const scroll = [...pane.children].find((node) => /auto|scroll/.test(getComputedStyle(node).overflowY));
      let node = scroll ? [...scroll.children].findLast(inSight) : undefined;
      const end = node?.getBoundingClientRect().bottom ?? 0;
      while (node) {
        const style = getComputedStyle(node);
        const drawn =
          Number.parseFloat(style.borderBottomWidth) > 0 &&
          style.borderBottomStyle !== "none" &&
          style.borderBottomColor !== "transparent" &&
          // a colour of no alpha ("rgba(…, 0)"); an opaque black "rgb(0, 0, 0)" is a drawn line
          !/^rgba\(.*,\s*0\)$/.test(style.borderBottomColor);
        if (drawn && Math.abs(node.getBoundingClientRect().bottom - end) <= 1)
          found.push(`${node.getAttribute("data-k2-part") ?? node.tagName.toLowerCase()}: ${words(node)}`);
        node = [...node.children].findLast(inSight);
      }
    }
    return found;
  });
