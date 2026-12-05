import { SaveFilesButton } from "@k2b/cloud/browser/files";
import { timed } from "@k2b/stdlib/solid";
import { Button, Notice, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { TRANSFER_EXPORT_MS, type Transfer } from "../../../v2/transfer-contracts";
import ExportDialog from "./ExportDialog";
import { ExportFailure, exportApi } from "./export-api";
import { transferMessages } from "./messages";
import type { ExportBase } from "./transfer-model";

/** One intent survives uncertain responses and closing the dialog; only an expired artifact starts a new intent. */
export default function ExportTransferDialog(props: {
  baseId: string;
  base: ExportBase;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const locale = useLocale();
  const t = () => transferMessages.resolve([locale()]).t;
  const [job, setJob] = createSignal<Transfer>();
  const [busy, setBusy] = createSignal(false);
  const [issue, setIssue] = createSignal<"failed" | "access" | "budget" | "waiting">();
  let key: string | undefined;
  let request: AbortController | undefined;
  let through = 0;
  // At most one read every two seconds, for the snapshot timeout. A slow job can be checked again explicitly.
  const polling = timed.interval(
    () => {
      if (Date.now() >= through) {
        stop();
        setIssue("waiting");
      } else if (!busy()) void run(false);
    },
    2000,
    { autoStart: false, executeImmediately: false },
  );
  const stop = () => {
    polling.stop();
    request?.abort();
    request = undefined;
    setBusy(false);
    if (job()?.status === "queued" || job()?.status === "running") setIssue("waiting");
  };
  onCleanup(stop);
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) stop();
      },
    ),
  );
  const run = async (explicit: boolean) => {
    if (busy()) return;
    if (explicit) {
      through = Date.now() + TRANSFER_EXPORT_MS;
      polling.start();
    }
    setBusy(true);
    setIssue(undefined);
    const controller = new AbortController();
    request = controller;
    try {
      const current = job();
      let next: Transfer;
      if (!current || current.status === "expired") {
        if (!key || current?.status === "expired") key = crypto.randomUUID();
        next = await exportApi.start(props.baseId, key, controller.signal);
      } else if (explicit && (current.status === "failed" || current.status === "cancelled")) {
        next = await exportApi.retry(current.id, controller.signal);
      } else next = await exportApi.read(current.id, controller.signal);
      if (controller.signal.aborted) return;
      setJob(next);
      if (next.status === "queued" || next.status === "running") polling.start();
      else {
        polling.stop();
        if (next.status !== "ready") setIssue(next.error === "access_revoked" ? "access" : "failed");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      polling.stop();
      setIssue(
        error instanceof ExportFailure && [403, 404].includes(error.status)
          ? "access"
          : error instanceof ExportFailure && [413, 429].includes(error.status)
            ? "budget"
            : "failed",
      );
    } finally {
      if (request === controller) {
        request = undefined;
        setBusy(false);
      }
    }
  };
  const ready = () => job()?.status === "ready";
  const running = () => !issue() && (busy() || job()?.status === "queued" || job()?.status === "running");
  const description = () =>
    issue() === "access"
      ? t().exportAccess
      : issue() === "budget"
        ? t().exportBusy
        : issue() === "waiting"
          ? t().exportWaiting
          : issue()
            ? t().exportFailed
            : ready()
              ? t().ready
              : t().preparing;
  return (
    <ExportDialog
      base={{ ...props.base, ...(ready() ? { fileName: job()!.fileName, bytes: job()!.bytes } : {}) }}
      open={props.open}
      onOpenChange={props.onOpenChange}
      status={
        <Show when={job() || issue() || busy()}>
          <Notice tone={issue() ? "warn" : "note"}>{description()}</Notice>
        </Show>
      }
      action={
        <Show
          when={ready()}
          fallback={
            <Button variant="primary" icon="download" disabled={running()} onClick={() => void run(true)}>
              {running()
                ? t().preparing
                : issue() === "waiting" || (!running() && job()?.status === "running")
                  ? t().checkProgress
                  : issue()
                    ? t().retry
                    : t().download}
            </Button>
          }
        >
          <Button variant="primary" icon="download" href={exportApi.download(job()!.id)} download={job()!.fileName}>
            {t().download}
          </Button>
          <SaveFilesButton
            files={() => [
              { name: job()!.fileName, content: exportApi.download(job()!.id), mediaType: "application/vnd.sqlite3", size: job()!.bytes },
            ]}
          />
        </Show>
      }
    />
  );
}
