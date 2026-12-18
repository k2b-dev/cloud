import { useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Field, Icon, Input, Notice, Text } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { fileSize } from "./ExportDialog";
import { transferMessages } from "./messages";
import { type ImportCheck, type ImportJob, type ImportReason, retryable } from "./transfer-model";

export type ImportDialogProps = {
  job: ImportJob;
  /** The name of the new base, "Werkstatt (Kopie)" to start with. */
  name: string;
  onNameChange: (name: string) => void;
  /** Why the name cannot be used, said at its field. */
  nameError?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the new base; offered only once every check is done. */
  onOpen: () => void;
  /** After a failed import: choose another file; while the upload waits for its file: choose it again. */
  onOtherFile: () => void;
  /** After a failed import that may work again, or an upload the connection stopped: run it again. */
  onRetry?: () => void;
  /** What the foot says over the dialog's own words, such as a name that could not be changed. */
  status?: JSX.Element;
  /** Something runs that must answer before the dialog closes (stopping the import, naming the base). */
  busy?: boolean;
  /** A start or a retry is not settled yet, or a retry is in doubt: the choice of another file waits. */
  pending?: boolean;
  /** A retry waits for its outcome: "Erneut versuchen" shows it works and takes no second press. */
  retrying?: boolean;
};

/** The checks of the import job in the order it reports them. */
const JOB_CHECKS = ["is-base", "readable", "sums", "search"] as const;

type Words = ReturnType<typeof transferMessages.resolve>["t"];

/** The sentence of one step, from its code and numbers in the page's language. */
const checkText = (check: ImportCheck, t: Words, number: (value: number) => string, size: (bytes: number) => string) => {
  switch (check.code) {
    case "upload":
      return check.state === "done" ? t.uploaded : t.upload({ sent: size(check.sent), total: size(check.total) });
    // a check that failed says so: never the words of its success. A failed "is-base" only says Grids could not check
    // the file (the job may have stopped on its own error); that the file is no base is said by the reason
    case "is-base":
      return check.state === "failed" ? t.isBaseFailed : t.isBase;
    case "readable": {
      if (check.state === "failed") return t.readableFailed;
      // the counts describe what was read: a check that runs says it without them, as does an older result
      const counted = (value: number) => ({ count: value, text: number(value) });
      return check.state !== "done" || check.records === undefined
        ? t.readableAll
        : t.readable({ tables: check.tables === undefined ? undefined : counted(check.tables), records: counted(check.records) });
    }
    case "sums":
      return check.state === "failed" ? t.sumsFailed : t.sums;
    case "search":
      if (check.state === "failed") return t.searchFailed;
      if (check.state === "done") return t.searchDone;
      return check.done === undefined || check.total === undefined
        ? t.searchBuilding
        : t.search({ done: number(check.done), total: number(check.total) });
    case "sum-mismatch":
      return t.sumMismatch({ record: check.record, field: check.field, list: check.list });
    case "foreign-triggers":
      return t.foreignTriggers;
  }
};

/** Why the import stopped or waits, in the page's language. */
const reasonText = (reason: ImportReason | undefined, file: string, t: Words) => {
  switch (reason) {
    case "changed-outside":
      return t.changedOutside;
    case "not-a-base":
      return t.notABase;
    case "sum-mismatch":
      return t.sumMismatchReason;
    case "incomplete":
      return t.incomplete;
    case "gone":
      return t.gone;
    case "too-large":
      return t.tooLarge;
    case "busy":
      return t.busy;
    case "denied":
      return t.denied;
    case "unavailable":
      return t.unavailable;
    case "interrupted":
      return t.interrupted;
    case "rebuild":
      return t.rebuild;
    case "connection":
      return t.connection;
    case "refile":
      return t.refile({ file });
    case "wrong-file":
      return t.wrongFile({ file });
    case "failed":
    case undefined:
      return t.importFailed;
  }
};

const stateIcon = { done: "circle-check", running: "loader-2", failed: "circle-x" } as const;

/**
 * A new base from a file (mockup `cloud-dev/grids-v2-neu` v19, part 7): the file's name and size in the head, the
 * name of the new base, and every step as it runs, the upload first, then the checks of the import job; "Base öffnen"
 * only once all are done. An upload that waits says why in the foot and offers to go on: again after the connection
 * dropped, or with the file chosen again after a reload. When the import fails, the dialog says why and that nothing
 * was created, and offers another file, or to try again where that can help. Grids rebuilds tables, rules and sums
 * from the schema; rights never come from the file. Body markup and CSS from the mockup
 * (`styles/grids-transfer.port.css`); `Dialog`, `Field`, `Input` and `Notice` of @k2b/ui give the behaviour.
 */
