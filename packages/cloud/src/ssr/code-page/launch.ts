import { type CodePageLinks, codeRouteHref } from "../../contracts/code-routes";
import type { CodePageAutomation, CodePageReady } from "./data";
import type { PageText } from "./page-kit";
import { describeCodeTiming } from "./schedule";

/** Eligibility and titles come from Core's version projection. */
export const opensPage = (automation: CodePageAutomation): boolean => !automation.isNew && !!automation.pageLink;
export const launchPages = (state: CodePageReady) => state.pages?.pages ?? [];

/**
 * The route URLs the server may hand this viewer: one per route of the running version. Pages open through Core's own
 * page links. The caller checks `canDescribeCodePages` first; the browser never builds a route URL itself. A download
 * with a named segment (`/rechnung/:id`) gets no URL, as Core's page links (page-links.ts): its literal path would
 * hand the handler ":id" and save the error as a file.
 */
export const linkedRoutes = (codeId: string, automations: CodePageAutomation[]) =>
  automations
    .filter((automation) => automation.kind === "route" && automation.route && !automation.isNew)
    .filter((automation) => routeKind(automation) !== "download" || !automation.route!.path.includes(":"))
    .flatMap((automation) => {
      const href = routeHref(codeId, automation);
      // A route whose URL cannot be built is listed without one; it never takes the page down.
      return href ? [{ entrypoint: automation.entrypoint, href }] : [];
    });

/** Route availability is independent of a manual automation pause. Revocation always closes pages. */
export const pagesReachable = (state: CodePageReady): boolean =>
  !!state.active &&
  state.active.status !== "revoked" &&
  (state.code.state === "active" || (state.code.state === "paused" && state.code.pauseReason === "manual"));

export const runnable = (state: CodePageReady) =>
  state.permission === "editor" && state.code.state === "active" && !!state.active
    ? (state.automations ?? []).filter((item) => !item.isNew && (item.kind === "schedule" || item.kind === "manual"))
    : [];

export const pageTitle = (page: CodePageLinks["pages"][number], text: Pick<PageText, "t">) =>
  page.title ?? (page.isRoot ? text.t().homePage : page.path);

export const routeTitle = (automation: CodePageAutomation, text: Pick<PageText, "t">) =>
  automation.pageLink ? pageTitle(automation.pageLink, text) : (automation.title ?? automation.route!.path);

/**
 * What a route is, from the checked manifest only (never from the viewer's page links, so every viewer sees the same
 * groups): the group it belongs to and its word when it has no title. A download is what the checker proved answers
 * with a file on every path, never a guess from the path's name.
 */
export type CodeRouteKind = "page" | "download" | "webhook" | "data" | "input";
export const routeKind = (automation: CodePageAutomation): CodeRouteKind => {
  const route = automation.route!;
  const reads = route.method === "GET" || route.method === "ALL";
  if (route.page === true) return "page";
  if (reads && route.download === true) return "download";
  if (route.public && route.method !== "GET") return "webhook";
  if (reads) return route.page === false ? "data" : "page";
  return "input";
};
/**
 * A route's URL under its Code. The checked path is always relative to the Code (`/code/import` is a route of that
 * name, not another address), so it is appended, never resolved. Null when the path cannot be built.
 */
export const routeHref = (codeId: string, automation: CodePageAutomation): string | null => codeRouteHref(codeId, automation.route!.path);

/** When an automation runs, in words: the read model's sentence, else the schedule, never its stable name. */
export const timing = (automation: CodePageAutomation, text: PageText): string => {
  const t = text.t();
  if (automation.timingText) return automation.timingText;
  const scheduled = describeCodeTiming(automation, text.locale());
  if (scheduled) return scheduled;
  return automation.kind === "event" ? t.triggerEvent : t.manualStart;
};
