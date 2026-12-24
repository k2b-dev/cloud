import { query } from "@k2b/stdlib/solid";
import { Button, Loading, Notice, VirtualList, type VirtualPaging } from "@k2b/ui/v2";
import { createComputed, createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { PublicShare, UploadSession } from "../contracts";
import {
  transferUpload,
  UPLOAD_COMMIT_DEADLINE_MS,
  uploadFailureAction,
  uploadRequestFailure,
  uploadResponseFailure,
} from "../upload-transfer";
import { useBrowserMessages } from "./browser-messages";
import { apiFailure } from "./file-preview";
import { PublicUploads } from "./PublicUploads";
import {
  PublicDrop,
  PublicHead,
  PublicHint,
  PublicNameRow,
  PublicNames,
  PublicNote,
  PublicRowPlaceholder,
  PublicTask,
} from "./public.port";
import { publicClient } from "./public-client";
import { usePublicMessages } from "./public-messages";
import { browserUploadKey } from "./upload-key";
import { uploadFailureReason, useUploadMessages } from "./upload-messages";
import { createPacedUploadRequest } from "./upload-pacing";
import { createUploadQueue } from "./upload-queue";

/** Whether a drag carries files (not text or a link from the page). */
const carriesFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");

// Names are known by their place: two uploads may share one, and pages only add to the end.
function NameList(props: { title: string; names: readonly string[]; icon: string; restoreKey?: string; paging?: VirtualPaging }) {
  const rows = createMemo(() => props.names.map((name, at) => ({ name, key: String(at) })));
  return (
    <VirtualList
      items={rows()}
      rowKey={(row) => row.key}
      lines={2}
      label={props.title}
      restoreKey={props.restoreKey}
      paging={props.paging}
      loadingRow={() => <PublicRowPlaceholder lead={<Loading.Lead />} name={<Loading.Text />} />}
      row={(row) => <PublicNameRow icon={props.icon} name={row().name} last={row() === rows().at(-1) && !props.paging?.hasMore()} />}
    />
  );
}

/**
 * An upload inbox for a visitor (ported from the frame of cloud-dev/w4-grids-home v3, `p-pubdoc`): the inbox's sign,
 * title and sentence, its limits, one place to choose files (or drop them anywhere on the page), and the uploads.
 * Cloud opens a session per file, the browser streams to Filegate, Cloud commits.
 */
export default function PublicInbox(props: { token: string; share: PublicShare; meta: string }) {
  const b = useBrowserMessages();
  const u = useUploadMessages();
  const p = usePublicMessages();
  const param = { token: props.token };
  const [nameRevision, setNameRevision] = createSignal(0);
  const [uploadRevision, setUploadRevision] = createSignal(0);
  const [retryRevision, setRetryRevision] = createSignal(0);
  const nameSource = createMemo(() => ({ batch: nameRevision(), retry: retryRevision() }));
  const names = query.createInfinite({
    source: nameSource,
    initial: { source: nameSource(), pages: [props.share] },
    enabled: () => props.share.showUploadNames,
    loadPage: async (_, { cursor, abortSignal }) => {
      const response = await publicClient.inbox[":token"].api.$get(
        { param, query: { path: "", ...(cursor ? { after: cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) await apiFailure(response, b().publicLinkUnavailableDescription);
      return response.json();
    },
    getNextCursor: (page: PublicShare) => page.next,
  });
  // One first-page read per drained batch, even after pagination. Wait for a current read to settle;
  // another batch meanwhile coalesces into one later read and does not spend the public page budget per file.
  createEffect(() => {
    if (!names.loading() && !names.refreshing() && !names.loadingMore()) setNameRevision(uploadRevision());
  });
  const received = () => names.pages().flatMap((page) => page.uploadedNames);
  // A first-page retry changes source: stale covers the gap before that queued read starts refreshing.
  const namesFailed = createMemo<boolean>((failed) => Boolean(names.error()) || ((names.refreshing() || names.stale()) && failed), false);
  const failedMessage = createMemo<string>((message) => names.error()?.message ?? message, b().publicLinkUnavailableDescription);
  const retryNames = () => setRetryRevision((value) => value + 1);
  // The names load their next page near the end of the list, which shows its own failure and retry; the notice below
  // stays for a failed first-page read after uploads.
  // A next page's failure is taken in the same update as the query's error (they settle in one batch), so the end row
  // and the notice never show the other's state in between.
  const [moreError, setMoreError] = createSignal<Error | null>(null);
  let asked = false;
  createEffect(on(nameSource, () => setMoreError(null), { defer: true }));
  createComputed(
    on(names.loadingMore, (loading, was) => {
      if (loading || !was || !asked) return;
      asked = false;
      setMoreError(names.error());
    }),
  );
  const namesPaging: VirtualPaging = {
    hasMore: () => names.hasMore() && (!names.error() || moreError() !== null),
    loadingMore: names.loadingMore,
    error: moreError,
    loadMore: () => {
      asked = true;
      setMoreError(null);
      return names.loadMore();
    },
  };
  const [uploaded, setUploaded] = createSignal<string[]>([]);
  // The same queue as in the workspace: one batch, byte-weighted progress, failed files retried in place.
  const uploads = createUploadQueue<null>({
    reason: (error) => uploadFailureReason(error, u()),
    confirmLeave: () => window.confirm(u().leave),
    upload: async (_, { file }, { signal, onProgress, onPhase, alive }) => {
      const start = await browserUploadKey(["public", props.token], file);
      let session: UploadSession | undefined;
      let committing = false;
      try {
        const opened = await publicClient.inbox[":token"].api.uploads.$post(
          { param, json: { name: file.name, size: file.size, idempotencyKey: start.idempotencyKey } },
          { init: { signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) } },
        );
        if (!opened.ok) throw await uploadResponseFailure(opened, u().failed);
        alive();
        session = await opened.json();
        if (session.state === "aborted" || session.state === "expired") start.finish();
        await transferUpload(file, session, {
          request: createPacedUploadRequest(),
          signal,
          failure: u().failed,
          onProgress,
          renew: async (id, renewSignal) => {
            try {
              const renewed = await publicClient.inbox[":token"].api.uploads[":id"].lease.$post(
                { param: { ...param, id } },
                { init: { signal: renewSignal } },
              );
              if (!renewed.ok) throw await uploadResponseFailure(renewed, u().failed);
              return await renewed.json();
            } catch (error) {
              throw uploadRequestFailure(error, u().failed, signal);
            }
          },
        });
        signal.throwIfAborted();
        committing = true;
        onPhase("finishing");
        const committed = await publicClient.inbox[":token"].api.uploads[":id"].commit.$post(
          { param: { ...param, id: session.id } },
          { init: { signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_COMMIT_DEADLINE_MS)]) } },
        );
        if (!committed.ok) throw await uploadResponseFailure(committed, u().failed);
        const result = await committed.json();
        start.finish();
        setUploaded((current) => [...current, result.name]);
        return { status: "uploaded", path: result.name };
      } catch (caught) {
        const error = signal.aborted ? caught : uploadRequestFailure(caught, u().failed, signal);
        const action = uploadFailureAction(error, { session, committing, cancelled: signal.aborted });
        if (action === "drop") start.finish();
        if (action === "abort" && session)
          await publicClient.inbox[":token"].api.uploads[":id"].abort
            .$post({ param: { ...param, id: session.id } }, { init: { signal: AbortSignal.timeout(5_000) } })
            .then(async (response) => {
              if (!response.ok) throw await uploadResponseFailure(response, u().failed);
              start.finish();
            })
            .catch(() => {});
        throw error;
      }
    },
  });
  // One name refresh per drained batch: a refresh per file would spend the link's page budget and hold up the queue.
  onCleanup(
    uploads.onSettled(() => {
      if (props.share.showUploadNames) setUploadRevision((value) => value + 1);
    }),
  );
  // A file over the limit can never be uploaded, so it is named once at the place it was dropped instead of a row.
  const [tooLarge, setTooLarge] = createSignal<string[]>([]);
  const upload = (files: File[]) => {
    if (!files.length) return;
    setTooLarge(files.filter((file) => file.size > props.share.maxFileSize).map((file) => file.name));
    uploads.add(
      null,
      { key: "inbox", label: props.share.title },
      files.filter((file) => file.size <= props.share.maxFileSize).map((file) => ({ file, path: file.name })),
    );
  };

  // The page exists to receive files: they can be dropped anywhere on it.
  const [dropping, setDropping] = createSignal(false);
  let depth = 0;
  onMount(() => {
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth++;
      setDropping(true);
    };
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDropping(false);
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDropping(false);
      upload([...(event.dataTransfer?.files ?? [])]);
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragover", over);
    document.addEventListener("dragleave", leave);
    document.addEventListener("drop", drop);
    onCleanup(() => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragover", over);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("drop", drop);
    });
  });
  let input: HTMLInputElement | undefined;

  return (
    <PublicTask>
      <PublicHead sign={{ icon: "inbox", color: "#2563eb" }} title={props.share.title} meta={props.meta} />
      <PublicNote
        who={props.share.note ? (props.share.sharedBy ? p().noteFrom({ name: props.share.sharedBy }) : p().note) : ""}
        text={props.share.note ?? p().inboxSentence}
      />
      <PublicDrop
        dropping={dropping()}
        choose={
          <Button variant="primary" icon="upload" onClick={() => input?.click()}>
            {p().chooseFiles}
          </Button>
        }
        text={dropping() ? p().dropHere : p().orDrop}
        input={
          <input
            ref={input}
            type="file"
            multiple
            hidden
            aria-label={p().chooseFiles}
            onChange={(event) => {
              upload([...(event.currentTarget.files ?? [])]);
              event.currentTarget.value = "";
            }}
          />
        }
      />
      <Show when={!props.share.showUploadNames}>
        <PublicHint text={b().privateInboxHint} />
      </Show>
      <Show when={tooLarge().length}>
        <Notice tone="warn" actions={[{ label: p().dismiss, onClick: () => setTooLarge([]) }]}>
          {p().tooLarge(tooLarge())}
        </Notice>
      </Show>
      <Show when={uploads.batch.rows.length}>
        <PublicUploads queue={uploads} Button={Button} />
      </Show>
      <Show when={uploaded().length}>
        {/* the uploads exist only on this page: a reload starts them anew, so the list keeps no place */}
        <PublicNames title={p().yourUploads} list={<NameList title={p().yourUploads} names={uploaded()} icon="circle-check" />} />
      </Show>
      <Show when={props.share.showUploadNames}>
        <PublicNames
          title={b().publicUploadNames}
          list={
            <NameList
              title={b().publicUploadNames}
              names={received()}
              icon="file"
              restoreKey={`filesv2-inbox:${props.token}:received`}
              paging={namesPaging}
            />
          }
        />
        <Show when={names.pages().length > 0 && namesFailed() && moreError() === null}>
          <div class="fp-feedback">
            <Notice tone="bad" actions={[{ label: b().retry, icon: "refresh", onClick: retryNames }]}>
              {failedMessage()}
            </Notice>
          </div>
        </Show>
      </Show>
    </PublicTask>
  );
}
