import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { clipboard } from "@k2b/stdlib/browser";
import { prompts, Toolbar, toast, useLocale } from "@k2b/ui";
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { YjsProviderError } from "../../../lib/yjs/provider";
import { notebookWorkspaceMessages } from "../../messages";
import { resolveSameNotebookNoteTarget } from "./note-navigation";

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
  let pendingLeave: Promise<boolean> | undefined;
  const shouldConfirmLeave = () => !!ended()?.unsent && !leaveConfirmed();
  const allowLeave = () => {
    setLeaveConfirmed(true);
  };
  const confirmLeave = (): Promise<boolean> => {
    if (!shouldConfirmLeave()) return Promise.resolve(true);
    if (pendingLeave) return pendingLeave;
    const t = opts.messages();
    pendingLeave = prompts
      .confirm(t.leaveUnsavedConfirm, {
        title: t.leaveNote,
        icon: "ti ti-logout",
        variant: "danger",
        confirmText: t.leaveNote,
      })
      .then((leave) => {
        if (leave) allowLeave();
        return leave === true;
      })
      .finally(() => {
        pendingLeave = undefined;
      });
    return pendingLeave;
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
  notebookId: string;
  ended: SyncEnded;
  sync: ReturnType<typeof createSyncEnded>;
  markdown: () => string;
  noteHref: () => string;
  recovery?: DeviceRecovery;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  let row!: HTMLDivElement;
  const signIn = () => signInCodes.has(props.ended.code);
  const title = () => {
    const code = props.ended.code;
    if (props.recovery) return props.recovery.kept ? t().deviceKeptShort : t().deviceCopyShort;
    if (signInCodes.has(code)) return t().sessionExpired;
    if (code === "NOTE_NOT_FOUND") return t().noteNotFound;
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
  // Preserve the warning for input the server has not confirmed; device storage also protects discarded tabs.
  createEffect(() => {
    if (!props.sync.shouldConfirmLeave()) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    let replaying = false;
    const click = (event: MouseEvent) => {
      if (replaying || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download") || link.getAttribute("href")?.startsWith("#")) return;
      if (resolveSameNotebookNoteTarget(link.href, window.location.href, props.notebookId)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void props.sync.confirmLeave().then((leave) => {
        if (!leave || !link.isConnected) return;
        replaying = true;
        link.click();
        replaying = false;
      });
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    onCleanup(() => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    });
  });
  onMount(() => {
    // Keep keyboard focus reachable when the editor stops accepting input. The pill measured itself before this
    // runs, so its first action (copy or sign in) is visible.
    if (document.activeElement?.closest(".cm-editor") || document.activeElement === document.body)
      row.querySelector<HTMLButtonElement>(".k2b-toolbar__action")?.focus();
  });
  return (
    // One bar of the stopped state, a plain floating bar as the pills are (`k2-floatbar-plain`), replaces them; the
    // workspace head keeps the Details button. k2b-ui gap: v2 has no bar in a tone with a statement and deeds that fold
    // on a narrow row (ActionBar has no tone or statement, Notice is a band of at most two deeds, and this pill offers
    // three: copy, keep, discard), so it stays the v1 Toolbar.
    <div ref={row} class="notebooks-editor-toolbar text-base" data-sync-ended={props.ended.code}>
      <Toolbar label={t().syncStopped} variant="floating" tone="danger" class="k2-floatbar k2-floatbar-plain">
        {/* The save state leads; a narrow phone row drops the reason, never whether text is lost. */}
        <Toolbar.Label detail={`. ${title()}`}>
          <i class={iconFor(props.ended.code)} aria-hidden="true" />
          {props.ended.unsent ? t().changesNotSaved : t().allChangesSaved}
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
    </div>
  );
}
