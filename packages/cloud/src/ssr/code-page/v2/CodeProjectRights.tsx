import { refreshCurrentPath } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Empty, Failed, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import type { PendingAccessEntry } from "../../../access/access-draft";
import type { CloudResourceRef } from "../../../contracts/capabilities";
import type { CodeReadModelRight } from "../../../contracts/code-read-model";
import { CodeRefusalNotice } from "../CodeRefusalNotice";
import type { CodePageData, CodePageReady, CodePageTarget } from "../data";
import { personal, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { CodeProjectApproval } from "./CodeProjectApproval";
import { codeRoutes } from "./CodeProjectRoutes";
import { CodeSecretsList } from "./CodeProjectSecrets";
import { copyText } from "./parts";
import { type CodeRightsMessages, codeRightsMessages } from "./rights-messages";

/** What "Give access" hands the app: the refused target and operation, and the Code account to propose there. */
export type CodeProjectAccessRequest = {
  target: CloudResourceRef;
  /** The refused Query or Action, such as "mail.message.send"; the app chooses the level it needs. */
  operation: string;
  /**
   * Whether `operation` is a Query or an Action, as its app declared it: a level by kind needs no list of its own.
   * Null when Core could not name the operation, such as while its app is unavailable.
   */
  kind: "query" | "action" | null;
  /** The Code account: with the chosen `permission` (and `scope`) it is one `PendingAccessEntry`. */
  account: Pick<PendingAccessEntry, "principal" | "display">;
};

/**
 * "Give access" for rights on the app's own resources: the app opens its access dialog of `target` with the account as
 * `pendingEntries`, and Save stays the only write. Other targets offer the account's handle for whoever manages them.
 */
export type CodeProjectAccess = {
  /** Resource types whose access dialog the app opens, such as `["grids.base"]`. */
  types: readonly string[];
  /** Resolves true when the person saved; the page then loads again. */
  open: (request: CodeProjectAccessRequest) => Promise<boolean>;
};

/** One right of the active version: an operation at one target, and whether the newest run was refused there. */
type Right = CodeReadModelRight & { pageTarget: CodePageTarget | null; refused: boolean };

/**
 * The Rights tab (mockup cloud-dev/code-ueberall v4, `rights()`): a version that waits for a decision, whose rights the
 * Code runs with, what the active version may do grouped into reading and changing, who sees the Code, and its
 * secrets. A right the newest run was refused shows "Access missing" with "Give access" (the app's access dialog with
 * the Code account proposed) or the handle to copy. Only editors reach it.
 */
export function CodeProjectRights(props: {
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  access?: CodeProjectAccess;
  onActivate: () => void;
}) {
  const locale = useLocale();
  const r = createMemo(() => codeRightsMessages.resolve([locale()]).t);
  const v = props.text.v;
  const t = props.text.t;
  const toast = useToast();
  const own = () => !personal(props.data);
  const accountName = () => t().accountName({ name: props.data.owner.title });
  const proposal = () => props.state.proposal ?? props.state.waiting;
  const proposalWords = () => {
    const version = proposal();
    const words = props.state.words;
    if (!version || !words) return null;
    return [words.proposal, words.current, words.selected].find((item) => item?.versionId === version.id) ?? null;
  };
  const refusal = () => props.state.refusal;
  const refusedTarget = () => (refusal()?.kind === "target_refused" ? (refusal()?.call ?? null) : null);
  const activeWords = () => {
    const words = props.state.words?.current;
    return words?.versionId === props.state.code.activeVersionId ? words : null;
  };
  const activeApproval = () =>
    activeWords()?.mayDo.rights?.items.find((right) => !right.removedIn && right.granted?.version.id === props.state.code.activeVersionId)
      ?.granted;
  const rights = (): Right[] | null => {
    if (!props.state.code.activeVersionId) return [];
    const rows = activeWords()?.mayDo.rights;
    if (!rows) return null;
    const refused = refusedTarget();
    return rows.items
      .filter((row) => !row.removedIn)
      .map((row) => ({
        ...row,
        pageTarget:
          props.state.targets?.find((item) => item.target.ref.type === row.target?.type && item.target.ref.id === row.target.id)?.target ??
          null,
        refused: Boolean(
          !row.removedIn &&
            refused?.target &&
            row.target &&
            refused.target.ref.type === row.target.type &&
            refused.target.ref.id === row.target.id &&
            refused.capability === row.operation,
        ),
      }));
  };
  const groups = () => {
    const all = rights() ?? [];
    const current = all.filter((right) => !right.removedIn);
    const unknown = current.filter((right) => right.policy === null || (right.policy === "automatic" && !right.kind));
    return [
      { title: r().groupRead, rights: current.filter((right) => right.policy === "automatic" && right.kind === "query") },
      { title: r().groupChange, rights: current.filter((right) => right.policy === "automatic" && right.kind === "action") },
      {
        title: r().withApproval,
        rights: current.filter((right) => right.policy === "admin"),
      },
      { title: r().groupForbidden, rights: current.filter((right) => right.policy === "never") },
      { title: r().groupUnknown, rights: unknown },
    ];
  };
  // A refusal no right of the list carries (a policy, an approval, a target the Code picked at run time) keeps its notice.
  const looseRefusal = () => {
    const current = refusal();
    if (!current) return null;
    return (rights() ?? []).some((right) => right.refused) ? null : current;
  };
  const pages = () =>
    codeRoutes(props.state).filter(
      (route) => !route.route!.public && route.route?.page !== false && ["GET", "ALL"].includes(route.route!.method),
    );
  const publicRoutes = () => codeRoutes(props.state).filter((route) => route.route?.public);
  const when = (iso: string) => `${props.text.today(iso) ? v().chartToday : props.text.day(iso)} ${props.text.time(iso)}`;
  return (
    <div class="cp-rx">
      <Show when={proposal()}>
        {(version) => (
          <section class="cp-sx" aria-labelledby="cp-rx-approval">
            <div>
              <h2 id="cp-rx-approval">{r().approvalTitle}</h2>
              <p class="cp-lead">{r().approvalLead({ version: version().number, when: when(version().createdAt) })}</p>
            </div>
            <div>
              <CodeProjectApproval
                data={props.data}
                state={props.state}
                version={version()}
                words={proposalWords()}
                text={props.text}
                onActivate={props.onActivate}
              />
            </div>
          </section>
        )}
      </Show>
      <section class="cp-sx" aria-labelledby="cp-rx-runs-as">
        <div>
          <h2 id="cp-rx-runs-as">{r().runsAsTitle}</h2>
          <p class="cp-lead">{own() ? r().runsAsAccountLead : props.data.owner.runsAs ? r().runsAsOtherLead : r().runsAsYouLead}</p>
        </div>
        <dl class="cp-kv">
          <Show
            when={own()}
            fallback={
              <div>
                <dt>{r().runsAs}</dt>
                <dd>{props.data.owner.runsAs ? (props.data.owner.runsAs.name ?? v().runsAsOwner) : v().runsAsYou}</dd>
              </div>
            }
          >
            <div>
              <dt>{v().account}</dt>
              <dd>{accountName()}</dd>
            </div>
          </Show>
          <Show when={own() ? props.state.code.serviceAccountHandle : props.state.code.id}>
            {(value) => (
              <div>
                <dt>{own() ? v().handle : v().codeId}</dt>
                <dd>
                  <span class="cp-mono">{value()}</span>
                  <button type="button" class="cp-ib" aria-label={v().copy} onClick={() => void copyText(value(), toast, v())}>
                    <i class="ti ti-copy" aria-hidden="true" />
                  </button>
                </dd>
              </div>
            )}
          </Show>
        </dl>
      </section>
      <section class="cp-sx" aria-labelledby="cp-rx-may">
        <div>
          <h2 id="cp-rx-may">{r().mayTitle}</h2>
          <Show when={activeWords()}>
            {(words) => (
              <p class="cp-lead">
                {r().mayLead({ version: words().number })}
                <Show when={activeApproval()}>
                  {(approval) => (
                    <>
                      {" "}
                      {r().granted({
                        version: approval().version.number,
                        when: props.text.day(approval().at),
                        name: approval().by?.name ?? null,
                      })}
                    </>
                  )}
                </Show>
              </p>
            )}
          </Show>
        </div>
        <div>
          <Show when={rights()} fallback={<Failed quiet text={r().mayUnknown} onRetry={() => void refreshCurrentPath()} />}>
            {(list) => (
              <Show when={list().length} fallback={<Empty quiet text={props.state.code.activeVersionId ? r().mayNone : r().mayInactive} />}>
                <For each={groups()}>{(group) => <Group {...props} {...group} r={r()} />}</For>
              </Show>
            )}
          </Show>
          <Show when={activeWords()?.mayDo.rights?.moreText}>{(more) => <p class="cp-muted">{more()}</p>}</Show>
          <Show when={looseRefusal()}>
            {(current) => (
              <div class="cp-after">
                <CodeRefusalNotice
                  refusal={current()}
                  account={own() ? accountName() : null}
                  runsAsOther={Boolean(props.data.owner.runsAs)}
                  handle={props.state.code.serviceAccountHandle ?? null}
                  editor={props.state.permission === "editor"}
                  cloudAdmin={props.data.cloudAdmin}
                />
              </div>
            )}
          </Show>
        </div>
      </section>
      <section class="cp-sx" aria-labelledby="cp-rx-who">
        <div>
          <h2 id="cp-rx-who">{r().whoTitle}</h2>
          <p class="cp-lead">
            {own()
              ? r().whoPlaceLead({ name: props.data.owner.title })
              : props.data.owner.runsAs
                ? props.data.owner.runsAs.name
                  ? r().whoOtherLead({ name: props.data.owner.runsAs.name })
                  : r().whoOtherSomeLead
                : r().whoYoursLead}
          </p>
        </div>
        <ul class="cp-grants">
          <Show when={own() || !props.data.owner.runsAs}>
            <li class="cp-grant">
              <span class="cp-w">{r().whoEdit}</span>
              <span class="cp-o">{own() ? r().whoEditPlace({ name: props.data.owner.title }) : r().whoEditYou}</span>
            </li>
          </Show>
          <li class="cp-grant">
            <span class="cp-w">{r().whoPages}</span>
            <span class="cp-o">
              {pages().length
                ? pages().every((page) => page.route!.method === "GET" && page.route!.audience !== "owner-data")
                  ? v().forMemberPages
                  : v().forMembers
                : r().whoPagesNone}
            </span>
          </li>
          <li class="cp-grant">
            <span class="cp-w">{r().whoPublic}</span>
            <span class="cp-o">
              {publicRoutes().length
                ? publicRoutes()
                    .map((route) => `${route.route!.method === "ALL" ? "" : `${route.route!.method} `}${route.route!.path}`)
                    .join(", ")
                : r().whoPublicNone}
            </span>
          </li>
        </ul>
      </section>
      <section class="cp-sx" aria-labelledby="cp-rx-secrets">
        <div>
          <h2 id="cp-rx-secrets">{r().secretsTitle}</h2>
          <p class="cp-lead">{r().secretsLead}</p>
        </div>
        <div>
          <CodeSecretsList
            data={props.data}
            state={props.state}
            words={{ none: r().secretsNone, add: r().secretsAdd, replace: r().secretsReplace, more: v().more }}
          />
        </div>
      </section>
    </div>
  );
}

/** One group of rights ("Read", "Change"); an empty group stays out. */
function Group(props: {
  title: string;
  rights: Right[];
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  access?: CodeProjectAccess;
  r: CodeRightsMessages;
}) {
  return (
    <Show when={props.rights.length}>
      <h3 class="cp-gtitle">{props.title}</h3>
      <ul class="cp-grants">
        <For each={props.rights}>{(right) => <RightRow right={right} {...props} />}</For>
      </ul>
    </Show>
  );
}

function RightRow(props: {
  right: Right;
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  access?: CodeProjectAccess;
  r: CodeRightsMessages;
}): JSX.Element {
  const toast = useToast();
  const v = props.text.v;
  // "Give access" needs the Code account and an app that opens this target's access dialog; else the handle helps.
  const grant = () => {
    const account = props.state.account;
    if (!props.right.refused || !account || account.status !== "active") return null;
    if (!props.right.pageTarget || !props.access?.types.includes(props.right.pageTarget.ref.type)) return null;
    const { serviceAccountHandle: _handle, ...display } = account.display;
    return {
      target: props.right.pageTarget.ref,
      operation: props.right.operation,
      kind: props.right.kind,
      account: { principal: account.principal, display: { ...display, serviceAccountAccess: "own" as const } },
    };
  };
  const handle = () => (props.right.refused && !personal(props.data) ? (props.state.code.serviceAccountHandle ?? null) : null);
  const [opening, setOpening] = createSignal(false);
  const give = async (request: CodeProjectAccessRequest) => {
    if (opening() || !props.access) return;
    setOpening(true);
    try {
      if (await props.access.open(request)) await refreshCurrentPath();
    } catch {
      toast(props.r.grantFailed, { status: "bad", retry: () => give(request) });
    } finally {
      setOpening(false);
    }
  };
  return (
    <li class="cp-grant" data-refused={props.right.refused ? "" : undefined}>
      <span class="cp-w">{props.right.title}</span>
      <span class="cp-o">{props.right.targetLabel}</span>
      <span class="cp-right-history" data-tone={props.right.revoked ? "bad" : undefined}>
        {props.right.revoked
          ? props.r.revoked({ when: props.text.day(props.right.revoked.at) })
          : props.right.introduced
            ? props.r.introduced({ version: props.right.introduced.number })
            : props.r.historyUnknown}
      </span>
      <Show when={props.right.refused}>
        <span class="cp-s">
          <Show when={!props.right.revoked}>
            <span class="cp-state" data-tone="bad">
              {props.r.accessMissing}
            </span>
          </Show>
          {/* Every refused right offers one way on: the app's access dialog, its managers, the handle, else the run. */}
          <Switch>
            <Match when={grant()}>
              {(request) => (
                <button type="button" class="cp-sbtn" aria-busy={opening() ? "true" : undefined} onClick={() => void give(request())}>
                  {props.r.grantAccess}
                </button>
              )}
            </Match>
            <Match when={props.right.pageTarget?.href}>
              {(href) => (
                <a class="cp-sbtn" href={href()}>
                  {props.r.whoManages}
                  <span class="cp-chev" aria-hidden="true">
                    ›
                  </span>
                </a>
              )}
            </Match>
            <Match when={handle()}>
              {(value) => (
                <button type="button" class="cp-sbtn" onClick={() => void copyText(value(), toast, v())}>
                  {props.r.copyHandle}
                </button>
              )}
            </Match>
            <Match when={props.state.refusal?.runId}>
              {(run) => (
                <a class="cp-sbtn" href={withQuery(props.data.href, { tab: "runs", run: run() })}>
                  {props.r.seeRun}
                  <span class="cp-chev" aria-hidden="true">
                    ›
                  </span>
                </a>
              )}
            </Match>
          </Switch>
        </span>
      </Show>
    </li>
  );
}
