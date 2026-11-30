import { Button, List, Notice, Row, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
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
import { PublicFacts, PublicHead } from "./PublicFrame";
import { PublicUploads } from "./PublicUploads";
import { publicClient } from "./public-client";
import type { PublicFact } from "./public-facts";
import { usePublicMessages } from "./public-messages";
import { browserUploadKey } from "./upload-key";
import { uploadFailureReason, useUploadMessages } from "./upload-messages";
import { createPacedUploadRequest } from "./upload-pacing";
import { createUploadQueue } from "./upload-queue";

/** Whether a drag carries files (not text or a link from the page). */
const carriesFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");

/**
 * An upload inbox for a visitor (ported from the frame of cloud-dev/w4-grids-home v3, `p-pubdoc`): the inbox's sign,
 * title and sentence, its limits, one place to choose files (or drop them anywhere on the page), and the uploads.
 * Cloud opens a session per file, the browser streams to Filegate, Cloud commits.
 */
export default function PublicInbox(props: { token: string; share: PublicShare; facts: PublicFact[] }) {
  const b = useBrowserMessages();
  const u = useUploadMessages();
  const p = usePublicMessages();
  const toast = useToast();
  const param = { token: props.token };
  const [names, setNames] = createSignal(props.share.uploadedNames);
  const [next, setNext] = createSignal(props.share.next);
  const [namesLoading, setNamesLoading] = createSignal(false);
  const namesController = new AbortController();
  onCleanup(() => namesController.abort());
  // A refresh asked for during another read runs after it, so names committed meanwhile are not lost.
  let refreshPending = false;
  const loadNames = async (append = false) => {
    if (!props.share.showUploadNames) return;
    if (namesLoading()) {
      if (!append) refreshPending = true;
      return;
    }
    setNamesLoading(true);
    try {
      const response = await publicClient.inbox[":token"].api.$get(
        { param, query: { path: "", ...(append && next() ? { after: next()! } : {}) } },
        { init: { signal: namesController.signal } },
      );
      if (!response.ok) await apiFailure(response, b().publicLinkUnavailableDescription);
      const page = await response.json();
      setNames((current) => (append ? [...current, ...page.uploadedNames] : page.uploadedNames));
      setNext(page.next);
    } catch (error) {
      if (!namesController.signal.aborted)
        toast(error instanceof Error ? error.message : b().publicLinkUnavailableDescription, { status: "bad" });
    } finally {
      setNamesLoading(false);
      if (refreshPending && !namesController.signal.aborted) {
        refreshPending = false;
        void loadNames();
      }
    }
  };
  const [uploaded, setUploaded] = createSignal<string[]>([]);
  // The same queue as in the workspace: one batch, byte-weighted progress, failed files retried in place.
  const uploads = createUploadQueue<null>({
    reason: (error) => uploadFailureReason(error, u()),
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
  onCleanup(uploads.onSettled(() => void loadNames()));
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
    <>
      <PublicHead icon="inbox" title={props.share.title} sentence={props.share.note ?? p().inboxSentence} />
      <PublicFacts facts={props.facts} />
      <div class="fp-pub-drop" data-dropping={dropping() ? "" : undefined}>
        <i class="ti ti-cloud-upload" aria-hidden="true" />
        <Button variant="primary" icon="upload" onClick={() => input?.click()}>
          {p().chooseFiles}
        </Button>
        <span>{dropping() ? p().dropHere : p().orDrop}</span>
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
      </div>
      <Show when={!props.share.showUploadNames}>
        <p class="fp-pub-hint">{b().privateInboxHint}</p>
      </Show>
      <Show when={tooLarge().length}>
        <Notice tone="warn" inset actions={[{ label: p().dismiss, onClick: () => setTooLarge([]) }]}>
          {p().tooLarge(tooLarge())}
        </Notice>
      </Show>
      <Show when={uploads.batch.rows.length}>
        <PublicUploads queue={uploads} />
      </Show>
      <Show when={uploaded().length}>
        <section class="fp-pub-names" aria-label={p().yourUploads}>
          <h2>{p().yourUploads}</h2>
          <List label={p().yourUploads}>
            <For each={uploaded()}>{(name) => <Row lines={[name]} icon="circle-check" iconColor="var(--k2-ok)" />}</For>
          </List>
        </section>
      </Show>
      <Show when={props.share.showUploadNames}>
        <section class="fp-pub-names" aria-label={b().publicUploadNames}>
          <h2>{b().publicUploadNames}</h2>
          <List label={b().publicUploadNames}>
            <For each={names()}>{(name) => <Row lines={[name]} icon="file" />}</For>
          </List>
          <Show when={next()}>
            <div class="fp-pub-more">
              <Button busy={namesLoading()} onClick={() => void loadNames(true)}>
                {b().moreShares}
              </Button>
            </div>
          </Show>
        </section>
      </Show>
    </>
  );
}
