import { downloadArchive } from "@k2b/filegate/utils";
import { confirm, useToast } from "@k2b/ui/v2";
import { createSignal, type JSX, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, FileEntry } from "../../contracts";
import { useBrowserMessages } from "../browser-messages";
import { apiFailure, contentLease } from "../file-preview";
import { useFilesMessages } from "../messages";
import { openPdfExtractDialog, openPdfMergeDialog, type PdfOperationRequest, runPdfOperation } from "../pdf-actions";
import { entrySign } from "../v2/entry-sign";
import { useFolderActionMessages } from "./folder-action-messages";
import { type Destination, DestinationDialog, ShareDialog } from "./folder-dialogs";

/** The storage and folder whose things the deeds act on, and the storages a move or copy may lead to. */
export type ActionPlace = { baseId: string; path: string; bases: readonly BaseSummary[]; name: string };

type Outcome = { path: string; ok: boolean; error?: string };
/** One request takes at most this many paths, as the batch routes do. */
const BATCH = 100;

/** Paths without those that lie below another one of them: a folder carries its things along. */
export const topPaths = (paths: readonly string[]) =>
  [...new Set(paths)].filter((path) => !paths.some((parent) => parent !== path && path.startsWith(`${parent}/`)));

/** A PDF by its name, as the PDF deeds take it. */
export const isPdf = (entry: FileEntry) => !entry.directory && /\.pdf$/i.test(entry.name);

/**
 * What a folder does with one or several of its things (cloud-dev/files-v2-mockup v4, images 04–08): download them
 * (one file as it is, anything else as a ZIP), move or copy them elsewhere, share them by a public link, take a folder
 * as an upload inbox, move them to the trash, and merge PDFs or take pages out of them. Each deed says how it went in
 * a toast, the list loads again (`onChanged`), and what failed stays chosen (`onFailed`) so it can be tried again.
 */
