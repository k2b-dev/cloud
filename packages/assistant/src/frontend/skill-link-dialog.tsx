import { IconButton, prompts } from "@k2b/ui";
import { createSignal, onCleanup, Show } from "solid-js";
import { AssistantSkillEditor, type AssistantSkillEditorRequest, AssistantSkillsSettings } from "./AssistantSkillsSettings";
import { assistantBrowserText } from "./ui-copy";

/**
 * A Skill's Cloud link (`?skill=<id>`) opens that Skill's editor over the page or the side panel. Cancel and Save lead
 * to the list of Skills in the same dialog, on the page and in the panel alike; the list has its own head with a close
 * button and opens any Skill again. The focus follows once the next view's data is there: into the editor's first
 * field, and back to the Skill that was open (else the list's search), never when the person pressed a key or the
 * pointer in the dialog while it loaded. Escape and the backdrop ask about unsaved changes in the editor, as Cancel
 * does. (@k2b/ui's dialogs place the first focus when they open, not when content that loads later arrives.)
 * Editor and list are still v1's until the Skills tab's own port.
 */
export const openAssistantSkillLink = (skillId: string): Promise<void> =>
  prompts.dialog<void>(
    (close, context) => {
      const text = assistantBrowserText;
      const [editor, setEditor] = createSignal<AssistantSkillEditorRequest | undefined>({ skillId });
      const [refresh, setRefresh] = createSignal(0);
      let frame: HTMLDivElement | undefined;
      let requestEditorClose: (() => Promise<void>) | undefined;
      context.setDismissHandler(async () => {
        if (editor() && requestEditorClose) await requestEditorClose();
        else close();
      });
      // Whether the person acted in the dialog since the current view began to load: then the focus stays theirs.
      let acted = false;
      /**
       * Focuses `target` once its view is ready: when the focus rests on nothing or on an element that went away (the
       * pressed Cancel, Save or Retry), or when it is still inside this frame and the person did not act meanwhile.
       * Nested prompts share the native <dialog>, so a prompt on top holds a focus outside the frame and keeps it.
       */
      const focusReady = (target: HTMLElement | null | undefined) => {
        const active = document.activeElement;
        const free = !active || active === document.body || !active.isConnected;
        if (target && (free || (!acted && frame?.contains(active)))) target.focus();
      };
      const openEditor = (request: AssistantSkillEditorRequest) => {
        acted = false;
        setEditor(request);
      };
      const toList = (changed: boolean) => {
        requestEditorClose = undefined;
        acted = false;
        setEditor(undefined);
        if (changed) setRefresh((value) => value + 1);
      };
      let back: string | undefined;
      // Whether the person acts while a view loads: a key or the pointer anywhere, also a Tab from a focus that rested on
      // nothing (its key reaches the page, not the frame). The dialog only listens; it handles nothing itself.
      const act = () => {
        acted = true;
      };
      for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, act, { capture: true });
      onCleanup(() => {
        for (const type of ["keydown", "pointerdown"]) document.removeEventListener(type, act, { capture: true });
      });
      return (
        <div class="dialog-fixed-frame flex min-h-0 flex-col overflow-hidden">
          <div
            ref={frame}
            class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--ui-radius-frame)] bg-[var(--k2b-surface)] [box-shadow:var(--ui-shadow-float)]"
          >
            <Show
              when={editor()}
              fallback={
                <section class="flex min-h-0 flex-1 flex-col" aria-labelledby="skill-link-list">
                  <header class="flex items-center gap-2 px-4 pt-3">
                    <h2 id="skill-link-list" class="min-w-0 flex-1 text-sm font-semibold text-primary">
                      {text("Skills")}
                    </h2>
                    <IconButton label={text("Close")} title={text("Close")} size="sm" onClick={() => close()}>
                      <i class="ti ti-x" aria-hidden="true" />
                    </IconButton>
                  </header>
                  <div class="flex min-h-0 flex-1 flex-col overflow-auto p-4">
                    <AssistantSkillsSettings
                      refreshKey={refresh()}
                      onOpenEditor={openEditor}
                      // The Skill that was open when its row is there, else the search: chosen once the list answered.
                      onReady={(skills) =>
                        focusReady(
                          skills.some((skill) => skill.id === back)
                            ? frame?.querySelector<HTMLElement>(`[data-skill="${CSS.escape(back!)}"]`)
                            : frame?.querySelector<HTMLElement>("input[type=search]"),
                        )
                      }
                    />
                  </div>
                </section>
              }
            >
              {(request) => (
                <AssistantSkillEditor
                  request={request()}
                  onBack={(changed) => {
                    back = request().skillId;
                    toList(changed);
                  }}
                  onClose={() => close()}
                  bindClose={(requestClose) => {
                    requestEditorClose = requestClose;
                  }}
                  onReady={() =>
                    focusReady(frame?.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), textarea:not([disabled])"))
                  }
                />
              )}
            </Show>
          </div>
        </div>
      );
    },
    { surface: "bare", header: false, size: "wide" },
  );
