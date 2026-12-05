import { type CodePageLinks, CodeRouteSchema } from "../../contracts/code-routes";
import type { CodePageAutomation, CodePageReady } from "./data";
import type { PageText } from "./page-kit";
import { describeCodeTiming } from "./schedule";

/** Eligibility and titles come from Core's version projection. */
export const opensPage = (automation: CodePageAutomation): boolean => !automation.isNew && !!automation.pageLink;
export const launchPages = (state: CodePageReady) => state.pages?.pages ?? [];

/**
 * The route URLs the server may hand this viewer on the routes tab: downloads and public routes of the running version.
 * Pages open through Core's own page links. The caller checks `canDescribeCodePages` first.
 */
export const linkedRoutes = (codeId: string, automations: CodePageAutomation[]) =>
  automations
    .filter((automation) => automation.kind === "route" && automation.route && !automation.isNew)
    .filter((automation) => routeKind(automation) === "download" || automation.route!.public)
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
 * groups): the group it belongs to and its word when it has no title.
 */
export type CodeRouteKind = "page" | "download" | "webhook" | "data" | "input";
const fileName = /\.[A-Za-z0-9]+$/;
export const routeKind = (automation: CodePageAutomation): CodeRouteKind => {
  const route = automation.route!;
  const reads = route.method === "GET" || route.method === "ALL";
  if (route.page === true) return "page";
  if (reads && fileName.test(route.path)) return "download";
  if (route.public && route.method !== "GET") return "webhook";
  if (reads) return route.page === false ? "data" : "page";
  return "input";
};
/**
 * A route's URL under its Code. The checked path is always relative to the Code (`/code/import` is a route of that
 * name, not another address), so it is appended, never resolved. Null when the path is not a checked route path.
 */
export const routeHref = (codeId: string, automation: CodePageAutomation): string | null => {
  const path = automation.route!.path;
  return CodeRouteSchema.shape.path.safeParse(path).success ? `/code/${encodeURIComponent(codeId)}${path}` : null;
};

/** When an automation runs, in words: the read model's sentence, else the schedule, never its stable name. */
export const timing = (automation: CodePageAutomation, text: PageText): string => {
  const t = text.t();
  if (automation.timingText) return automation.timingText;
  const scheduled = describeCodeTiming(automation, text.locale());
  if (scheduled) return scheduled;
  return automation.kind === "event" ? t.triggerEvent : t.manualStart;
};
