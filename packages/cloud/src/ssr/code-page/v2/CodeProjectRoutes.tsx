import { refreshCurrentPath } from "@k2b/ssr/nav";
import { useToast, VisuallyHidden } from "@k2b/ui/v2";
import { For, Match, Show, Switch } from "solid-js";
import type { CodePageAutomation, CodePageReady } from "../data";
import { opensPage, pagesReachable, routeKind, routeTitle } from "../launch";
import type { CodeProjectText } from "./CodeProject";
import { copyText, Empty } from "./parts";

/** The running version's routes, the root page first; a waiting version's new routes are not reachable yet. */
export const codeRoutes = (state: CodePageReady): CodePageAutomation[] =>
  [...(state.automations ?? [])]
    .filter((automation) => automation.kind === "route" && automation.route && !automation.isNew)
    .sort((a, b) => Number(b.pageLink?.isRoot ?? false) - Number(a.pageLink?.isRoot ?? false));

/** Checked hints describe conditions, not current group membership or a grant. Older versions stay cautious. */
export const routeAccessText = (automation: CodePageAutomation, text: CodeProjectText) => {
  const v = text.v();
  const route = automation.route!;
  if (route.public) return v.forPublic;
  return route.accessHint === "code-readers"
    ? v.forCodeReaders
    : route.accessHint === "code"
      ? v.forCode
      : route.accessHint === "readers"
        ? v.forReaders
        : v.forMembers;
};

/** Who a page or route is for, in the words of the v1 page. */
const forWho = (automation: CodePageAutomation, text: CodeProjectText) => {
  const v = text.v();
  const route = automation.route!;
  if (route.public || route.accessHint) return routeAccessText(automation, text);
  if (!["GET", "ALL"].includes(route.method)) return v.forInput;
  if (route.page === false) return v.forData;
  return v.forMembers;
};

