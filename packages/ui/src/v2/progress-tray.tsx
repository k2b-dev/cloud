import { createMemo, For, onCleanup, onMount, Show } from "solid-js";
import { ActionButton, Button } from "./button";
import { custom, Icon, Mark, type MarkProps } from "./marks";
import { useProgressMessages } from "./progress-messages";
import type { Action } from "./types";

/** One piece of the tray's work, such as one file of an upload. */
export type ProgressTrayRow = {
  /** Stable within the tray, such as the file's path. */
  key: string;
  label: string;
  /** The piece's own sign, such as a file's picture or the mark of its kind; a neutral one without it. */
  mark?: Pick<MarkProps, "icon" | "color" | "image" | "kind">;
  /** Where the piece is: waiting, under way, done, or failed. */
  state: "waiting" | "running" | "done" | "failed";
  /** A quiet note at the row's end, such as "wartet" or "3,8 von 5,1 MB"; a failed row says `error` instead. */
  detail?: string;
  /** Why a failed piece did not go, in the words of the work, such as "Keine Antwort vom Dateiserver". */
  error?: string;
  /** Tries a failed piece again: "Erneut" after its reason. */
  onRetry?: () => void;
};

export type ProgressTrayProps = {
  /** What the work is, such as "Hochladen nach „Fotos Baustelle“". */
  title: string;
  /** A Tabler icon for the work, such as `upload`. */
  icon: string;
  /** How far it is, in words, such as "14 von 23 Dateien · 61 % · ca. 2 Min."; it stands under the title. */
  summary: string;
  /** How far it is, from 0 to 1: the line under the head. */
  progress: number;
  /**
   * The pieces worth a look: those under way, those that failed and the next ones waiting. The tray shows them all in
   * its list; the app keeps them few (what runs at once, the failures, the next few) and lets `foot` count the rest,
   * so a tray of thousands of files holds a short list.
   */
  rows: readonly ProgressTrayRow[];
  /** A quiet line under the list, such as "1 Fehler · 8 warten". */
  foot?: string;
  /** The one deed of the whole work at the foot's end, such as "Alle abbrechen". */
  action?: Action;
  /** Once the work is over: the tray can go. Without it, it stays while the work runs. */
  onClose?: () => void;
  /** Whether the list shows; the head alone otherwise. The app holds it, so it stays while the tray's words change. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * One sentence for assistive technology, said politely when it changes, such as "14 von 23 Dateien hochgeladen, 1
   * Fehler": the tray never announces its rows one by one.
   */
  announce: string;
};

/**
 * Work that runs on while the person goes on, such as an upload: a floating card at the end of its pane, its head with
 * the work, how far it is and a line of its progress, the pieces worth a look with their state, error and "Erneut",
 * and a foot with what is left and the deed for all of it. It floats as the pane's floating bars do (their surface's
 * edge, the float shadow, concentric radii), at the bottom right on a wide screen and across the pane above the
 * floating main action on the phone; while entries are chosen it stands above the SelectionBar, never on it. Escape in
 * it folds its list; it takes no focus of its own when it comes.
 */
