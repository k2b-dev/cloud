import { text } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import type { ButtonProps } from "@k2b/ui/v2";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { doneFraction, failedFraction, percent, showsFolder, type UploadAnnouncement, type UploadRow } from "./upload-batch";
import { useUploadMessages } from "./upload-messages";
import type { UploadQueue } from "./upload-queue";

const VISIBLE_ROWS = 5;
/** Rows rendered beyond the visible ones, so scrolling never shows a gap. */
const OVERSCAN = 4;
/** The height of a row of two lines (v2's row of two lines), so only the rows in view are rendered. */
const ROW_HEIGHT = 52;
/** The usual double-click interval: the batch action ignores a second press that lands this soon after it changed meaning. */
const ACTION_SETTLE_MS = 500;
/** Failures that land this close together are announced as one message. */
const FAILURE_GATHER_MS = 1500;

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * PORT (with `public.port.tsx`, styled by `styles/public.port.css`): the layout is this file's own markup; its buttons
 * are @k2b/ui's `Button`, which the island hands in.
 *
 * The uploads of a visitor in the page of an upload inbox (the workspace shows the same queue in its toast panel):
 * one line of where it stands with the batch's one action, the byte-weighted bar, and the files. Rows have one height
 * and only the visible ones exist, so thousands of files cost a handful of rows. Failures stay with their reason and
 * their own "Try again".
 */
