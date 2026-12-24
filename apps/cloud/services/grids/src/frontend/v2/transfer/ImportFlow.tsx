import { replaceUrl, swapPage } from "@k2b/ssr/nav";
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
// a code this page does not know (a newer server's) says the general words and may run again; only the table's own
// entries count, so a name every object inherits ("constructor") is no code either
const failureOf = (code: TransferErrorCode | null): ImportReason => (code && Object.hasOwn(FAILURES, code) ? FAILURES[code] : "failed");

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
 * running import; a finished one keeps its base, with the name the person gave it. The address keeps the import (`?import=<id>`, with a changed name), so a reload shows it again;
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
  // the page that held the flow is gone: nothing that still answers writes its state or starts more work
  let disposed = false;
  // a start or a retry until its outcome is known (for a retry: its answer, or else a read of the transfer): closing
  // waits for it to stop what the server accepted, and the actions that would contradict it wait too
  const [attempting, setAttempting] = createSignal(false);
  let answer: Promise<Transfer | undefined> | undefined;
  const attempt = <T,>(work: Promise<T>, accepted: (outcome: T) => Transfer | undefined) => {
    const settled = work.then(accepted, () => undefined);
    answer = settled;
    setAttempting(true);
    void settled.then(() => {
      if (answer !== settled || disposed) return;
      answer = undefined;
      setAttempting(false);
    });
    return work;
  };
  // the transfer a retry was sent for without a sure answer (none came, or a server failure) and not read since: the
  // server may have started it again. Closing reads it before it decides, and no other file starts until a read or a
  // cancel settles it.
  const [doubt, setDoubt] = createSignal<string>();
  let key = crypto.randomUUID();
  // each upload or reading of progress belongs to one run; a new file, a retry, closing or leaving the page ends the
  // run before, and everything that answers later checks its run before it writes or goes on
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
    disposed = true;
    end();
    picking += 1;
  });

  type Outcome = { transfer?: Transfer; lost?: ImportReason };
  // what the server holds for `id`; a read settles a doubt about it
  const reread = async (id: string): Promise<Outcome> => {
    try {
      const read = await importApi.read(id);
      if (!disposed && doubt() === id) setDoubt(undefined);
      return { transfer: read };
    } catch (error) {
      const lost = unreachable(statusOf(error));
      if (lost && !disposed && doubt() === id) setDoubt(undefined);
      return { lost };
    }
  };
  // a retry until its outcome is known: the server's answer, or else what a read finds; without either it stays in doubt
  const retried = async (id: string): Promise<Outcome> => {
    try {
      return { transfer: await importApi.retry(id) };
    } catch (error) {
      const status = statusOf(error);
      const lost = unreachable(status);
      if (lost) return { lost };
      if ((status === 0 || status >= 500) && !disposed) setDoubt(id);
      return reread(id);
    }
  };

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
      else if (sending)
        current = await attempt(importApi.start(key, begun, { name: sending.name, bytes: sending.size }), (started) => started);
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
    // a start or retry still settles, or a retry is in doubt: no other file starts beside its transfer
    if (attempting() || doubt()) return;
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
    if (attempting()) return;
    const current = transfer();
    const unsure = doubt();
    setSaid(undefined);
    setStop(undefined);
    if (!unsure && (!current || current.status === "uploading" || live(current))) return void send();
    if (!current) return;
    // a retry in doubt is read first; a failed or stopped import runs again from its last checkpoint
    end();
    const mine = run;
    const outcome = await attempt(unsure ? reread(unsure) : retried(current.id), (settled) => settled.transfer);
    if (mine !== run) return;
    if (outcome.lost) return void setStop(outcome.lost);
    // no answer and no read: the retry stays in doubt, and "Erneut versuchen" reads it again
    if (!outcome.transfer) return void setSaid(t().retryFailed);
    setTransfer(outcome.transfer);
    if (outcome.transfer.status === "failed" || outcome.transfer.status === "cancelled") setSaid(t().retryFailed);
    else follow(mine, outcome.transfer);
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
    if (transfer()?.status === "ready" && !stop()) {
      // said means Grids could not change the name a moment ago: closing then leaves it, so the dialog holds nobody
      if (!said() && name().trim() && !(await rename())) return;
      return void setOpen(false);
    }
    end();
    picking += 1;
    // leaving the page or another run ends this close: nothing after an await writes or starts work then
    const mine = run;
    setBusy(true);
    setSaid(undefined);
    const accepted = await answer;
    if (mine !== run) return;
    if (accepted) setTransfer(accepted);
    let current = accepted ?? transfer();
    // a retry without a sure answer may have started its transfer again: read that one before deciding
    const unsure = doubt();
    if (unsure) {
      const outcome = await reread(unsure);
      if (mine !== run) return;
      if (outcome.transfer) setTransfer(outcome.transfer);
      else if (!outcome.lost) {
        setBusy(false);
        return void setSaid(t().cancelFailed);
      }
      current = outcome.transfer;
    }
    if (current && live(current)) {
      let now: Transfer | undefined;
      let reachable = true;
      try {
        now = await importApi.cancel(current.id);
      } catch {
        if (mine !== run) return;
        // the job may have ended before the cancel (409), or its answer was lost
        try {
          now = await importApi.read(current.id);
        } catch (error) {
          reachable = !unreachable(statusOf(error));
        }
      }
      if (mine !== run) return;
      if (now) setTransfer(now);
      if (reachable && (!now || live(now) || now.status === "ready")) {
        setBusy(false);
        if (!now) return void setSaid(t().cancelFailed);
        setStop(undefined);
        if (now.status === "ready") return;
        setSaid(t().cancelFailed);
        if (now.status === "uploading") setStop(file() ? "connection" : "refile");
        else void watch(mine);
        return;
      }
    }
    setBusy(false);
    setOpen(false);
  };

  /** Gives the finished base the name in the field when it is another; false when Grids could not, which the dialog says. */
  const rename = async (): Promise<boolean> => {
    const base = transfer()?.baseId;
    const wanted = name().trim();
    if (!base || wanted === begun) return true;
    setBusy(true);
    setSaid(undefined);
    try {
      await basesApi.rename(base, wanted, { failed: t().renameFailed, needsManage: t().renameFailed });
      begun = wanted;
      return !disposed;
    } catch {
      if (!disposed) setSaid(t().renameFailed);
      return false;
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  const openBase = async () => {
    const current = transfer();
    if (current?.status !== "ready" || !current.baseId) return;
    if (!name().trim()) return setNameError(t().nameMissing);
    if (await rename()) void swapPage(v2Paths.base(current.baseId));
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
      if (next !== `${location.pathname}${location.search}${location.hash}`) replaceUrl(next);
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
            // another name is another try
            if (transfer()?.status === "ready") setSaid(undefined);
          }}
          nameError={nameError()}
          open={open()}
          onOpenChange={(next) => (next ? setOpen(true) : void close())}
          onOpen={() => void openBase()}
          onOtherFile={() => void choose()}
          onRetry={() => void retry()}
          status={said() ? <Text tone="bad">{said()}</Text> : undefined}
          busy={busy()}
          pending={attempting() || doubt() !== undefined}
          retrying={attempting()}
        />
      )}
    </Show>
  );
  return { choose, view };
}
