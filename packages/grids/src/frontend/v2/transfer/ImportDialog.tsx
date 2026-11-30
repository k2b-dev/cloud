import { useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Field, Icon, Input, Notice } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { fileSize } from "./ExportDialog";
import { transferMessages } from "./messages";
import type { ImportCheck, ImportJob } from "./transfer-model";

export type ImportDialogProps = {
  job: ImportJob;
  /** The name of the new base, "Werkstatt (Kopie)" to start with. */
  name: string;
  onNameChange: (name: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the new base; offered only once every check is done. */
  onOpen: () => void;
  /** After a failed import: choose another file. */
  onOtherFile: () => void;
};

type Words = ReturnType<typeof transferMessages.resolve>["t"];

/** The sentence of one check, from its code and numbers in the page's language. */
const checkText = (check: ImportCheck, t: Words, number: (value: number) => string) => {
  switch (check.code) {
    case "is-base":
      return t.isBase;
    case "readable":
      return t.readable({ records: number(check.records) });
    case "sums":
      return t.sums;
    case "search":
      return t.search({ done: number(check.done), total: number(check.total) });
    case "sum-mismatch":
      return t.sumMismatch({ record: check.record, field: check.field, list: check.list });
    case "foreign-triggers":
      return t.foreignTriggers;
  }
};

const stateIcon = { done: "circle-check", running: "loader-2", failed: "circle-x" } as const;

/**
 * A new base from a file (mockup `cloud-dev/grids-v2-neu` v19, part 7): the file's name and size in the head, the
 * name of the new base, and every check of the import job as it runs; "Base öffnen" only once all are done. When a
 * check fails, the dialog says so with the reason and that nothing was created, and offers another file. Grids
 * rebuilds tables, rules and sums from the schema; rights never come from the file. Body markup and CSS from the
 * mockup (`styles/grids-transfer.port.css`); `Dialog`, `Field`, `Input` and `Notice` of @k2b/ui give the behaviour.
 */
export default function ImportDialog(props: ImportDialogProps) {
  const locale = useLocale();
  const t = () => transferMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const failed = () => props.job.status === "failed";
  const stateWord = (check: ImportCheck) => ({ done: t().checkDone, running: t().checkRunning, failed: t().checkFailed })[check.state];
  return (
    <Dialog
      title={failed() ? t().importFailedTitle : t().importTitle}
      mark={failed() ? { icon: "file-alert", color: "#dc2626" } : { icon: "file-import" }}
      meta={`${props.job.file.name} · ${fileSize(props.job.file.bytes, locale())}`}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <Show
          when={failed()}
          fallback={
            <>
              <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
              <Button variant="primary" disabled={props.job.status !== "ready"} onClick={() => props.onOpen()}>
                {t().openBase}
              </Button>
            </>
          }
        >
          <Button onClick={() => props.onOtherFile()}>{t().otherFile}</Button>
          <Button variant="primary" onClick={() => props.onOpenChange(false)}>
            {t().close}
          </Button>
        </Show>
      }
    >
      <Show when={!failed()}>
        <Field label={t().name} name="name">
          <Input value={props.name} onInput={props.onNameChange} />
        </Field>
      </Show>
      <Canvas label={t().checks}>
        <div class="gt-body">
          {/* the checks arrive from the job one by one: a screen reader hears each new one */}
          <ul class="gt-checks" aria-label={t().checks} aria-live="polite">
            <For each={props.job.checks}>
              {(check) => (
                <li>
                  <span class="gt-check" data-state={check.state}>
                    <Icon name={stateIcon[check.state]} />
                  </span>
                  <span class="gt-check-text">
                    {checkText(check, t(), number)}
                    <span class="gt-sr"> · {stateWord(check)}</span>
                  </span>
                </li>
              )}
            </For>
          </ul>
          <Show when={!failed()}>
            <p class="gt-tiny">{t().youManage}</p>
          </Show>
        </div>
      </Canvas>
      <Show when={failed()}>
        <Notice tone="bad" icon="info-circle" title={t().nothingCreated} inset>
          {t().changedOutside}
        </Notice>
      </Show>
    </Dialog>
  );
}