export function PublicUploads<G>(props: { queue: UploadQueue<G>; Button: Component<ButtonProps> }) {
  const Button = props.Button;
  const u = useUploadMessages();
  const locale = useLocale();
  const bytes = (value: number) => text.pprintBytes(value, { locale: locale() });
  const batch = props.queue.batch;
  const titleId = `fp-up-${createUniqueId()}`;
  const [live, setLive] = createSignal("");
  const title = () => {
    switch (batch.phase) {
      case "running":
        if (batch.active !== null && batch.rows[batch.active]?.wait === "network") return u().waitingForNetwork;
        return batch.target ? u().uploadingTo(batch.target.label) : u().uploading;
      case "done":
        // Every file already existed and was skipped: nothing was uploaded.
        if (!batch.count) return u().nothingUploaded;
        return batch.target ? u().uploadedTo(batch.target.label) : u().uploaded;
      case "errors":
        return u().failedTitle(batch.failed);
      case "cancelled":
        return u().cancelled;
    }
  };
  const count = () => (batch.count || !batch.skipped ? u().count({ done: batch.done, count: batch.count }) : u().allExist(batch.skipped));
  const sent = () => {
    const active = batch.active === null ? null : batch.rows[batch.active];
    return batch.doneBytes + (active ? Math.min(active.sent, active.size) : 0);
  };
  const action = createMemo(() => (batch.phase === "running" ? "cancel" : batch.failed ? "retry" : null));

  // One polite live region. It hears changes of state (start, files added, a failure, offline and back, the summary),
  // never progress.
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  const say = (words: string) => {
    setLive("");
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => setLive(words), 60);
  };
  let failures: Extract<UploadAnnouncement, { kind: "failed" }>[] = [];
  let failureTimer: ReturnType<typeof setTimeout> | undefined;
  const sayFailures = () => {
    const gathered = failures;
    failures = [];
    if (gathered.length === 1) say(u().announce(gathered[0]!));
    else if (gathered.length > 1) say(u().announce({ kind: "failures", count: gathered.length }));
  };
  const stop = props.queue.listen((said) => {
    if (said.kind === "progress") return;
    if (said.kind === "failed") {
      failures.push(said);
      clearTimeout(failureTimer);
      failureTimer = setTimeout(sayFailures, FAILURE_GATHER_MS);
      return;
    }
    if (said.kind === "finished" || said.kind === "cancelled") {
      clearTimeout(failureTimer);
      failures = [];
    }
    say(u().announce(said));
  });
  onMount(() => say(u().announce({ kind: "started", count: batch.count })));
  onCleanup(() => {
    stop();
    clearTimeout(announceTimer);
    clearTimeout(failureTimer);
  });

  // Only the rows in view exist; the list keeps the full height so the scrollbar tells the size of the batch.
  let scroll: HTMLDivElement | undefined;
  const [scrollTop, setScrollTop] = createSignal(0);
  const rendered = createMemo(() => {
    const first = Math.max(0, Math.floor(scrollTop() / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(batch.rows.length, Math.ceil(scrollTop() / ROW_HEIGHT) + VISIBLE_ROWS + OVERSCAN);
    return Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index);
  });
  // The list follows the file in flight and keeps one row above it, until a pointer or focus is inside it.
  const [held, setHeld] = createSignal(false);
  const showRow = (id: number) => {
    if (!scroll) return;
    const top = Math.max(0, (id - 1) * ROW_HEIGHT);
    if (typeof scroll.scrollTo === "function") scroll.scrollTo({ top });
    else scroll.scrollTop = top;
  };
  createEffect(
    on(
      () => batch.active,
      (active) => {
        if (!held() && active !== null) showRow(active);
      },
    ),
  );
  createEffect(
    on(
      () => batch.phase,
      (phase) => {
        if (phase !== "errors") return;
        // The batch ends with failures: the list shows the first of them.
        const first = batch.rows.find((row) => row.status === "failed");
        if (first) requestAnimationFrame(() => showRow(first.id));
      },
      { defer: true },
    ),
  );

  // A double-click on "Try again" must not land its second click on the "Cancel all" the first one turned it into.
  let actionChanged = Number.NEGATIVE_INFINITY;
  createEffect(on(action, () => (actionChanged = performance.now()), { defer: true }));
  const runAction = () => {
    if (performance.now() - actionChanged < ACTION_SETTLE_MS) return;
    if (action() === "cancel") props.queue.cancel();
    else props.queue.retry();
  };

  return (
    <section class="fp-up" data-phase={batch.phase} aria-labelledby={titleId}>
      <div class="fp-up-head">
        <div>
          <h2 id={titleId}>{title()}</h2>
          <p class="fp-up-count">
            {count()}
            <Show when={batch.phase === "running"}>{` · ${u().transferred({ sent: bytes(sent()), size: bytes(batch.totalBytes) })}`}</Show>
          </p>
        </div>
        <Show when={action()}>
          {(kind) => (
            <Button
              variant={kind() === "cancel" ? "secondary" : "primary"}
              icon={kind() === "cancel" ? undefined : "refresh"}
              label={kind() === "cancel" ? u().cancelUpload : u().retryAll(batch.failed)}
              onClick={runAction}
            >
              {kind() === "cancel" ? u().cancelAll : u().retry}
            </Button>
          )}
        </Show>
      </div>
      {/* the byte-weighted total: what is done in the app's colour, what failed in red after it */}
      <div
        class="fp-up-bar"
        role="progressbar"
        aria-label={u().bar}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={percent(batch)}
        aria-valuetext={u().valueText({ percent: percent(batch), done: batch.done, count: batch.count })}
        style={{ "--fp-up-done": String(doneFraction(batch)), "--fp-up-failed": String(failedFraction(batch)) }}
      >
        <span data-done />
        <span data-failed />
      </div>
      <div
        ref={scroll}
        class="fp-up-scroll"
        role="region"
        aria-label={u().list}
        tabIndex={0}
        style={{ "--fp-up-visible": Math.min(VISIBLE_ROWS, batch.rows.length) }}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        onFocusIn={() => setHeld(true)}
        onFocusOut={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);
        }}
      >
        <ol class="fp-up-list" style={{ "--fp-up-rows": batch.rows.length }}>
          <For each={rendered()}>
            {(id) => (
              <UploadRowView
                Button={props.Button}
                row={batch.rows[id]!}
                folder={showsFolder(batch, batch.rows[id]!)}
                total={batch.rows.length}
                onRetry={(event) => {
                  props.queue.retry([id]);
                  // The retry button leaves with the failure; keyboard focus stays in the list.
                  if (event.detail === 0) scroll?.focus();
                }}
              />
            )}
          </For>
        </ol>
      </div>
      <div class="fp-up-live" role="status" aria-live="polite" aria-atomic="true">
        {live()}
      </div>
    </section>
  );
}

