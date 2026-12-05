import { refreshCurrentPath } from "@k2b/ssr/nav";
import { useToast, VisuallyHidden } from "@k2b/ui/v2";
import { For, Match, Show, Switch } from "solid-js";
import type { CodePageAutomation, CodePageReady } from "../data";
import { opensPage, pagesReachable, routeTitle } from "../launch";
import type { CodeProjectText } from "./CodeProject";
import { copyText, Empty } from "./parts";

/** The running version's routes, the root page first; a waiting version's new routes are not reachable yet. */
export const codeRoutes = (state: CodePageReady): CodePageAutomation[] =>
  [...(state.automations ?? [])]
    .filter((automation) => automation.kind === "route" && automation.route && !automation.isNew)
    .sort((a, b) => Number(b.pageLink?.isRoot ?? false) - Number(a.pageLink?.isRoot ?? false));

/** Who a page or route is for, in the words of the v1 page. */
const forWho = (automation: CodePageAutomation, text: CodeProjectText) => {
  const v = text.v();
  const route = automation.route!;
  if (route.public) return v.forPublic;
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

/**
 * The Routes tab: every route of the running version. P4 groups them (pages and downloads, forms and API, webhooks)
 * with calls and failures from Core; until then it is the overview's table.
 */
export function CodeProjectRoutes(props: { state: CodePageReady; text: CodeProjectText }) {
  const v = props.text.v;
  const routes = () => codeRoutes(props.state);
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
          <section class="cp-sec">
            <CodeRouteTable state={props.state} text={props.text} routes={routes()} />
          </section>
        </div>
      </Match>
    </Switch>
  );
}