/** The routes as a table: title and path, who may call it, open and copy its URL. */
export function CodeRouteTable(props: { state: CodePageReady; text: CodeProjectText; routes: CodePageAutomation[] }) {
  const v = props.text.v;
  const t = props.text.t;
  const toast = useToast();
  // Route URLs come only from the server's projection (`routeLinks`); the browser does not build them.
  const links = () => new Map((props.state.routeLinks?.items ?? []).map((item) => [item.entrypoint, item.href]));
  return (
    <table class="cp-t">
      <thead>
        <tr>
          <th scope="col">{v().pageColumn}</th>
          <th scope="col">{v().forColumn}</th>
          <th scope="col" class="cp-end">
            <VisuallyHidden>{t().more}</VisuallyHidden>
          </th>
        </tr>
      </thead>
      <tbody>
        <For each={props.routes}>
          {(automation) => (
            <tr>
              <td>
                <div class="cp-ttl">{routeTitle(automation, props.text)}</div>
                <div class="cp-mono cp-muted">{automation.route!.path}</div>
              </td>
              <td>{forWho(automation, props.text)}</td>
              <td class="cp-end">
                <span class="cp-tacts">
                  <Show when={opensPage(automation) && pagesReachable(props.state)}>
                    <a class="cp-tact" href={automation.pageLink!.href}>
                      <i class="ti ti-external-link" aria-hidden="true" />
                      {v().open}
                    </a>
                  </Show>
                  <Show when={links().get(automation.entrypoint)}>
                    {(href) => (
                      <button
                        type="button"
                        class="cp-tact"
                        onClick={() => void copyText(new URL(href(), window.location.origin).href, toast, v())}
                      >
                        <i class="ti ti-copy" aria-hidden="true" />
                        {v().copyAddress}
                      </button>
                    )}
                  </Show>
                </span>
              </td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}

/** A path in pieces that each end after a slash, so a long path may break there and nowhere else. */
const pathParts = (path: string) => path.match(/[^/]*\/|[^/]+$/g) ?? [path];
const GROUPS = [
  { id: "pages", kinds: ["page", "download"], title: "groupPages", hint: "groupPagesHint" },
  { id: "input", kinds: ["input", "data"], title: "groupInput", hint: "groupInputHint" },
  { id: "webhooks", kinds: ["webhook"], title: "groupWebhooks", hint: "groupWebhooksHint" },
] as const;

/** Who may call a route: everyone without sign-in is marked, because anyone on the internet reaches it. */
function RouteAccess(props: { automation: CodePageAutomation; text: CodeProjectText }) {
  return (
    <Show when={props.automation.route!.public} fallback={routeAccessText(props.automation, props.text)}>
      <span class="cp-pub" data-public>
        <i class="ti ti-world" aria-hidden="true" />
        {props.text.v().forPublic}
      </span>
    </Show>
  );
}

/**
 * The Routes tab (code-ueberall v4): every route of the running version under its group (pages and downloads, forms
 * and API, webhooks) with Core's calls and failures of the last seven days. Counts that Core could not read, or that
 * a truncated result left out, show no number, never zero.
 */
export function CodeProjectRoutes(props: { state: CodePageReady; text: CodeProjectText }) {
  const v = props.text.v;
  const toast = useToast();
  const routes = () => codeRoutes(props.state);
  const groups = () =>
    GROUPS.map((group) => ({
      ...group,
      routes: routes().filter((route) => (group.kinds as readonly string[]).includes(routeKind(route))),
    })).filter((group) => group.routes.length > 0);
  const counts = () => new Map((props.state.routeCounts?.items ?? []).map((item) => [item.entrypoint, item]));
  const number = (value: number) => new Intl.NumberFormat(props.text.locale()).format(value);
  // Only the URLs the server projected for this viewer (Core's page-link rule); the browser never builds one itself.
  const links = () => new Map((props.state.routeLinks?.items ?? []).map((item) => [item.entrypoint, item.href]));
  const absolute = (href: string) => new URL(href, window.location.origin).href;
  const what = (automation: CodePageAutomation) => {
    if (automation.pageLink || automation.title) return routeTitle(automation, props.text);
    const kind = routeKind(automation);
    return kind === "download"
      ? v().routeDownload
      : kind === "webhook"
        ? v().routeWebhook
        : kind === "data"
          ? v().forData
          : kind === "input"
            ? v().forInput
            : v().routePage;
  };
  return (
    <Switch>
      {/* The manifest could not be read: not loaded, never "no routes". */}
      <Match when={props.state.automations === null}>
        <Empty
          icon="alert-triangle"
          tone="bad"
          title={v().routesFailed}
          text={v().filesFailedHint}
          retry={{ label: v().tryAgain, onClick: () => void refreshCurrentPath() }}
        />
      </Match>
      <Match when={routes().length === 0}>
        <Empty icon="route" title={v().routesNone} text={null} />
      </Match>
      <Match when={true}>
        <div class="cp-main">
          <section class="cp-sec cp-routes">
            <p class="cp-routes-lead">
              {/* The base with the Code ID: editors only, as on the overview, and only when the server hands out route URLs. */}
              <Show when={props.state.permission === "editor" && props.state.routeLinks}>
                {(projected) => (
                  <>
                    {v().routesUnder} <span class="cp-mono">{projected().base}</span>.{" "}
                  </>
                )}
              </Show>
              <Show when={props.state.routeCounts} fallback={<span data-counts="failed">{v().routesCountFailed}</span>}>
                {(result) => (
                  <>
                    {v().routesCounted}
                    <Show when={result().truncated}>
                      {" "}
                      <span class="cp-routes-trunc" data-counts="truncated">
                        {v().routesTruncated({ count: result().items.length })}
                      </span>
                    </Show>
                  </>
                )}
              </Show>
            </p>
            <table class="cp-routes-t">
              <thead>
                <tr>
                  <th scope="col" class="cp-routes-w">
                    {v().routeColumn}
                  </th>
                  <th scope="col" class="cp-routes-hp">
                    {v().whatColumn}
                  </th>
                  <th scope="col" class="cp-routes-hp cp-routes-acc">
                    {v().forColumn}
                  </th>
                  <th scope="col" class="cp-routes-end cp-routes-hp">
                    {v().callsColumn}
                  </th>
                  <th scope="col" class="cp-routes-end cp-routes-hp">
                    {v().failedColumn}
                  </th>
                  <th scope="col" class="cp-routes-end">
                    <VisuallyHidden>{props.text.t().more}</VisuallyHidden>
                  </th>
                </tr>
              </thead>
              <For each={groups()}>
                {(group) => (
                  <tbody data-group={group.id}>
                    <tr class="cp-routes-grp">
                      <th scope="colgroup" colSpan={6}>
                        {v()[group.title]}
                        <span class="cp-routes-c">{number(group.routes.length)}</span>
                        <span class="cp-routes-gd">{v()[group.hint]}</span>
                      </th>
                    </tr>
                    <For each={group.routes}>
                      {(automation) => {
                        const count = () => counts().get(automation.entrypoint);
                        const kind = routeKind(automation);
                        return (
                          <tr data-entrypoint={automation.entrypoint}>
                            <td class="cp-routes-w">
                              <span class="cp-routes-meth">{automation.route!.method}</span>
                              <span class="cp-routes-path">
                                <For each={pathParts(automation.route!.path)}>
                                  {(part, index) => (
                                    <>
                                      {index() > 0 ? <wbr /> : null}
                                      {part}
                                    </>
                                  )}
                                </For>
                              </span>
                              <span class="cp-routes-pwho">
                                <RouteAccess automation={automation} text={props.text} />
                              </span>
                            </td>
                            <td class="cp-routes-hp">{what(automation)}</td>
                            <td class="cp-routes-hp cp-routes-acc">
                              <RouteAccess automation={automation} text={props.text} />
                            </td>
                            <td class="cp-routes-end cp-routes-hp cp-routes-num">{count() ? number(count()!.calls) : ""}</td>
                            <td class="cp-routes-end cp-routes-hp cp-routes-num" data-bad={count()?.failed ? "" : undefined}>
                              {count() ? (count()!.failed ? number(count()!.failed) : "–") : ""}
                            </td>
                            <td class="cp-routes-end">
                              <Switch>
                                <Match when={kind === "page" && opensPage(automation) && pagesReachable(props.state)}>
                                  <a class="cp-routes-act" href={automation.pageLink!.href} aria-label={v().open}>
                                    <i class="ti ti-arrow-up-right" aria-hidden="true" />
                                    <span class="cp-routes-hp">{v().open}</span>
                                  </a>
                                </Match>
                                <Match when={kind === "download" && pagesReachable(props.state) && links().get(automation.entrypoint)}>
                                  <a class="cp-routes-act" href={links().get(automation.entrypoint)!} download="" title={v().download}>
                                    <i class="ti ti-download" aria-hidden="true" />
                                    <VisuallyHidden>{v().download}</VisuallyHidden>
                                  </a>
                                </Match>
                                <Match when={automation.route!.public && links().get(automation.entrypoint)}>
                                  <button
                                    type="button"
                                    class="cp-routes-act"
                                    title={v().copyAddress}
                                    aria-label={v().copyAddress}
                                    onClick={() => void copyText(absolute(links().get(automation.entrypoint)!), toast, v())}
                                  >
                                    <i class="ti ti-copy" aria-hidden="true" />
                                  </button>
                                </Match>
                              </Switch>
                            </td>
                          </tr>
                        );
                      }}
                    </For>
                  </tbody>
                )}
              </For>
            </table>
          </section>
        </div>
      </Match>
    </Switch>
  );
}
