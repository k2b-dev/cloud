import { refreshCurrentPath } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Button, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import type { PendingAccessEntry } from "../../../access/access-draft";
import type { CloudResourceRef } from "../../../contracts/capabilities";
import type { CodeReadModelRight, CodeVersionReadModel } from "../../../contracts/code-read-model";
import { switchOnReady } from "../CodeActivation";
import { CodeRefusalNotice } from "../CodeRefusalNotice";
import type { CodePageData, CodePageReady, CodePageTarget, CodePageVersion } from "../data";
import { personal, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { codeRoutes } from "./CodeProjectRoutes";
import { CodeSecretsList } from "./CodeProjectSecrets";
import { copyText } from "./parts";
import { type CodeRightsMessages, codeRightsMessages } from "./rights-messages";

/** What "Give access" hands the app: the refused target and operation, and the Code account to propose there. */
export type CodeProjectAccessRequest = {
  target: CloudResourceRef;
  /** The refused Query or Action, such as "mail.message.send"; the app chooses the level it needs. */
  operation: string;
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
  const rights = (): Right[] | null => {
    if (!props.state.code.activeVersionId) return [];
    const rows = activeWords()?.mayDo.rights;
    if (!rows) return null;
    const refused = refusedTarget();
    return rows.items.map((row) => ({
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
  const current = () => (rights() ?? []).filter((right) => !right.removedIn);
  const reading = () => current().filter((right) => right.policy === "automatic" && right.kind === "query");
  const changing = () => current().filter((right) => right.policy === "automatic" && right.kind === "action");
  const approval = () => current().filter((right) => right.policy === "admin");
  const forbidden = () => current().filter((right) => right.policy === "never");
  const unknown = () => current().filter((right) => right.policy === null || (right.policy === "automatic" && !right.kind));
  const removed = () => (rights() ?? []).filter((right) => right.removedIn);
  // A refusal no right of the list carries (a policy, an approval, a target the Code picked at run time) keeps its notice.
  const looseRefusal = () => {
    const current = refusal();
    if (!current) return null;
    return (rights() ?? []).some((right) => right.refused) ? null : current;
  };
  const pages = () =>
    codeRoutes(props.state).filter((route) => route.route?.page !== false && ["GET", "ALL"].includes(route.route!.method));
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
              <Approval
                data={props.data}
                state={props.state}
                version={version()}
                words={proposalWords()}
                text={props.text}
                r={r()}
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
        </div>
        <div>
          <Show when={rights()} fallback={<p class="cp-muted">{r().mayUnknown}</p>}>
            {(list) => (
              <Show
                when={list().length}
                fallback={<p class="cp-muted">{props.state.code.activeVersionId ? r().mayNone : r().mayInactive}</p>}
              >
                <Group title={r().groupRead} rights={reading()} {...props} r={r()} />
                <Group title={r().groupChange} rights={changing()} {...props} r={r()} />
                <Group
                  title={r().withApproval}
                  rights={approval()}
                  {...props}
                  r={r()}
                  empty={!activeWords()?.mayDo.rights?.more && !unknown().length ? r().none : undefined}
                />
                <Group title={r().groupForbidden} rights={forbidden()} {...props} r={r()} />
                <Group title={r().groupUnknown} rights={unknown()} {...props} r={r()} />
                <Group title={r().groupRemoved} rights={removed()} {...props} r={r()} />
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
            <span class="cp-o">{pages().length ? v().forMembers : r().whoPagesNone}</span>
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

/**
 * A version that waits, flat in its section as v4 draws it: one sentence, what changes as `+`/`−` rows, then the deeds
 * in one row, "Switch on version n" (the page's primary) and "See changes". While it waits for an administrator, needs
 * changes or was rejected, the sentence says so and nothing switches it on; the administrator decides in Cloud admin.
 */
function Approval(props: {
  data: CodePageData;
  state: CodePageReady;
  version: CodePageVersion;
  words: CodeVersionReadModel | null;
  text: CodeProjectText;
  r: CodeRightsMessages;
  onActivate: () => void;
}) {
  const t = props.text.t;
  const running = () => props.state.active?.number ?? null;
  const number = () => props.version.number;
  const status = () => props.version.status;
  const decided = () => status() === "changes_requested" || status() === "rejected";
  const canSwitchOn = () =>
    status() !== "pending" && !decided() && switchOnReady(props.state) && props.state.waiting?.id === props.version.id;
  const allowed = () => props.data.activation.allowed;
  const phone = () => {
    const activation = props.data.activation;
    return !activation.allowed && activation.reason === "phone";
  };
  const decidedBy = () => props.version.decidedBy?.name ?? null;
  const sentence = () => {
    // The difference below says what changes; the read model's short label ("access or triggers changed") is no sentence.
    const parts =
      status() === "pending"
        ? [t().approvalWaiting({ version: number() }), t().approvalAdminNext, t().approvalKeep({ running: running() })]
        : status() === "changes_requested"
          ? [
              t().approvalChanges({ version: number() }),
              t().approvalReviewed({ name: decidedBy() }),
              t().approvalKeepNow({ running: running() }),
            ]
          : status() === "rejected"
            ? [
                t().approvalRejected({ version: number() }),
                t().approvalRejectedBy({ name: decidedBy() }),
                t().approvalKeepNow({ running: running() }),
              ]
            : [
                personal(props.data) ? props.r.readyYou : props.r.readyPlace({ name: props.data.owner.title }),
                t().approvalKeep({ running: running() }),
              ];
    return parts.filter(Boolean).join(" ");
  };
  return (
    <>
      <p>{sentence()}</p>
      <Show when={decided() && props.version.decisionComment}>
        {(comment) => (
          <p class="cp-after">
            <span class="cp-muted">
              {status() === "changes_requested" ? t().messageFrom({ name: decidedBy() }) : t().reasonFrom({ name: decidedBy() })}:{" "}
            </span>
            {comment()}
          </p>
        )}
      </Show>
      <Show when={props.words?.changes}>{(changes) => <ApprovalDiff rows={changes().rows} text={props.text} r={props.r} />}</Show>
      <div class="cp-deeds">
        <Show when={canSwitchOn() && allowed()}>
          {/* Blue as every page's primary, also in the assistant; Gustav's deed stays plum. */}
          <span class="k2-ui cp-ai" data-k2b-primary="blue">
            <Button variant="primary" icon="player-play" onClick={() => props.onActivate()}>
              {t().switchOnVersion({ version: number() })}
            </Button>
          </span>
        </Show>
        <Button icon="code" href={withQuery(props.data.href, { tab: "versions", version: props.version.id })}>
          {props.r.seeChanges}
        </Button>
      </div>
      <Show when={canSwitchOn() && phone()}>
        <p class="cp-muted cp-after">{t().phoneShort}</p>
      </Show>
    </>
  );
}

/**
 * What the waiting version changes against the running one, as the mockup's `ul.diff`: "+" for an addition, "−" for
 * a removal, a badge where it needs an approval, and one "=" line for everything that stays.
 */
function ApprovalDiff(props: { rows: CodeVersionReadModel["changes"]["rows"]; text: CodeProjectText; r: CodeRightsMessages }) {
  const changed = () => props.rows.items.filter((row) => row.kind !== "same");
  const same = () => props.rows.items.filter((row) => row.kind === "same").length + props.rows.more;
  return (
    <Show when={changed().length || same()}>
      <ul class="cp-diff" aria-label={props.text.t().changesTitle}>
        <For each={changed()}>
          {(row) => (
            <li>
              <span class="cp-pm" data-kind={row.kind} aria-hidden="true">
                {row.kind === "remove" ? "−" : "+"}
              </span>
              <span class="cp-sp">
                {row.text}
                <Show when={row.note}>{(note) => <span class="cp-muted"> · {note()}</span>}</Show>
              </span>
              <Show when={row.requiresApproval}>
                <span class="cp-badge">{props.r.withApproval}</span>
              </Show>
            </li>
          )}
        </For>
        <Show when={same()}>
          <li>
            <span class="cp-pm" data-kind="same" aria-hidden="true">
              =
            </span>
            <span class="cp-sp">{props.text.t().sameRows({ count: same() })}</span>
          </li>
        </Show>
      </ul>
    </Show>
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
  empty?: string;
}) {
  return (
    <Show when={props.rights.length || props.empty}>
      <h3 class="cp-gtitle">{props.title}</h3>
      <Show when={!props.rights.length}>
        <p class="cp-muted">{props.empty}</p>
      </Show>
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
  const provenance = () => {
    const right = props.right;
    const parts: { text: string; revoked?: true }[] = [
      { text: right.introduced ? props.r.introduced({ version: right.introduced.number }) : props.r.historyUnknown },
    ];
    if (right.granted)
      parts.push({
        text: props.r.granted({
          when: props.text.day(right.granted.at),
          name: right.granted.by?.name ?? null,
          version: right.granted.version.number,
        }),
      });
    if (right.revoked)
      parts.push({
        revoked: true,
        text: props.r.revoked({
          when: props.text.day(right.revoked.at),
          name: right.revoked.by?.name ?? null,
          version: right.revoked.version.number,
        }),
      });
    if (right.removedIn) parts.push({ text: props.r.removed({ version: right.removedIn.number }) });
    if (right.policy === null) parts.push({ text: props.r.approvalUnknown });
    return parts;
  };
  // "Give access" needs the Code account and an app that opens this target's access dialog; else the handle helps.
  const grant = () => {
    const account = props.state.account;
    if (!props.right.refused || !account || account.status !== "active") return null;
    if (!props.right.pageTarget || !props.access?.types.includes(props.right.pageTarget.ref.type)) return null;
    const { serviceAccountHandle: _handle, ...display } = account.display;
    return { target: props.right.pageTarget.ref, operation: props.right.operation, account: { principal: account.principal, display } };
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
      <span class="cp-right-history">
        <For each={provenance()}>{(line) => <span data-tone={line.revoked ? "bad" : undefined}>{line.text}</span>}</For>
      </span>
      <Show when={props.right.refused}>
        <span class="cp-s">
          <span class="cp-state" data-tone="bad">
            {props.r.accessMissing}
          </span>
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