export const ProgressTray = (props: ProgressTrayProps) => {
  const t = useProgressMessages();
  const percent = createMemo(() => Math.round(Math.min(1, Math.max(0, props.progress)) * 100));
  const failed = () => props.rows.some((row) => row.state === "failed");
  let tray: HTMLElement | undefined;
  // An on-screen keyboard shrinks only the visible part of the window: the tray stands above it (`--keyboard-inset`, the
  // height it covers, as the behaviour layer writes it on a popup), so the work stays in sight while a field is typed in.
  // The tray is a layer of the floating stack (v2.css, `--k2-stack-bar`): what stands on it, a toast, stands above
  // its height and the 8 px between them, which the tray writes on its workspace while it is there.
  onMount(() => {
    const stack = tray?.closest<HTMLElement>(".k2-ws");
    if (!tray || !stack || typeof ResizeObserver === "undefined") return;
    const own = tray;
    const measure = new ResizeObserver(() => {
      const height = own.getBoundingClientRect().height;
      if (height > 0) stack.style.setProperty("--k2-stack-tray", `${Math.ceil(height) + 8}px`);
      else stack.style.removeProperty("--k2-stack-tray");
    });
    measure.observe(own);
    onCleanup(() => {
      measure.disconnect();
      stack.style.removeProperty("--k2-stack-tray");
    });
  });
  onMount(() => {
    const view = tray?.ownerDocument.defaultView;
    const visible = view?.visualViewport;
    if (!view || !visible || !tray) return;
    const own = tray;
    const place = () => {
      const covered = Math.max(0, Math.round(view.innerHeight - (visible.offsetTop + visible.height)));
      if (covered > 0) own.style.setProperty("--keyboard-inset", `${covered}px`);
      else own.style.removeProperty("--keyboard-inset");
    };
    place();
    visible.addEventListener("resize", place);
    visible.addEventListener("scroll", place);
    onCleanup(() => {
      visible.removeEventListener("resize", place);
      visible.removeEventListener("scroll", place);
    });
  });
  return (
    <section
      ref={tray}
      class="k2-tray"
      data-k2-part="ProgressTray"
      data-open={props.open ? "" : undefined}
      data-failed={failed() ? "" : undefined}
      aria-label={props.title}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !props.open) return;
        event.stopPropagation();
        // the list and its foot leave with the fold: a focus there goes to the head's button that brings them back
        const held = [...(tray?.querySelectorAll(".k2-tray-rows, .k2-tray-foot") ?? [])].some((part) =>
          part.contains(document.activeElement),
        );
        props.onOpenChange(false);
        // the head's first button is the fold
        if (held) queueMicrotask(() => tray?.querySelector<HTMLElement>(".k2-tray-head > .k2-btn")?.focus());
      }}
    >
      <div class="k2-tray-head">
        <Mark icon={props.icon} />
        <span class="k2-tray-words">
          <span class="k2-tray-title">{props.title}</span>
          <span class="k2-tray-summary">{props.summary}</span>
        </span>
        <Button
          variant="ghost"
          icon={props.open ? "chevron-down" : "chevron-up"}
          label={props.open ? t().hide : t().show}
          onClick={() => props.onOpenChange(!props.open)}
        />
        <Show when={props.onClose}>{(close) => <Button variant="ghost" icon="x" label={t().close} onClick={() => close()()} />}</Show>
      </div>
      <div
        class="k2-tray-meter"
        role="progressbar"
        aria-label={props.title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent()}
      >
        <span style={custom({ "--k2-tray-done": String(percent() / 100) })} />
      </div>
      <Show when={props.open}>
        <ul class="k2-tray-rows">
          <For each={props.rows}>
            {(row) => (
              <li class="k2-tray-row" data-state={row.state}>
                <Mark icon={row.mark?.icon ?? "file"} color={row.mark?.color} image={row.mark?.image} kind={row.mark?.kind} />
                <Show
                  when={row.state === "failed"}
                  fallback={
                    <>
                      <span class="k2-tray-name">{row.label}</span>
                      <Show
                        when={row.detail}
                        fallback={
                          <Show when={row.state === "done"}>
                            <Icon name="check" />
                          </Show>
                        }
                      >
                        <span class="k2-tray-detail">{row.detail}</span>
                      </Show>
                    </>
                  }
                >
                  {/* a reason is what the person must read: its own line under the name, two lines before "…" */}
                  <span class="k2-tray-text">
                    <span class="k2-tray-name">{row.label}</span>
                    <span class="k2-tray-error" title={row.error}>
                      {row.error}
                    </span>
                  </span>
                  <Show when={row.onRetry}>
                    {(retry) => (
                      // its words say "Erneut", its name which piece it tries again
                      <Button variant="text" label={t().retryFor(row.label)} onClick={() => retry()()}>
                        {t().retry}
                      </Button>
                    )}
                  </Show>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={props.foot || props.action}>
          <div class="k2-tray-foot">
            <span class="k2-tray-left">{props.foot}</span>
            <Show when={props.action}>{(action) => <ActionButton action={action()} variant="text" />}</Show>
          </div>
        </Show>
      </Show>
      <span class="k2-hidden-text" role="status" aria-live="polite">
        {props.announce}
      </span>
    </section>
  );
};
