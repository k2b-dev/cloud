import { showFileDialog } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import { Text } from "@k2b/ui/v2";
import { createEffect, createSignal, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { TRANSFER_CHUNK_BYTES, type Transfer } from "../../../v2/transfer-contracts";
import { basesApi } from "../bases/api";
import { v2Paths } from "../paths";
import ImportDialog from "./ImportDialog";
import { importApi, TransferCallFailed } from "./import-api";
import { transferMessages } from "./messages";
import type { ImportCheck, ImportJob, ImportReason } from "./transfer-model";

/** What the address asks for (`?import=<id>&name=…`), read by the server page: the import and a name typed for it. */
export type ImportAsked = { transfer: Transfer; name?: string };

/** The files the file picker offers: an exported base is a SQLite file. */
export const IMPORT_ACCEPT = ".sqlite,.sqlite3,.db,application/vnd.sqlite3,application/x-sqlite3";
/** How often an open dialog reads the progress of the checks; the job reports at most this often worth seeing. */
const POLL_MS = 1_000;

type Words = ReturnType<typeof transferMessages.resolve>["t"];

/** The name a file suggests for its base: "werkstatt-2026-11-30.sqlite" becomes "Werkstatt (Kopie)". */
export const suggestedName = (fileName: string, t: Words) => {
  const stem = fileName
    .replace(/\.(sqlite3?|db)$/i, "")
    .replace(/[-_ ]?\d{4}-\d{2}-\d{2}$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return t.copyOf({ name: stem ? stem.charAt(0).toLocaleUpperCase() + stem.slice(1) : t.importedBase }).slice(0, 200);
};

/** Why a failed import failed, from the job's stable code; a code Grids does not know says the general words. */
const failureOf = (code: string | null): ImportReason => {
  if (code === "foreign_triggers") return "changed-outside";
  if (code === "import") return "not-a-base";
  if (code === "artifact_expired" || code === "artifact_missing") return "gone";
  return "failed";
};

/** A check as the job reports it, as the dialog says it; the numbers come with the contract's extension. */
const checkOf = (check: Transfer["checks"][number]): ImportCheck => {
  switch (check.code) {
    case "foreign-triggers":
      return { code: "foreign-triggers", state: "failed" };
    default:
      return { code: check.code, state: check.state };
  }
};

const live = (transfer: Transfer | undefined) =>
  transfer !== undefined && (transfer.status === "uploading" || transfer.status === "queued" || transfer.status === "running");

const aborted = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/**
 * A new base from a file: `choose` opens the file picker (from a press, as browsers ask), and `view` is the dialog
 * that follows the import. The file goes up in 1 MiB parts while the dialog shows how far; then the job checks it and
 * the dialog reads its checks every second until the base is ready. The name can change meanwhile: \"Base öffnen\"
 * renames the base, when it differs from the name the import began with, and opens it. Closing the dialog stops a
 * running import. The address keeps the import (`?import=<id>`, with a changed name), so a reload shows it again;
 * an upload a reload stopped goes on once the person chooses the same file again.
 */
export function createImportFlow(asked?: ImportAsked): { choose: () => Promise<void>; view: () => JSX.Element } {
  const locale = useLocale();
  const t = () => transferMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal(asked !== undefined);
  const [file, setFile] = createSignal<File>();
  const [transfer, setTransfer] = createSignal(asked?.transfer);
  // why the import stopped or waits on this side: a start the server refused, or an upload that waits
  const [stop, setStop] = createSignal<ImportReason | undefined>(asked?.transfer.status === "uploading" ? "refile" : undefined);
  // the name the import began with: the file's suggestion, so a reload knows it again
  let begun = asked ? suggestedName(asked.transfer.fileName, t()) : "";
  const [name, setName] = createSignal(asked?.name ?? begun);
  const [nameError, setNameError] = createSignal<string>();
  const [said, setSaid] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  let key = crypto.randomUUID();
  // each upload or reading of progress belongs to one run; a new file, a retry or closing ends the run before
  let run = 0;
  let upload: AbortController | undefined;
  const end = () => {
    run += 1;
    upload?.abort();
  };
  onCleanup(end);

  const watch = async (mine: number) => {
    while (mine === run) {
      const current = transfer();
      if (!current || (current.status !== "queued" && current.status !== "running")) return;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (mine !== run) return;
      try {
        const read = await importApi.read(current.id);
        if (mine === run) setTransfer(read);
      } catch {
        if (mine === run) setStop("connection");
        return;
      }
    }
  };

  // sends the parts the server does not have yet, finishes the upload and follows the checks
  const send = async () => {
    end();
    const mine = run;
    const sending = file();
    upload = new AbortController();
    const signal = upload.signal;
    try {
      let current = transfer();
      if (current) current = await importApi.read(current.id);
      else if (sending) current = await importApi.start(key, begun, { name: sending.name, bytes: sending.size });
      else return;
      if (mine !== run) return;
      setTransfer(current);
      // a run sends each part of the file at most once; a server that does not count what it got stops the upload
      let parts = sending ? Math.ceil(sending.size / TRANSFER_CHUNK_BYTES) : 0;
      while (current.status === "uploading" && sending && current.bytes < (current.expectedBytes ?? sending.size)) {
        const from = current.nextPart * TRANSFER_CHUNK_BYTES;
        if (parts-- <= 0 || from >= sending.size) throw new TransferCallFailed(0);
        current = await importApi.chunk(current.id, current.nextPart, sending.slice(from, from + TRANSFER_CHUNK_BYTES), signal);
        if (mine !== run) return;
        setTransfer(current);
      }
      if (current.status === "uploading" && sending) {
        current = await importApi.finish(current.id);
        if (mine !== run) return;
        setTransfer(current);
      }
      void watch(mine);
    } catch (error) {
      if (mine !== run || aborted(error)) return;
      const status = error instanceof TransferCallFailed ? error.status : 0;
      // nothing started yet: the server said why, or the start may work again; else the upload waits to go on
      if (!transfer()) setStop(status === 413 ? "too-large" : status === 429 ? "busy" : "failed");
      else setStop("connection");
    }
  };

  const begin = (picked: File) => {
    end();
    key = crypto.randomUUID();
    begun = suggestedName(picked.name, t());
    setFile(picked);
    setTransfer(undefined);
    setStop(undefined);
    setSaid(undefined);
    setNameError(undefined);
    setName(begun);
    setOpen(true);
    void send();
  };

  const choose = async () => {
    let picked: File;
    try {
      picked = await showFileDialog({ accept: IMPORT_ACCEPT });
    } catch {
      // the person closed the picker
      return;
    }
    const waiting = transfer();
    // after a reload the upload waits for its file: the same name and size go on where it stopped
    if (open() && waiting?.status === "uploading" && !file()) {
      if (picked.name !== waiting.fileName || picked.size !== waiting.expectedBytes) return void setStop("wrong-file");
      setFile(picked);
      setStop(undefined);
      return void send();
    }
    begin(picked);
  };

  const retry = async () => {
    const current = transfer();
    setSaid(undefined);
    setStop(undefined);
    if (!current || current.status === "uploading" || live(current)) return void send();
    // a failed import runs again from its last checkpoint
    end();
    const mine = run;
    try {
      const again = await importApi.retry(current.id);
      if (mine !== run) return;
      setTransfer(again);
      void watch(mine);
    } catch {
      if (mine === run) setSaid(t().retryFailed);
    }
  };

  const close = async () => {
    const current = transfer();
    if (live(current) && current) {
      end();
      setBusy(true);
      setSaid(undefined);
      try {
        await importApi.cancel(current.id);
      } catch {
        // the import may still run: the dialog stays, says so, and closing tries again
        setBusy(false);
        setSaid(t().cancelFailed);
        return;
      }
      setBusy(false);
    }
    end();
    setOpen(false);
  };

  const openBase = async () => {
    const current = transfer();
    if (current?.status !== "ready" || !current.baseId) return;
    const wanted = name().trim();
    if (!wanted) return setNameError(t().nameMissing);
    if (wanted !== begun) {
      setBusy(true);
      setSaid(undefined);
      try {
        await basesApi.rename(current.baseId, wanted, { failed: t().renameFailed, needsManage: t().renameFailed });
      } catch {
        setBusy(false);
        return setSaid(t().renameFailed);
      }
    }
    location.assign(v2Paths.base(current.baseId));
  };

  // the address keeps the open import and a changed name; closed, it no longer asks for them
  createEffect(
    on([open, () => transfer()?.id, name], ([shown, id, typed]) => {
      const url = new URL(location.href);
      if (!shown && !url.searchParams.has("import")) return;
      if (shown && id) url.searchParams.set("import", id);
      else url.searchParams.delete("import");
      if (shown && id && typed !== begun) url.searchParams.set("name", typed);
      else url.searchParams.delete("name");
      const next = `${url.pathname}${url.search}${url.hash}`;
      if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, "", next);
    }),
  );
  // an import the address brought back that runs: follow its checks
  onMount(() => {
    if (asked && (asked.transfer.status === "queued" || asked.transfer.status === "running")) void watch(run);
  });

  const job = (): ImportJob | undefined => {
    const current = transfer();
    const picked = file();
    const info = picked
      ? { name: picked.name, bytes: picked.size }
      : current && { name: current.fileName, bytes: current.expectedBytes ?? current.bytes };
    if (!info) return undefined;
    const reason = stop();
    const status: ImportJob["status"] =
      reason === "connection" || reason === "refile" || reason === "wrong-file"
        ? "paused"
        : reason
          ? "failed"
          : current?.status === "ready" && current.baseId
            ? "ready"
            : current?.status === "failed" || current?.status === "cancelled" || current?.status === "expired"
              ? "failed"
              : "running";
    const failure =
      reason ??
      (current?.status === "expired"
        ? "gone"
        : current?.status === "failed"
          ? failureOf(current.error)
          : current?.status === "cancelled"
            ? "failed"
            : undefined);
    const uploaded = current !== undefined && current.status !== "uploading";
    const upload: ImportCheck = {
      code: "upload",
      state: uploaded ? "done" : status === "failed" ? "failed" : "running",
      sent: current?.bytes ?? 0,
      total: info.bytes,
    };
    return {
      file: info,
      status,
      checks: [upload, ...(current?.checks ?? []).map(checkOf)],
      reason: status === "running" || status === "ready" ? undefined : failure,
    };
  };

  const view = () => (
    <Show when={job()}>
      {(shown) => (
        <ImportDialog
          job={shown()}
          name={name()}
          onNameChange={(typed) => {
            setName(typed);
            setNameError(undefined);
          }}
          nameError={nameError()}
          open={open()}
          onOpenChange={(next) => (next ? setOpen(true) : void close())}
          onOpen={() => void openBase()}
          onOtherFile={() => void choose()}
          onRetry={() => void retry()}
          status={said() ? <Text tone="bad">{said()}</Text> : undefined}
          busy={busy()}
        />
      )}
    </Show>
  );
  return { choose, view };
}