export default function ImportDialog(props: ImportDialogProps) {
  const locale = useLocale();
  const t = () => transferMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const size = (bytes: number) => fileSize(bytes, locale());
  const failed = () => props.job.status === "failed";
  const paused = () => props.job.status === "paused";
  const reason = () => reasonText(props.job.reason, props.job.file.name, t());
  const stateWord = (check: ImportCheck) => ({ done: t().checkDone, running: t().checkRunning, failed: t().checkFailed })[check.state];
  // a paused upload says why in the foot: waiting for the file is no failure, a dropped connection or a wrong file is
  const status = () =>
    props.status ?? (paused() ? <Text tone={props.job.reason === "refile" ? undefined : "bad"}>{reason()}</Text> : undefined);
  const close = () => props.onOpenChange(false);
  // while the import runs, the checks still to come hold their rows, hidden, so nothing moves as they arrive: on the
  // phone's sheet, which grows up, the name field would jump
  const later = () =>
    failed()
      ? []
      : JOB_CHECKS.filter((code) => !props.job.checks.some((check) => check.code === code)).map((code) => ({
          code,
          state: "running" as const,
        }));
  return (
    <Dialog
      title={failed() ? t().importFailedTitle : t().importTitle}
      mark={failed() ? { icon: "file-alert", color: "#dc2626" } : { icon: "file-import" }}
      meta={`${props.job.file.name} · ${size(props.job.file.bytes)}`}
      open={props.open}
      onOpenChange={props.onOpenChange}
      busy={props.busy}
      status={status()}
      foot={
        <Show
          when={failed()}
          fallback={
            <>
              <Button disabled={props.busy} onClick={close}>
                {props.job.status === "ready" ? t().close : t().cancel}
              </Button>
              <Show
                when={paused()}
                fallback={
                  <Button variant="primary" disabled={props.job.status !== "ready"} busy={props.busy} onClick={() => props.onOpen()}>
                    {t().openBase}
                  </Button>
                }
              >
                <Show
                  when={props.job.reason === "connection"}
                  fallback={
                    <Button variant="primary" disabled={props.busy || props.pending} onClick={() => props.onOtherFile()}>
                      {t().chooseFile}
                    </Button>
                  }
                >
                  <Button variant="primary" disabled={props.busy} busy={props.retrying} onClick={() => props.onRetry?.()}>
                    {t().retry}
                  </Button>
                </Show>
              </Show>
            </>
          }
        >
          <Button disabled={props.busy || props.pending} onClick={() => props.onOtherFile()}>
            {t().otherFile}
          </Button>
          <Show
            when={retryable(props.job.reason) && props.onRetry}
            fallback={
              <Button variant="primary" onClick={close}>
                {t().close}
              </Button>
            }
          >
            <Button variant="primary" disabled={props.busy} busy={props.retrying} onClick={() => props.onRetry?.()}>
              {t().retry}
            </Button>
          </Show>
        </Show>
      }
    >
      {/* the name beside its field, as in "Neue Base"; on the phone's sheet over it */}
      <Show when={!failed()}>
        <Field.Beside>
          <Field label={t().name} name="name" error={props.nameError}>
            <Input disabled={props.busy} value={props.name} maxLength={200} onInput={props.onNameChange} />
          </Field>
        </Field.Beside>
      </Show>
      <Canvas label={t().checks}>
        <div class="gt-body">
          {/* the steps arrive one by one: a screen reader hears each new one */}
          <ul class="gt-checks" aria-label={t().checks} aria-live="polite">
            <For each={props.job.checks}>
              {(check) => (
                <li>
                  <span class="gt-check" data-state={check.state}>
                    <Icon name={stateIcon[check.state]} />
                  </span>
                  <span class="gt-check-text">
                    {checkText(check, t(), number, size)}
                    <span class="gt-sr"> · {stateWord(check)}</span>
                  </span>
                </li>
              )}
            </For>
          </ul>
          <Show when={later().length > 0}>
            <ul class="gt-checks gt-later" aria-hidden="true">
              <For each={later()}>
                {(check) => (
                  <li>
                    <span class="gt-check">
                      <Icon name={stateIcon.running} />
                    </span>
                    <span class="gt-check-text">{checkText(check, t(), number, size)}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={!failed()}>
            <p class="gt-tiny">{t().youManage}</p>
          </Show>
        </div>
      </Canvas>
      <Show when={failed()}>
        <Notice tone="bad" icon="info-circle" title={t().nothingCreated}>
          {reason()}
        </Notice>
      </Show>
    </Dialog>
  );
}
