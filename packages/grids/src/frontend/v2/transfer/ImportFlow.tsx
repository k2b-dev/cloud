import { showFileDialog } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import { Text } from "@k2b/ui/v2";
import { createEffect, createSignal, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { TRANSFER_CHUNK_BYTES, type Transfer, type TransferErrorCode } from "../../../v2/transfer-contracts";
import { basesApi } from "../bases/api";
import { v2Paths } from "../paths";
import ImportDialog from "./ImportDialog";
import { importApi, TransferCallFailed } from "./import-api";
import { transferMessages } from "./messages";
import type { ImportCheck, ImportJob, ImportReason } from "./transfer-model";

/**
 * What the address asks for (`?import=<id>&name=…&file=…`), read by the server page: the import, a name typed for it,
 * and the fingerprint of the file it began with.
 */
export type ImportAsked = { transfer: Transfer; name?: string; file?: string };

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

/**
 * Why a failed import failed, for every stable error code of the transfers API: a new code does not compile until it
 * has its reason. Failures of Grids itself (storage, the worker, the rebuild) may work again; failures of the file
 * need another one.
 */
const FAILURES: Record<TransferErrorCode, ImportReason> = {
  import: "not-a-base",
  schema: "not-a-base",
  foreign_triggers: "changed-outside",
  sum_mismatch: "sum-mismatch",
  upload_incomplete: "incomplete",
  too_large: "too-large",
  import_too_large: "too-large",
  access_revoked: "denied",
  not_found: "gone",
  source_deleted: "gone",
  artifact_missing: "gone",
  artifact_expired: "gone",
  unavailable: "unavailable",
  rsql_unavailable: "unavailable",
  rsql_timeout: "unavailable",
  queue_unavailable: "unavailable",
  claim_lost: "interrupted",
  stalled: "interrupted",
  worker_stopped: "interrupted",
  rebuild_killed: "interrupted",
  rebuild_timeout: "rebuild",
  import_cleanup_pending: "rebuild",
  fts_residue: "rebuild",
  fts_protection_unavailable: "rebuild",
  export: "failed",
  transfer_failed: "failed",
};
const failureOf = (code: TransferErrorCode | null): ImportReason => (code ? FAILURES[code] : "failed");

/** How much of the file each of its three samples reads for its fingerprint. */
const SAMPLE_BYTES = 64 * 1024;

/**
 * A file's fingerprint from bounded reads: a hash of its size and its first, middle and last 64 KiB. After a reload
 * the upload goes on only with a file of the same fingerprint, so a file changed under the same name and size is
 * not appended to the parts of the one before it.
 */
const fingerprint = async (file: Blob) => {
  const from = [0, Math.max(0, Math.floor(file.size / 2) - SAMPLE_BYTES / 2), Math.max(0, file.size - SAMPLE_BYTES)];
  const samples = await Promise.all(from.map((start) => file.slice(start, start + SAMPLE_BYTES).arrayBuffer()));
  const digest = await crypto.subtle.digest("SHA-256", await new Blob([String(file.size), ...samples]).arrayBuffer());
  return [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

const statusOf = (error: unknown) => (error instanceof TransferCallFailed ? error.status : 0);

/**
 * A transfer this person can no longer reach ends the import: it is gone (404) or no longer theirs to change (403).
 * Anything else, no answer or a server failure, may work again.
 */
const unreachable = (status: number): ImportReason | undefined => (status === 404 ? "gone" : status === 403 ? "denied" : undefined);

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
  // the fingerprint of the file the import began with, so the address keeps it for a reload
  let print = asked?.file;
  const [name, setName] = createSignal(asked?.name ?? begun);
  const [nameError, setNameError] = createSignal<string>();
  const [said, setSaid] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  // a start or a retry that waits for its answer: closing waits for it to stop what the server accepted, and the
  // actions that would contradict it wait too
  const [pending, setPending] = createSignal(false);
  let answer: Promise<Transfer | undefined> | undefined;
  // the transfer a retry was sent for without a sure answer (none came, or a server failure): the server may have
  // started it again, so closing reads it before it decides, and only a read or a cancel settles it
  let doubt: string | undefined;
  const settle = (call: Promise<Transfer>, id?: string) => {
    const settled = call.then(
      (accepted) => accepted,
      (error: unknown) => {
        const status = statusOf(error);
        if (id !== undefined && (status === 0 || status >= 500)) doubt = id;
        return undefined;
      },
    );
    answer = settled;
    setPending(true);
    void settled.then(() => {
      if (answer !== settled) return;
      answer = undefined;
      setPending(false);
    });
    return call;
  };
  let key = crypto.randomUUID();
  // each upload or reading of progress belongs to one run; a new file, a retry or closing ends the run before
  let run = 0;
  let upload: AbortController | undefined;
  const end = () => {
    run += 1;
    upload?.abort();
  };
  // each choice of a file belongs to one picking: a later choice, closing or leaving the page drops what an earlier
  // one still reads (the picker, the fingerprint)
  let picking = 0;
  onCleanup(() => {
    end();
    picking += 1;
  });

  const watch = async (mine: number) => {
    while (mine === run) {
      const current = transfer();
      if (!current || (current.status !== "queued" && current.status !== "running")) return;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (mine !== run) return;
      try {
        const read = await importApi.read(current.id);
        if (mine === run) setTransfer(read);
      } catch (error) {
        if (mine === run) setStop(unreachable(statusOf(error)) ?? "connection");
        return;
      }
    }
  };

  // what the server holds after a call it refused as out of turn (409): an upload goes on from there, a job is followed
  const reconcile = async (mine: number, id: string) => {
    try {
      const read = await importApi.read(id);
      if (mine !== run) return;
      setTransfer(read);
      if (read.status === "uploading") setStop(file() ? "connection" : "refile");
      else void watch(mine);
    } catch (error) {
      if (mine === run) setStop(unreachable(statusOf(error)) ?? "connection");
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
      else if (sending) current = await settle(importApi.start(key, begun, { name: sending.name, bytes: sending.size }));
      else return;
      // closed meanwhile: closing takes the started transfer from the answer and stops it
      if (mine !== run) return;
      setTransfer(current);
      while (current.status === "uploading" && sending && current.bytes < (current.expectedBytes ?? sending.size)) {
        const part = current.nextPart;
        const from = part * TRANSFER_CHUNK_BYTES;
        if (from >= sending.size) throw new TransferCallFailed(0);
        current = await importApi.chunk(current.id, part, sending.slice(from, from + TRANSFER_CHUNK_BYTES), signal);
        if (mine !== run) return;
        setTransfer(current);
        // each part goes up once in a run: an answer that does not count it past this part stops the upload
        if (current.status === "uploading" && current.nextPart <= part) throw new TransferCallFailed(0);
      }
      if (current.status === "uploading" && sending) {
        current = await importApi.finish(current.id);
        if (mine !== run) return;
        setTransfer(current);
      }
      void watch(mine);
    } catch (error) {
      if (mine !== run || aborted(error)) return;
      const status = statusOf(error);
      const current = transfer();
      // nothing started yet: the server said why, or the start may work again
      if (!current) return void setStop(status === 413 ? "too-large" : status === 429 ? "busy" : status === 403 ? "denied" : "failed");
      // the transfer moved on without this run (stopped, expired, uploaded meanwhile): follow what the server holds
      if (status === 409) return void reconcile(mine, current.id);
      // a transfer out of reach ends the import; anything else lets the upload wait to go on
      setStop(unreachable(status) ?? "connection");
    }
  };

  const begin = (picked: File, printed: string | undefined) => {
    end();
    key = crypto.randomUUID();
    begun = suggestedName(picked.name, t());
    print = printed;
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
    const mine = ++picking;
    let picked: File;
    try {
      picked = await showFileDialog({ accept: IMPORT_ACCEPT });
    } catch {
      // the person closed the picker
      return;
    }
    if (mine !== picking) return;
    // a file that cannot be read has no fingerprint: it starts, but no upload of another file goes on with it
    const printed = await fingerprint(picked).catch(() => undefined);
    if (mine !== picking) return;
    const waiting = transfer();
    // after a reload the upload waits for its file: the same name, size and content go on where it stopped
    if (open() && waiting?.status === "uploading" && !file()) {
      if (picked.name !== waiting.fileName || picked.size !== waiting.expectedBytes || !printed || printed !== print)
        return void setStop("wrong-file");
      setFile(picked);
      setStop(undefined);
      return void send();
    }
    begin(picked, printed);
  };

  const retry = async () => {
    if (pending()) return;
    const current = transfer();
    setSaid(undefined);
    setStop(undefined);
    if (!current || current.status === "uploading" || live(current)) return void send();
    // a failed or stopped import runs again from its last checkpoint
    end();
    const mine = run;
    try {
      const again = await settle(importApi.retry(current.id), current.id);
      if (mine !== run) return;
      setTransfer(again);
      follow(mine, again);
    } catch (error) {
      if (mine !== run) return;
      const lost = unreachable(statusOf(error));
      if (lost) return void setStop(lost);
      // refused as out of turn, or no sure answer: what the server holds now decides
      try {
        const read = await importApi.read(current.id);
        if (mine !== run) return;
        doubt = undefined;
        setTransfer(read);
        if (read.status === "failed" || read.status === "cancelled") setSaid(t().retryFailed);
        else follow(mine, read);
      } catch (readError) {
        if (mine !== run) return;
        const gone = unreachable(statusOf(readError));
        if (gone) setStop(gone);
        else setSaid(t().retryFailed);
      }
    }
  };

  // an import that runs again: a stopped upload goes on with its file, or waits for it; a job is followed
  const follow = (mine: number, current: Transfer) => {
    if (current.status !== "uploading") return void watch(mine);
    if (file()) void send();
    else setStop("refile");
  };

  /**
   * Stops what runs: a start or retry that waits is answered first, so the transfer the server accepted is stopped
   * too. A cancel that fails reads what the server holds: an import that ended meanwhile, or that this person can no
   * longer reach, counts as stopped; one that became ready shows that; one that still runs keeps the dialog, says so,
   * and is followed again.
   */
  const close = async () => {
    end();
    picking += 1;
    setBusy(true);
    setSaid(undefined);
    const accepted = await answer;
    if (accepted) setTransfer(accepted);
    let current = accepted ?? transfer();
    // a retry without a sure answer may have started the job again: read it before deciding
    if (!accepted && doubt) {
      try {
        current = await importApi.read(doubt);
        doubt = undefined;
        setTransfer(current);
      } catch (error) {
        if (!unreachable(statusOf(error))) {
          setBusy(false);
          return void setSaid(t().cancelFailed);
        }
        doubt = undefined;
        current = undefined;
      }
    }
    if (current && live(current)) {
      let now: Transfer | undefined;
      let reachable = true;
      try {
        now = await importApi.cancel(current.id);
      } catch {
        // the job may have ended before the cancel (409), or its answer was lost
        try {
          now = await importApi.read(current.id);
        } catch (error) {
          reachable = !unreachable(statusOf(error));
        }
      }
      if (now) setTransfer(now);
      if (reachable && (!now || live(now) || now.status === "ready")) {
        setBusy(false);
        if (!now) return void setSaid(t().cancelFailed);
        setStop(undefined);
        if (now.status === "ready") return;
        setSaid(t().cancelFailed);
        if (now.status === "uploading") setStop(file() ? "connection" : "refile");
        else void watch(run);
        return;
      }
    }
    setBusy(false);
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
      if (shown && id && print) url.searchParams.set("file", print);
      else url.searchParams.delete("file");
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
      // the job reports its checks as the dialog says them, with their numbers
      checks: [upload, ...(current?.checks ?? [])],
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
          pending={pending()}
        />
      )}
    </Show>
  );
  return { choose, view };
}
