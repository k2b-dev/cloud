import type { CloudResourceRef, CodeOwnerPages } from "@k2b/cloud/contracts";
import { getLocale } from "@k2b/cloud/server";
import { type CodeAttention, loadCodeAttention, loadCodeOwnerPages } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import type { BaseCode } from "../model";
import { codeMessages } from "./messages";

/** How long a page waits for Core's answers about the base's Code after its own data is ready (as Mail's mailbox). */
export const BASE_CODE_GRACE_MS = 50;

/** A base as the owner of its Code, in Core's terms. */
export const baseCodeRef = (baseId: string): CloudResourceRef => ({ type: "grids.v2_base", id: baseId });

/**
 * The sidebar's Code of a base from Core's two answers. Who manages the base always sees "Automationen" (an empty
 * page offers to create Code); anyone else once Core says they may see the Code, or once Core lists them pages of it:
 * Core gives every member of the base the titles and paths of the pages they may open, and "Automationen" then shows
 * them those pages without the Code. Pages that did not answer in time leave only "Automationen", which lists every
 * route of the Code; a page without a title reads "Startseite" at the root, else its path.
 */
export const baseCodeOf = (
  manages: boolean,
  attention: CodeAttention | null,
  pages: CodeOwnerPages | null,
  locale: string,
): BaseCode | undefined => {
  if (!manages && !attention?.visible && !pages?.pages.length) return undefined;
  const t = codeMessages.resolve([locale]).t;
  return {
    attention: attention?.attention ?? false,
    pages: (pages?.pages ?? []).map((page) => ({ title: page.title ?? (page.isRoot ? t.homePage : page.path), href: page.href })),
  };
};

/**
 * Starts asking Core about the base's Code before the page's own reads: whether it needs someone
 * (`core.code.attention`) and its pages (`core.code.owner.pages`), one read each per request. `settle` waits at most
 * `BASE_CODE_GRACE_MS` after that, so a slow or unavailable Core only leaves the dot and the pages out. The address's
 * base ID is enough to ask: Core checks the person's rights with their own credentials.
 */
export const startBaseCode = (c: Context, baseId: string) => {
  const ref = baseCodeRef(baseId);
  const attention = loadCodeAttention(c, ref);
  const pages = loadCodeOwnerPages(c, ref).catch(() => null);
  return {
    /** Core's page links of this request, also for the Code page's view of Code the person may not see. */
    pages,
    settle: async (manages: boolean): Promise<BaseCode | undefined> => {
      const late = Bun.sleep(BASE_CODE_GRACE_MS).then(() => null);
      const [answer, listed] = await Promise.all([Promise.race([attention, late]), Promise.race([pages, late])]);
      return baseCodeOf(manages, answer, listed, getLocale(c));
    },
  };
};

/** A started read of the base's Code (`startBaseCode`), settled once the page's own reads are done. */
export type BaseCodeRead = ReturnType<typeof startBaseCode>;
