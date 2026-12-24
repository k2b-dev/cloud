import type { CloudResourceRef, CodeOwnerPages } from "@k2b/cloud/contracts";
import { getLocale } from "@k2b/cloud/server";
import { type CodeAttention, loadCodeAttention, loadCodeOwnerPages } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import type { BaseCode } from "../model";
import { codeMessages } from "./messages";

/** Only the optional attention dot may miss the first paint. Owner pages use Core’s bounded request. */
const ATTENTION_GRACE_MS = 50;

/** A base as the owner of its Code, in Core's terms. */
export const baseCodeRef = (baseId: string): CloudResourceRef => ({ type: "grids.base", id: baseId });

/**
 * The sidebar's Code of a base from Core's two answers. Who manages the base always sees "Automationen" (an empty
 * page offers to create Code); anyone else once Core says they may see the Code, or once Core lists them pages of it:
 * Core gives every member of the base the titles and paths of the pages they may open, and "Automationen" then shows
 * them those pages without the Code. A page without a title reads "Startseite" at the root, else its path.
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
 * Start both authorized Core reads alongside the page. A quick table must not lose destinations that a slower
 * page shows. loadCodeOwnerPages already cancels on disconnect and enforces the platform timeout.
 */
export const startBaseCode = (c: Context, baseId: string) => {
  const ref = baseCodeRef(baseId);
  const attention = loadCodeAttention(c, ref);
  const pages = loadCodeOwnerPages(c, ref).catch(() => null);
  return {
    /** Core's page links of this request, also for the Code page's view of Code the person may not see. */
    pages,
    settle: async (manages: boolean): Promise<BaseCode | undefined> => {
      const late = Bun.sleep(ATTENTION_GRACE_MS).then(() => null);
      const [answer, listed] = await Promise.all([Promise.race([attention, late]), pages]);
      return baseCodeOf(manages, answer, listed, getLocale(c));
    },
  };
};

/** A started read of the base's Code (`startBaseCode`), settled once the page's own reads are done. */
export type BaseCodeRead = ReturnType<typeof startBaseCode>;
