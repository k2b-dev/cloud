import { IconButton, prompts } from "@k2b/ui";
import { createSignal, Show } from "solid-js";
import { AssistantSkillEditor, type AssistantSkillEditorRequest, AssistantSkillsSettings } from "./AssistantSkillsSettings";
import { assistantBrowserText } from "./ui-copy";

/**
 * Moves the focus to the first element `selectors` find in `root` once it is there: the list and the editor read first,
 * and a question that just closed (unsaved changes) hands its focus back a little later. The focus is set while it
 * rests on nothing or in this dialog, never taken from another dialog, and holds once it stayed a few frames.
 */
const focusWhenThere = (root: () => HTMLElement | undefined, selectors: readonly string[]) => {
  let frames = 0;
  let held = 0;
  const step = () => {
    const frame = root();
    const found = selectors.map((selector) => frame?.querySelector<HTMLElement>(selector)).find(Boolean);
    const active = document.activeElement;
    if (found && active === found) held++;
    else if (found && (!active || active === document.body || frame?.contains(active))) {
      held = 0;
      found.focus();
    }
    // About two seconds of frames; a read that takes longer leaves the focus in the dialog.
    if (held < 6 && ++frames < 120) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
};

/**
 * A Skill's Cloud link (`?skill=<id>`) opens that Skill's editor over the page or the side panel. Cancel and Save lead
 * to the list of Skills in the same dialog, on the page and in the panel alike; the list has its own head with a close
 * button and opens any Skill again. The focus follows: into the editor's first field, and back to the Skill that was
 * open (else the list's search). Escape and the backdrop ask about unsaved changes in the editor, as Cancel does.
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
      const openEditor = (request: AssistantSkillEditorRequest) => {
        setEditor(request);
        focusWhenThere(() => frame, ["input:not([type=hidden]):not([disabled])", "textarea:not([disabled])"]);
      };
      const toList = (from: AssistantSkillEditorRequest, changed: boolean) => {
        requestEditorClose = undefined;
        setEditor(undefined);
        if (changed) setRefresh((value) => value + 1);
        focusWhenThere(() => frame, [...(from.skillId ? [`[data-skill="${CSS.escape(from.skillId)}"]`] : []), "input[type=search]"]);
      };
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
                    <AssistantSkillsSettings refreshKey={refresh()} onOpenEditor={openEditor} />
                  </div>
                </section>
              }
            >
              {(request) => (
                <AssistantSkillEditor
                  request={request()}
                  onBack={(changed) => toList(request(), changed)}
                  onClose={() => close()}
                  bindClose={(requestClose) => {
                    requestEditorClose = requestClose;
                  }}
                />
              )}
            </Show>
          </div>
        </div>
      );
    },
    { surface: "bare", header: false, size: "wide" },
  );
