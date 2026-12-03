import { prompts } from "@k2b/ui";
import { createSignal, Show } from "solid-js";
import { AssistantSkillEditor, type AssistantSkillEditorRequest, AssistantSkillsSettings } from "./AssistantSkillsSettings";

/**
 * A Skill's Cloud link (`?skill=<id>`) opens that Skill's editor over the page or the side panel. Cancel and Save lead
 * to the list of Skills in the same dialog, on the page and in the panel alike, as Back led to the Skills tab before
 * Gustav's settings became a page; the list opens any Skill again. Closing keeps the page. Editor and list are still
 * v1's until the Skills tab's own port.
 */
export const openAssistantSkillLink = (skillId: string): Promise<void> =>
  prompts.dialog<void>(
    (close) => {
      const [editor, setEditor] = createSignal<AssistantSkillEditorRequest | undefined>({ skillId });
      const [refresh, setRefresh] = createSignal(0);
      return (
        <div class="dialog-fixed-frame flex min-h-0 flex-col overflow-hidden">
          <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--ui-radius-frame)] bg-[var(--k2b-surface)] [box-shadow:var(--ui-shadow-float)]">
            <Show
              when={editor()}
              fallback={
                <div class="flex min-h-0 flex-1 flex-col overflow-auto p-4">
                  <AssistantSkillsSettings refreshKey={refresh()} onOpenEditor={setEditor} />
                </div>
              }
            >
              {(request) => (
                <AssistantSkillEditor
                  request={request()}
                  onBack={(changed) => {
                    setEditor(undefined);
                    if (changed) setRefresh((value) => value + 1);
                  }}
                  onClose={() => close()}
                />
              )}
            </Show>
          </div>
        </div>
      );
    },
    { surface: "bare", header: false, size: "wide" },
  );
