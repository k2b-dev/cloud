import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { clipboard } from "@k2b/stdlib/browser";
import { prompts, Toolbar, toast, useLocale } from "@k2b/ui";
import { createEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { YjsProviderError } from "../../../lib/yjs/provider";
import { notebookWorkspaceMessages } from "../../messages";

export type SyncEnded = { code: YjsProviderError["code"]; unsent: boolean };
/** Pending text this device still holds for a stopped note: keep it read-only here, or discard it. */
export type DeviceRecovery = { kept: boolean; canKeep: boolean; keep: () => void; discard: () => void };
export const signInCodes = new Set<YjsProviderError["code"]>(["SESSION_EXPIRED", "LOGIN_REQUIRED"]);

export function createSyncEnded(opts: {
  hasUnsentChanges: () => boolean;
  resume: () => void;
  focusEditor: () => void;
  messages: () => Pick<ReturnType<typeof notebookWorkspaceMessages.resolve>["t"], "leaveUnsavedConfirm" | "leaveNote">;
}) {
  const [ended, setEnded] = createSignal<SyncEnded | null>(null, {
    equals: (a, b) => a?.code === b?.code && a?.unsent === b?.unsent,
  });
  const [leaveConfirmed, setLeaveConfirmed] = createSignal(false);
  const shouldConfirmLeave = () => !!ended()?.unsent && !leaveConfirmed();
  const allowLeave = () => {
    setLeaveConfirmed(true);
  };
  const confirmLeave = async (): Promise<boolean> => {
    if (!shouldConfirmLeave()) return true;
    const t = opts.messages();
    const leave = await prompts.confirm(t.leaveUnsavedConfirm, {
      title: t.leaveNote,
      icon: "ti ti-logout",
      variant: "danger",
      confirmText: t.leaveNote,
    });
    if (leave) allowLeave();
    return leave === true;
  };
  createEffect(() => {
    const code = ended()?.code;
    if (!code || !signInCodes.has(code)) return;
    const onFocus = () => opts.resume();
    const onVisible = () => {
      if (document.visibilityState === "visible") opts.resume();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    onCleanup(() => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    });
  });
  return {
    ended,
    confirmLeave,
    allowLeave,
    releaseLeave: () => setLeaveConfirmed(false),
    shouldConfirmLeave,
    end: (error: YjsProviderError): void => {
      setEnded({ code: error.code, unsent: opts.hasUnsentChanges() });
    },
    /** Re-reads the save state; late echoes or edits after the end can change it. */
    refresh: (): void => {
      setEnded((previous) => previous && { code: previous.code, unsent: opts.hasUnsentChanges() });
    },
    ready: (): void => {
      // The bar unmounts with its focused button, so hand focus back to the note instead of dropping it on the page.
      const barFocused = !!document.activeElement?.closest("[data-sync-ended]");
      setEnded(null);
      setLeaveConfirmed(false);
      if (barFocused) opts.focusEditor();
    },
    extension: (): Extension => (ended() ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
  };
}

const iconFor = (code: SyncEnded["code"]) => {
  if (signInCodes.has(code)) return "ti ti-login-2";
  if (code === "NOTE_NOT_FOUND") return "ti ti-file-x";
  if (code === "ACCESS_REVOKED" || code === "ACCESS_DENIED") return "ti ti-shield-off";
  if (code === "NOTE_LOCKED") return "ti ti-lock";
  if (code === "STORAGE_EXHAUSTED") return "ti ti-database-off";
  return "ti ti-alert-triangle";
};

export function SyncEndedBar(props: {
  ended: SyncEnded;
  sync: ReturnType<typeof createSyncEnded>;
  /** When the note was last saved, as far as this page knows, and how this person reads a time. */
  lastSavedAt: string | null;
  dateConfig: DateContext;
  markdown: () => string;
  noteHref: () => string;
  recovery?: DeviceRecovery;
  /** The page half of the bar (NotePageControls); the note is still left and read as Book, and its menu works. */
  page?: JSX.Element;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  let row!: HTMLDivElement;
  const signIn = () => signInCodes.has(props.ended.code);
  const title = () => {
    const code = props.ended.code;
    if (props.recovery) return props.recovery.kept ? t().deviceKeptShort : t().deviceCopyShort;
    // The notice above the text says that the note is gone, at every width; the bar does not repeat it.
    if (code === "NOTE_NOT_FOUND") return null;
    if (signInCodes.has(code)) return t().sessionExpired;
    if (code === "ACCESS_REVOKED" || code === "ACCESS_DENIED") return t().accessChanged;
    if (code === "NOTE_LOCKED") return t().noteLocked;
    if (code === "STORAGE_EXHAUSTED") return t().storageFull;
    if (code === "RESYNC_REQUIRED") return t().documentReopen;
    return t().connectionClosed;
  };
  const onPrimary = () => {
    if (signIn()) {
      window.open(createLoginRedirectUrl(new URL(props.noteHref(), window.location.href).href), "_blank", "noopener");
    } else {
      void clipboard.copy(props.markdown()).then(
        () => toast.success(t().contentCopied),
        () => toast.error(t().contentCopyFailed),
      );
    }
  };
  const onReload = async () => {
    if (
      props.ended.unsent &&
      !(await prompts.confirm(t().discardUnsavedConfirm, {
        title: t().reload,
        icon: "ti ti-refresh",
        variant: "danger",
        confirmText: t().reload,
      }))
    )
      return;
    props.sync.allowLeave();
    refreshCurrentPath();
  };
  onMount(() => {
    // Keep keyboard focus reachable when the editor stops accepting input. The pill measures itself as it mounts, after
    // this, and hides its actions until then; a hidden button takes no focus.
    queueMicrotask(() => {
      if (!row.isConnected) return;
      if (document.activeElement?.closest(".cm-editor") || document.activeElement === document.body)
        row.querySelector<HTMLButtonElement>(".k2b-toolbar__action")?.focus();
    });
  });
  return (
    // One bar of the stopped state, a plain floating bar as the note's own is (`k2-floatbar-plain`), takes the writing
    // tools' place; the page half stays beside it, or below it in a narrow note (note.port.css). k2b-ui gap: v2 has no
    // bar in a tone with a statement and deeds that fold on a narrow row (ActionBar has no tone or statement, Notice is
    // a band of at most two deeds, and this pill offers three: copy, keep, discard), so it stays the v1 Toolbar.
    <div ref={row} class="notebooks-editor-toolbar text-base" data-sync-ended={props.ended.code}>
      <Toolbar label={t().syncStopped} variant="floating" tone="danger" class="k2-floatbar k2-floatbar-plain">
        {/* The save state leads; a narrow phone row drops the reason, never whether text is lost nor since when
            (note.port.css sets the time below the state there). */}
        <Toolbar.Label detail={title() ? `. ${title()}` : undefined}>
          <i class={iconFor(props.ended.code)} aria-hidden="true" />
          <span class="nb-stop-state">
            <span>{props.ended.unsent ? t().changesNotSaved : t().allChangesSaved}</span>
            <Show when={props.lastSavedAt}>
              {(at) => (
                <>
                  <span class="nb-stop-dot"> · </span>
                  <span class="nb-stop-time">{`${t().lastSaved} ${dates.formatTime(at(), props.dateConfig)}`}</span>
                </>
              )}
            </Show>
          </span>
        </Toolbar.Label>
        <Toolbar.Spacer />
        <Toolbar.Action
          label={signIn() ? t().signInAgain : t().copyText}
          icon={signIn() ? "ti ti-login-2" : "ti ti-copy"}
          text
          onClick={onPrimary}
        />
        <Show when={props.recovery}>
          {(recovery) => (
            <>
              <Toolbar.Action
                label={t().deviceKeep}
                icon="ti ti-device-floppy"
                text
                priority={2}
                disabled={recovery().kept || !recovery().canKeep}
                onClick={recovery().keep}
              />
              <Toolbar.Action label={t().deviceDiscard} icon="ti ti-trash" text priority={3} onClick={recovery().discard} />
            </>
          )}
        </Show>
        {/* Discarding the device copy reloads the note itself, so the pill needs no second reload. */}
        <Show when={!signIn() && !props.recovery}>
          <Toolbar.Action label={t().reload} icon="ti ti-refresh" priority={1} onClick={() => void onReload()} />
        </Show>
      </Toolbar>
      <Show when={props.page}>
        {(page) => (
          <div class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain" data-mode="edit">
            {page()}
          </div>
        )}
      </Show>
    </div>
  );
}
