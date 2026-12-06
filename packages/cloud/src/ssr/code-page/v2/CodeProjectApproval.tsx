import { useLocale } from "@k2b/ui";
import { Button } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { CodeVersionReadModel } from "../../../contracts/code-read-model";
import { switchOnReady } from "../CodeActivation";
import type { CodePageData, CodePageReady, CodePageVersion } from "../data";
import { personal, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { codeRightsMessages } from "./rights-messages";

/**
 * A version that waits, flat as v4 draws it: one sentence, what changes as `+`/`−` rows, then the deeds in one row,
 * "Switch on version n" (the page's blue primary) and "See changes". While it waits for an administrator, needs
 * changes or was rejected, the sentence says so and nothing switches it on; the administrator decides in Cloud admin.
 *
 * One part for the v2 Code page: Rights shows it with the difference and "See changes"; all versions show it under
 * the chosen version's head without both (`inPlace`), because what changes stands there as its own section and the
 * link would lead to itself. Chat and the admin review keep `CodeVersionApproval`.
 */
export function CodeProjectApproval(props: {
  data: CodePageData;
  state: CodePageReady;
  version: CodePageVersion;
  words: CodeVersionReadModel | null;
  text: CodeProjectText;
  /** Shown where the version itself is open: no difference and no "See changes". */
  inPlace?: boolean;
  onActivate: () => void;
}) {
  const locale = useLocale();
  const r = createMemo(() => codeRightsMessages.resolve([locale()]).t);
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
                personal(props.data) ? r().readyYou : r().readyPlace({ name: props.data.owner.title }),
                t().approvalKeep({ running: running() }),
              ];
    return parts.filter(Boolean).join(" ");
  };
  const switchOn = () => canSwitchOn() && allowed();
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
      <Show when={!props.inPlace && props.words?.changes}>{(changes) => <CodeProjectDiff rows={changes().rows} text={props.text} />}</Show>
      <Show when={switchOn() || !props.inPlace}>
        <div class="cp-deeds">
          <Show when={switchOn()}>
            {/* Blue as every page's primary, also in the assistant; Gustav's deed stays plum. */}
            <span class="k2-ui cp-ai" data-k2b-primary="blue">
              <Button variant="primary" icon="player-play" onClick={() => props.onActivate()}>
                {t().switchOnVersion({ version: number() })}
              </Button>
            </span>
          </Show>
          <Show when={!props.inPlace}>
            <Button icon="code" href={withQuery(props.data.href, { tab: "versions", version: props.version.id })}>
              {r().seeChanges}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={canSwitchOn() && phone()}>
        <p class="cp-muted cp-after">{t().phoneShort}</p>
      </Show>
    </>
  );
}

/**
 * What a version changes against the one before, as the mockup's `ul.diff`: "+" for an addition, "−" for a removal, a
 * badge where it needs an approval, and one "=" line for the unchanged rows. The signs are read out as words. `openable`
 * lets that line unfold the unchanged rows ("See everything"); `all` shows them from the start (a first version has
 * nothing to compare). Rows Core did not send are not called unchanged: its own sentence (`moreText`) names them.
 */
export function CodeProjectDiff(props: {
  rows: CodeVersionReadModel["changes"]["rows"];
  text: CodeProjectText;
  openable?: boolean;
  all?: boolean;
}) {
  const locale = useLocale();
  const r = createMemo(() => codeRightsMessages.resolve([locale()]).t);
  const t = props.text.t;
  const [open, setOpen] = createSignal(false);
  const unfolded = () => Boolean(props.all || open());
  const shown = () => props.rows.items.filter((row) => row.kind !== "same" || unfolded());
  const folded = () => (unfolded() ? 0 : props.rows.items.filter((row) => row.kind === "same").length);
  const spoken = (kind: string) => (kind === "remove" ? r().changeRemoved : kind === "same" ? r().changeSame : r().changeAdded);
  return (
    <Show when={shown().length || folded() || props.rows.moreText}>
      <ul class="cp-diff" aria-label={t().changesTitle}>
        <For each={shown()}>
          {(row) => (
            <li>
              <span class="cp-pm" data-kind={row.kind} aria-hidden="true">
                {row.kind === "remove" ? "−" : row.kind === "same" ? "=" : "+"}
              </span>
              <span class="cp-sp">
                <span class="sr-only">{spoken(row.kind)}: </span>
                {row.text}
                <Show when={row.note}>{(note) => <span class="cp-muted"> · {note()}</span>}</Show>
              </span>
              <Show when={row.requiresApproval}>
                <span class="cp-badge">{r().withApproval}</span>
              </Show>
            </li>
          )}
        </For>
        <Show when={folded()}>
          <li>
            <span class="cp-pm" data-kind="same" aria-hidden="true">
              =
            </span>
            <span class="cp-sp">
              {t().sameRows({ count: folded() })}
              <Show when={props.openable}>
                {" "}
                <button type="button" class="cp-link" onClick={() => setOpen(true)}>
                  {t().seeAll}
                </button>
              </Show>
            </span>
          </li>
        </Show>
        <Show when={props.rows.moreText}>
          {(more) => (
            <li>
              <span class="cp-pm" data-kind="same" aria-hidden="true">
                …
              </span>
              <span class="cp-sp cp-muted">{more()}</span>
            </li>
          )}
        </Show>
      </ul>
    </Show>
  );
}