export function createFolderActions(
  place: () => ActionPlace,
  hooks: { onChanged: () => void; onFailed?: (paths: readonly string[]) => void },
) {
  const a = useFolderActionMessages();
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const toast = useToast();

  const what = (items: readonly FileEntry[]) => (items.length === 1 ? a().quoted(items[0]!.name) : a().entries(items.length));
  const markOf = (items: readonly FileEntry[]) => {
    const sign = entrySign(items.length === 1 ? items[0]! : { name: "", directory: items.every((item) => item.directory) });
    return { icon: sign.icon, color: sign.color };
  };

  /** Runs a deed over the paths in batches; a batch that failed counts each of its paths as failed. */
  const batches = async (paths: readonly string[], send: (batch: string[]) => Promise<Outcome[]>) => {
    const outcomes: Outcome[] = [];
    for (let index = 0; index < paths.length; index += BATCH) {
      const batch = paths.slice(index, index + BATCH);
      outcomes.push(
        ...(await send(batch).catch((error: unknown) =>
          batch.map((path) => ({ path, ok: false, error: error instanceof Error ? error.message : t().unavailable })),
        )),
      );
    }
    return outcomes;
  };
  const report = (outcomes: readonly Outcome[], done: (count: number) => string, retry: () => unknown) => {
    const failed = outcomes.filter((outcome) => !outcome.ok);
    const worked = outcomes.length - failed.length;
    if (worked) toast(done(worked), { status: "ok" });
    if (failed.length) {
      toast(a().partFailed({ failed: failed.length, name: failed[0]!.path.split("/").at(-1) ?? failed[0]!.path }), {
        status: "bad",
        title: failed[0]!.error,
        retry,
      });
      hooks.onFailed?.(failed.map((outcome) => outcome.path));
    }
    hooks.onChanged();
  };

  const download = async (items: readonly FileEntry[], zip = false) => {
    const { baseId } = place();
    try {
      if (items.length === 1 && !items[0]!.directory && !zip) {
        const lease = await contentLease(baseId, items[0]!.path, new AbortController().signal, t().downloadFailed, "download");
        const link = document.createElement("a");
        link.href = lease.url;
        link.download = items[0]!.name;
        link.rel = "noreferrer";
        document.body.append(link);
        link.click();
        link.remove();
        return;
      }
      const response = await apiClient.bases[":baseId"].archive.$post({
        param: { baseId },
        json: { paths: topPaths(items.map((item) => item.path)) },
      });
      if (!response.ok) await apiFailure(response, t().downloadFailed);
      downloadArchive(await response.json());
    } catch {
      toast(a().downloadFailed, { status: "bad", retry: () => download(items, zip) });
    }
  };

  // ── move and copy (image 08): the dialog asks where; within the storage a move, into another a copy ──
  const [relocating, setRelocating] = createSignal<{ items: readonly FileEntry[]; copyOnly: boolean } | null>(null);
  const relocate = async (items: readonly FileEntry[], destination: Destination) => {
    const { baseId } = place();
    const outcomes = await batches(topPaths(items.map((item) => item.path)), async (paths) => {
      const response = destination.copy
        ? await apiClient.bases[":baseId"].copy.$post({
            param: { baseId },
            json: { paths, targetBaseId: destination.baseId, folder: destination.folder },
          })
        : await apiClient.bases[":baseId"].move.$post({ param: { baseId }, json: { paths, folder: destination.folder } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      return (await response.json()).results;
    });
    report(outcomes, destination.copy ? a().copied : a().moved, () =>
      relocate(
        items.filter((item) => outcomes.some((outcome) => outcome.path === item.path && !outcome.ok)),
        destination,
      ),
    );
  };

  // ── share (image 07): a public link to things, or a folder as an upload inbox ──
  const [sharing, setSharing] = createSignal<{ items: readonly FileEntry[]; kind: "download" | "inbox" } | null>(null);

  const trash = async (items: readonly FileEntry[]) => {
    // Escape answers "no": the things stay
    const sure = await confirm({
      title: b().moveTrashTitle,
      description: b().moveTrashQuestion({ n: items.length, name: items[0]?.name ?? "" }),
      confirm: b().trashSelection,
      cancel: b().cancel,
      danger: true,
    });
    if (!sure) return;
    const { baseId } = place();
    const run = async (chosen: readonly FileEntry[]) => {
      const outcomes = await batches(topPaths(chosen.map((item) => item.path)), async (paths) => {
        const response = await apiClient.bases[":baseId"].delete.$post({ param: { baseId }, json: { paths } });
        if (!response.ok) await apiFailure(response, t().unavailable);
        return (await response.json()).results;
      });
      report(outcomes, a().trashed, () =>
        run(chosen.filter((item) => outcomes.some((outcome) => outcome.path === item.path && !outcome.ok))),
      );
    };
    await run(items);
  };

  // ── PDFs: the dialogs ask for the order or the pages; the server makes the new PDF beside the originals ──
  const running = new Set<AbortController>();
  onCleanup(() => {
    for (const controller of running) controller.abort();
  });
  const runPdf = (request: PdfOperationRequest, verb: string, summary: string) => {
    const { baseId } = place();
    const controller = new AbortController();
    running.add(controller);
    const progress = toast(a().pdfRunning(verb), {
      keep: true,
      action: { label: b().opCancel, onClick: () => controller.abort() },
    });
    void runPdfOperation(baseId, request, controller.signal, () => undefined, t().unavailable)
      .then(
        (result) => {
          toast([b().opCreated(result.entry.name), summary].filter(Boolean).join(" · "), {
            status: "ok",
            // the new file can go again at once; the originals never changed
            undo: async () => {
              const response = await apiClient.bases[":baseId"].delete.$post({ param: { baseId }, json: { paths: [result.entry.path] } });
              if (response.ok) hooks.onChanged();
            },
          });
          hooks.onChanged();
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          toast(error instanceof Error && error.message ? error.message : a().pdfFailed, {
            status: "bad",
            retry: () => runPdf(request, verb, summary),
          });
        },
      )
      .finally(() => {
        running.delete(controller);
        toast.dismiss(progress);
      });
  };
  const merge = async (items: readonly FileEntry[]) => {
    const chosen = await openPdfMergeDialog({ baseId: place().baseId, files: items, title: b().pdfMergeTitle(items.length) });
    if (chosen) runPdf(chosen.request, b().opMerging, b().opMergeSummary({ pages: chosen.pages, files: chosen.request.paths.length }));
  };
  const extract = async (items: readonly FileEntry[]) => {
    const chosen = await openPdfExtractDialog({ baseId: place().baseId, files: items, title: b().pdfExtract });
    if (chosen) runPdf(chosen.request, b().opExtracting, b().opExtractSummary(chosen.pages));
  };

  const dialogs = (): JSX.Element => (
    <>
      <Show when={relocating()}>
        {(asked) => (
          <DestinationDialog
            bases={place().bases}
            baseId={place().baseId}
            from={place().path}
            what={what(asked().items)}
            mark={markOf(asked().items)}
            paths={asked().items.map((item) => item.path)}
            copyOnly={asked().copyOnly}
            onClose={(destination) => {
              const items = asked().items;
              setRelocating(null);
              if (destination) void relocate(items, destination);
            }}
          />
        )}
      </Show>
      <Show when={sharing()}>
        {(asked) => (
          <ShareDialog
            baseId={place().baseId}
            kind={asked().kind}
            paths={asked().items.map((item) => item.path)}
            name={asked().items.length === 1 ? asked().items[0]!.name : `${place().name} (${asked().items.length})`}
            mark={markOf(asked().items)}
            onClose={(created) => {
              setSharing(null);
              // a new link shows in the list's "Freigabe" column
              if (created) hooks.onChanged();
            }}
          />
        )}
      </Show>
    </>
  );

  return {
    download,
    zip: (items: readonly FileEntry[]) => download(items, true),
    moveTo: (items: readonly FileEntry[]) => setRelocating({ items, copyOnly: false }),
    copyTo: (items: readonly FileEntry[]) => setRelocating({ items, copyOnly: true }),
    share: (items: readonly FileEntry[]) => setSharing({ items, kind: "download" }),
    inbox: (folder: FileEntry) => setSharing({ items: [folder], kind: "inbox" }),
    trash,
    merge,
    extract,
    dialogs,
  };
}

export type FolderActions = ReturnType<typeof createFolderActions>;