function UploadRowView(props: {
  Button: Component<ButtonProps>;
  row: UploadRow;
  folder: boolean;
  total: number;
  onRetry: (event: MouseEvent) => void;
}) {
  const Button = props.Button;
  const u = useUploadMessages();
  const locale = useLocale();
  const bytes = (value: number) => text.pprintBytes(value, { locale: locale() });
  // A wait for the network or a busy server says more than the publication in progress; a new try does not.
  const finishing = () =>
    props.row.status === "working" && props.row.phase === "finishing" && (!props.row.wait || props.row.wait === "retrying");
  const note = () =>
    props.row.status !== "working" ? props.row.reason : finishing() ? u().finishing : props.row.wait ? u().wait(props.row.wait) : null;
  const share = () => (props.row.size ? Math.min(1, props.row.sent / props.row.size) : 0);
  return (
    <li
      class="fp-up-row"
      data-status={props.row.status}
      data-wait={props.row.status === "working" ? (props.row.wait ?? undefined) : undefined}
      data-phase={props.row.status === "working" ? (props.row.phase ?? undefined) : undefined}
      style={{ "--fp-up-index": props.row.id }}
      aria-posinset={props.row.id + 1}
      aria-setsize={props.total}
    >
      <span class="fp-up-text">
        <span class="fp-up-name">
          <Show when={props.row.path.includes("/")}>
            <Show when={props.folder} fallback={<span class="fp-up-hidden">{folderOf(props.row.path)}</span>}>
              <span class="fp-up-folder">{folderOf(props.row.path)}</span>
            </Show>
          </Show>
          <span class="fp-up-base">{props.row.name}</span>
          <span class="fp-up-hidden">, {finishing() ? u().finishingStatus : u().status(props.row.status)}</span>
        </span>
        {/* Every row has its second line, so a wait or Finishing… replaces the bytes without moving the name. */}
        <Show
          when={(props.row.status === "failed" || props.row.status === "working") && note()}
          fallback={
            <span class="fp-up-meta" aria-hidden="true">
              {props.row.status === "working"
                ? u().transferred({ sent: bytes(props.row.sent), size: bytes(props.row.size) })
                : bytes(props.row.size)}
            </span>
          }
        >
          <span class="fp-up-reason">{note()}</span>
        </Show>
      </span>
      <span class="fp-up-status">
        <Switch>
          <Match when={props.row.status === "working" && props.row.wait !== null && props.row.wait !== "retrying"}>
            <i class={`ti ${props.row.wait === "network" ? "ti-wifi-off" : "ti-clock-pause"}`} aria-hidden="true" />
          </Match>
          <Match when={props.row.status === "working"}>
            <span class="fp-up-percent" aria-hidden="true">
              {u().percent(Math.round(share() * 100))}
            </span>
          </Match>
          <Match when={props.row.status === "failed"}>
            <span class="fp-up-retry">
              <Button variant="ghost" icon="refresh" label={u().retryFile(props.row.name)} title={u().retryHint} onClick={props.onRetry} />
            </span>
          </Match>
          <Match when={props.row.status === "pending"}>
            <span class="fp-up-waiting" aria-hidden="true">
              {u().status("pending")}
            </span>
          </Match>
          <Match when={props.row.status}>
            {(status) => (
              <i
                class={`ti ${
                  {
                    pending: "",
                    success: "ti-check",
                    skipped: "ti-circle-dashed-check",
                    cancelled: "ti-circle-minus",
                    working: "",
                    failed: "",
                  }[status()]
                }`}
                aria-hidden="true"
              />
            )}
          </Match>
        </Switch>
      </span>
    </li>
  );
}
