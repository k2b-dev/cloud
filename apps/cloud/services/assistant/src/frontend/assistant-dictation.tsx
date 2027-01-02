import { AI_SEPARATE_DRAFT_HEADERS } from "@k2b/cloud/ai/solid";
import { downloadFileFromContent } from "@k2b/stdlib/browser";
import { query } from "@k2b/stdlib/solid";
import { Button, Dropdown, IconButton, toast, useLocale } from "@k2b/ui";
import { createEffect, createSignal, Index, onCleanup, Show } from "solid-js";
import { type AssistantLiveInvalidation, type createAssistantLiveHub, matchesAssistantInvalidation } from "./assistant-live";
import { audioMessages } from "./audio-messages";
import { startAudioRecording } from "./audio-recorder";

/** As the list has it, without the text: that comes from the address of the one recording. */
type Dictation = {
  id: string;
  operationId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  disposition: "pending" | "applied" | "discarded";
};
type Operation = {
  key: string;
  target: string;
  generation: number;
  operationId: string;
  id?: string;
  auto: boolean;
  canceled: boolean;
  upload?: AbortController;
};
type Phase = "idle" | "starting" | "recording" | "finalizing" | "uploading" | "processing" | "discarding" | "retrying";
/** While a recording of this page is on its way, one of another window or device does not count here. */
const OWN_PHASES: readonly Phase[] = ["starting", "recording", "finalizing", "uploading", "processing"];
type Failure = { key: string; message: string; retry?: () => Promise<void>; discard?: () => Promise<void> };
const request = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`/api/ai${path}`, init);
  if (!response.ok) throw new Error(`Audio request failed (${response.status}).`, { cause: response.status });
  return response.json();
};
/** The chat is gone, or closed to this person. Core says the same to both, and no retry helps. */
const isRefused = (error: unknown) => error instanceof Error && (error.cause === 403 || error.cause === 404);
const endpoint = (target: string, id?: string) => `/conversations/${target}/dictations${id ? `/${id}` : ""}`;
const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const createAssistantDictation = (props: {
  configured: () => boolean;
  key: () => string;
  target: () => string | null;
  /** Whether the person lost this chat. The recorder then asks nothing about it any more. */
  lost: (target: string) => boolean;
  ensureTarget: () => Promise<{ key: string; target: string } | null>;
  generation: (key: string) => number;
  live: ReturnType<typeof createAssistantLiveHub>;
  apply: (key: string, target: string, item: Dictation) => Promise<boolean>;
}) => {
  const locale = useLocale();
  const t = () => audioMessages.resolve([locale()]).t;
  const [phase, setPhase] = createSignal<Phase>("idle");
  const [levels, setLevels] = createSignal<number[]>(Array(48).fill(0));
  const [settledOperations, setSettledOperations] = createSignal<ReadonlySet<string>>(new Set());
  const settleOperation = (id: string) => setSettledOperations((previous) => new Set([...previous, id]));
  const [applying, setApplying] = createSignal(false);
  const [own, setOwn] = createSignal<Operation>();
  /** The sound of `own` that only this page has: from the end of the recording until Core has it. */
  const [sound, setSound] = createSignal<Blob>();
  const forgetOwn = () => {
    setOwn(undefined);
    setSound(undefined);
  };
  const [failure, setFailure] = createSignal<Failure>();
  const [retrying, setRetrying] = createSignal(false);
  let recording: Awaited<ReturnType<typeof startAudioRecording>> | undefined;
  let disposed = false;
  const target = () => own()?.target ?? props.target();
  const clearFailure = () => setFailure(undefined);
  const retry = async () => {
    const current = failure();
    const again = current?.retry;
    if (!again || retrying() || disposed) return;
    setRetrying(true);
    clearFailure();
    try {
      await again();
    } catch {
      fail(current.key, current.message, again, current.discard);
    } finally {
      setRetrying(false);
    }
  };
  const fail = (key: string, message: string, retryAction?: () => Promise<void>, discardAction?: () => Promise<void>) => {
    if (disposed || failure()?.key === key) return;
    setFailure({ key, message, retry: retryAction, discard: discardAction });
  };
  /** The chat that the page told is lost is not asked about. */
  const followed = () => {
    const bound = target();
    return bound && !props.lost(bound) ? bound : null;
  };
  const list = query.create<string | null, { target: string | null; items: Dictation[]; refused?: true }, AssistantLiveInvalidation>({
    source: followed,
    load: async (bound, { abortSignal }) => {
      if (!bound) return { target: bound, items: [] };
      const all: Dictation[] = [];
      let cursor: string | null = null;
      do {
        const page: { items: Dictation[]; nextCursor: string | null } | null = await request<{
          items: Dictation[];
          nextCursor: string | null;
        }>(
          `${endpoint(bound)}${cursor ? `?after=${cursor}` : ""}`,
          // Without it, Core waits for the text before it answers.
          { headers: AI_SEPARATE_DRAFT_HEADERS, signal: abortSignal },
        ).catch((error) => {
          if (isRefused(error)) return null;
          throw error;
        });
        // An answer, not a failure: the live updates would try a failure again and give up in the end.
        if (!page) return { target: bound, items: [], refused: true };
        all.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      const task = own();
      // A different tab may already have applied/discarded our job.
      if (task?.target === bound && task.id && !all.some((item) => item.id === task.id)) {
        all.push(await request<Dictation>(endpoint(bound, task.id), { signal: abortSignal }));
      }
      return { target: bound, items: all };
    },
  });
  const items = () => (list.data()?.target === followed() ? list.data()!.items : []);
  /** Core takes nothing more for the chat of the recorder, because the person lost it or it is gone. */
  const closed = () => Boolean(target()) && (!followed() || (list.data()?.target === followed() && Boolean(list.data()!.refused)));
  const pending = () =>
    items().find(
      (item) =>
        item.disposition === "pending" &&
        !settledOperations().has(item.operationId) &&
        (!OWN_PHASES.includes(phase()) || item.operationId === own()?.operationId),
    );
  const unregister = props.live.register({
    matches: (event) => Boolean(followed()) && matchesAssistantInvalidation(["recordings"], { conversationId: followed()! })(event),
    invalidate: (event) => list.invalidate(event),
  });
  const apply = async (item: Dictation, key: string, bound: string, automatic = false) => {
    if (disposed || applying()) return;
    const task = own();
    if (
      automatic &&
      (!task?.auto || task.canceled || task.id !== item.id || task.key !== props.key() || task.generation !== props.generation(key))
    )
      return;
    if (task) task.auto = false;
    setApplying(true);
    try {
      if (!(await props.apply(key, bound, item))) throw new Error(t().applyFailed);
      settleOperation(item.operationId);
      clearFailure();
      if (own()?.operationId === item.operationId) {
        forgetOwn();
        setPhase("idle");
      }
      await list.refresh();
    } catch {
      fail(
        `apply:${item.id}`,
        t().applyFailed,
        () => apply(item, key, bound),
        () => discard(bound, item.operationId),
      );
    } finally {
      setApplying(false);
    }
  };
  const retryJob = async (item: Dictation, bound: string) => {
    setPhase("retrying");
    try {
      await request(`${endpoint(bound, item.id)}/action`, post({ action: "retry" }));
      await list.refresh();
    } catch {
      fail(
        `job:${item.id}`,
        t().failed,
        () => retryJob(item, bound),
        () => discard(bound, item.operationId),
      );
    } finally {
      setPhase("idle");
    }
  };
  const upload = async (task: Operation) => {
    const blob = sound();
    if (disposed || task.canceled || !blob || task.upload) return;
    if (closed()) {
      setPhase("idle");
      return;
    }
    setPhase("uploading");
    const controller = new AbortController();
    task.upload = controller;
    try {
      const form = new FormData();
      form.append("operationId", task.operationId);
      form.append("file", blob, "dictation.wav");
      const item = await request<Dictation>(endpoint(task.target), { method: "POST", body: form, signal: controller.signal });
      // The live news can be faster than this answer: then the text may be in the field already.
      if (disposed || task.canceled || own() !== task) return;
      task.id = item.id;
      setSound(undefined);
      clearFailure();
      setPhase("processing");
      await list.refresh();
    } catch {
      if (!disposed && !task.canceled && own() === task) setPhase("idle");
    } finally {
      task.upload = undefined;
    }
  };
  const stop = async () => {
    const task = own();
    if (!recording || !task || phase() !== "recording") return;
    const current = recording;
    recording = undefined;
    setPhase("finalizing");
    try {
      const blob = await current.stop();
      if (disposed || task.canceled) return;
      setSound(blob);
      await upload(task);
    } catch {
      if (!disposed && !task.canceled) {
        forgetOwn();
        setPhase("idle");
        fail("record", t().recordFailed, start);
      }
    }
  };
  const start = async () => {
    if (disposed || !props.configured() || phase() !== "idle" || pending() || own() || closed()) return;
    setPhase("starting");
    try {
      const bound = await props.ensureTarget();
      if (!bound || disposed) {
        setPhase("idle");
        return;
      }
      const task: Operation = {
        ...bound,
        generation: props.generation(bound.key),
        operationId: crypto.randomUUID(),
        auto: true,
        canceled: false,
      };
      setOwn(task);
      setLevels(Array(48).fill(0));
      const next = await startAudioRecording(
        () => void stop(),
        (rms) => {
          if (!disposed && !task.canceled) setLevels((previous) => [...previous.slice(1), Math.min(1, Math.sqrt(rms) * 2.5)]);
        },
      );
      if (disposed || task.canceled || props.key() !== bound.key || closed()) {
        next.discard();
        forgetOwn();
        setPhase("idle");
        return;
      }
      recording = next;
      setPhase("recording");
    } catch {
      forgetOwn();
      setPhase("idle");
      fail("record", t().recordFailed, start);
    }
  };
  /** Hands the sound that Core does not have to the person, such as after they lost the chat in which they spoke. */
  const save = () => {
    const blob = sound();
    if (blob) downloadFileFromContent(blob, "recording.wav");
  };
  const discard = async (bound: string, operationId: string) => {
    if (disposed || applying() || phase() === "discarding") return;
    const task = own();
    const nobodyToAsk = closed();
    if (task?.operationId === operationId) {
      task.auto = false;
      task.canceled = true;
      task.upload?.abort();
      recording?.discard();
      recording = undefined;
    }
    setPhase("discarding");
    clearFailure();
    try {
      const result = nobodyToAsk
        ? { disposition: "discarded" }
        : await request<{ disposition: "applied" | "discarded" }>(`${endpoint(bound)}/discard`, post({ operationId })).catch((error) => {
            // Nothing is left there that they could discard.
            if (isRefused(error)) return { disposition: "discarded" };
            throw error;
          });
      if (disposed) return;
      if (result.disposition === "applied") toast(t().alreadyInserted, { duration: 0 });
      // Commit the acknowledgement locally before clearing the owner or refreshing.
      // The query still contains its previous failed/pending row at this point.
      settleOperation(operationId);
      clearFailure();
      if (own()?.operationId === operationId) forgetOwn();
      setPhase("idle");
      await list.refresh();
    } catch {
      if (!disposed) {
        setPhase("idle");
        fail(`discard:${operationId}`, t().discardFailed, () => discard(bound, operationId));
      }
    }
  };
  createEffect(() => {
    const task = own();
    const key = props.key();
    if (task && key !== task.key) {
      task.auto = false;
      if (phase() === "recording") void stop();
    }
  });
  /** In a chat that takes nothing more, only a sound that nobody else has stays, until the person discards it. */
  const keepOnlySound = (task: Operation | undefined) => {
    task?.upload?.abort();
    if (phase() === "recording") return void stop();
    if (phase() === "starting" || phase() === "finalizing") return;
    setPhase("idle");
    if (!task || !sound() || task.canceled) {
      // A microphone that failed has no other way to say so.
      if (failure()?.key !== "record") clearFailure();
      forgetOwn();
    } else fail(`unsent:${task.operationId}`, t().unsentRecording, undefined, () => discard(task.target, task.operationId));
  };
  createEffect(() => {
    if (phase() === "discarding" || applying()) return;
    if (closed()) return keepOnlySound(own());
    if (failure()?.key.startsWith("unsent:")) clearFailure();
    if (list.error()) fail("refresh", t().statusFailed, list.refresh);
    // Until the list was read, its old rows report nothing: two failures would replace each other without an end.
    if (list.error() || list.stale()) return;
    if (failure()?.key === "refresh") clearFailure();
    const task = own();
    const found = task ? items().find((item) => item.operationId === task.operationId) : undefined;
    if (found && !task!.canceled) {
      task!.id = found.id;
      setSound(undefined);
      if (found.disposition !== "pending") {
        clearFailure();
        forgetOwn();
        setPhase("idle");
        return;
      }
      if (failure()?.key === `upload:${task!.operationId}`) {
        clearFailure();
        setPhase("processing");
      }
    }
    if (phase() === "retrying" || retrying()) return;
    // A sound that Core does not have yet and a discard that it did not confirm keep their way out, whatever else was
    // reported meanwhile. Without it, nobody could start another recording.
    if (task && phase() === "idle" && !failure()) {
      const discardTask = () => discard(task.target, task.operationId);
      if (task.canceled) fail(`discard:${task.operationId}`, t().discardFailed, discardTask);
      else if (sound()) fail(`upload:${task.operationId}`, t().uploadFailed, () => upload(task), discardTask);
    }
    if (task?.canceled) return;
    const item = pending();
    const bound = target();
    if (!item || !bound || (task && task.operationId !== item.operationId)) return;
    if (item.status === "failed") {
      setPhase("idle");
      fail(
        `job:${item.id}`,
        t().failed,
        () => retryJob(item, bound),
        () => discard(bound, item.operationId),
      );
    } else if (item.status === "succeeded") {
      setPhase("idle");
      if (task?.auto && task.key === props.key() && task.generation === props.generation(task.key)) void apply(item, task.key, bound, true);
      // Away from its composer: leave the durable result for explicit insertion on return.
      else if (task && task.key !== props.key()) forgetOwn();
    }
  });
  const processing = () =>
    ["finalizing", "uploading", "processing"].includes(phase()) || ["queued", "running"].includes(pending()?.status ?? "");
  const busy = () => phase() !== "idle" || applying() || retrying() || processing();
  const cancelable = () => !failure() && !applying() && phase() !== "discarding" && !retrying() && processing();
  /** While the list cannot be read, the recording of this page can still be discarded. */
  const discardable = () => {
    const task = own();
    return failure()?.discard ?? (task && failure()?.key === "refresh" ? () => discard(task.target, task.operationId) : undefined);
  };
  const failureLabel = () => (failure()?.retry ? t().retry : t().unsentRecording);
  const label = () =>
    applying()
      ? t().inserting
      : phase() === "discarding"
        ? t().discarding
        : failure()
          ? t().retry
          : phase() === "recording"
            ? t().stop
            : cancelable()
              ? t().discardDictation
              : phase() === "starting"
                ? t().starting
                : pending()?.status === "succeeded"
                  ? t().insert
                  : !props.configured() || closed()
                    ? t().microphoneUnavailable
                    : t().dictate;
  onCleanup(() => {
    disposed = true;
    recording?.discard();
    own()?.upload?.abort();
    unregister();
  });
  return {
    /** A failed transfer is idle. Its recording or unconfirmed discard still belongs to this page. */
    hasLocalAudio: () => phase() === "recording" || phase() === "finalizing" || Boolean(sound() || own()?.canceled),
    busy,
    /** A recording result waits to be inserted or discarded. */
    pendingResult: () => Boolean(pending()),
    /** Records instead of live dictation, as the way out when live dictation is busy. */
    startRecording: start,
    recording: () => phase() === "recording",
    /** Turns a stopped recording into text: from Stop until the text is ready, as long as nothing failed. */
    processing: () => !failure() && processing(),
    stopRecording: stop,
    /** The ways out for a sound that only this page has. */
    unsent: () => {
      const task = own();
      return task && sound() ? { save, discard: () => void discard(task.target, task.operationId) } : null;
    },
    /** What failed last, until it is tried again or discarded. */
    problem: () => failure()?.message ?? null,
    RecordingFooter: () => (
      // A running dictation stays sharp and usable under Cloud's privacy screen and pauses its timer.
      <div class="assistant-recording-footer" data-cloud-privacy="live">
        <IconButton
          size="sm"
          class="assistant-recording-action"
          label={t().discardDictation}
          onClick={() => {
            const task = own();
            if (task) void discard(task.target, task.operationId);
          }}
        >
          <i class="ti ti-x" aria-hidden="true" />
        </IconButton>
        <div class="assistant-recording-wave" aria-hidden="true">
          <Index each={levels()}>{(level) => <span style={{ "--audio-scale": String(0.12 + level() * 0.88) }} />}</Index>
        </div>
        <IconButton size="sm" class="assistant-recording-action" label={t().stop} onClick={() => void stop()}>
          <span class="assistant-recording-stop" aria-hidden="true" />
        </IconButton>
      </div>
    ),
    invalidateAutomatic: () => {
      const task = own();
      if (task) task.auto = false;
    },
    Control: () => (
      <Show
        when={failure() && !retrying()}
        fallback={
          <IconButton
            size="sm"
            class="assistant-dictation-control"
            label={label()}
            data-recording={phase() === "recording"}
            data-cancelable={cancelable()}
            data-failed={Boolean(failure())}
            disabled={
              applying() ||
              retrying() ||
              phase() === "starting" ||
              phase() === "discarding" ||
              ((!props.configured() || closed()) && !pending() && !own() && !failure())
            }
            onClick={() => {
              if (failure()) {
                void retry();
                return;
              }
              if (phase() === "recording") {
                void stop();
                return;
              }
              const item = pending();
              const task = own();
              const bound = target();
              if (cancelable() && bound && (task || item)) {
                void discard(bound, task?.operationId ?? item!.operationId);
                return;
              }
              if (item?.status === "succeeded" && bound) {
                void apply(item, task?.key ?? props.key(), bound);
                return;
              }
              void start();
            }}
          >
            <i
              aria-hidden="true"
              class={`assistant-dictation-icon ti ${failure() ? "ti-refresh" : busy() ? "ti-loader-2 k2b-spin" : pending()?.status === "succeeded" ? "ti-check" : "ti-microphone"}`}
            />
            <Show when={cancelable()}>
              <i aria-hidden="true" class="assistant-dictation-trash ti ti-trash" />
            </Show>
          </IconButton>
        }
      >
        <Dropdown.Root
          position="top-left"
          label={failureLabel()}
          items={[
            ...(failure()?.retry ? [{ label: t().retry, icon: "ti ti-refresh", action: () => void retry() }] : []),
            ...(sound() ? [{ label: t().saveRecording, icon: "ti ti-download", action: save }] : []),
            ...(discardable()
              ? [
                  {
                    label: t().discardDictation,
                    icon: "ti ti-trash",
                    action: () => {
                      void discardable()?.();
                    },
                  },
                ]
              : []),
          ]}
        >
          <Dropdown.Trigger
            appearance="plain"
            class="assistant-dictation-control assistant-dictation-error"
            label={failureLabel()}
            title={failure()?.message}
          >
            <i class={`ti ${failure()?.retry ? "ti-refresh" : "ti-alert-circle"}`} aria-hidden="true" />
          </Dropdown.Trigger>
        </Dropdown.Root>
      </Show>
    ),
    Status: () => (
      <Show when={pending()?.status === "succeeded" && target() === props.target() && !applying()}>
        <div class="assistant-dictation-ready" role="status">
          <span>{t().ready}</span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const item = pending();
              const bound = target();
              if (item && bound) void apply(item, props.key(), bound);
            }}
          >
            {t().insert}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const item = pending();
              const bound = target();
              if (item && bound) void discard(bound, item.operationId);
            }}
          >
            {t().discard}
          </Button>
        </div>
      </Show>
    ),
  };
};
