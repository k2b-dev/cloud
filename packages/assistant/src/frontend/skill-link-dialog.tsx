import { prompts } from "@k2b/ui";
import { AssistantSkillEditor } from "./AssistantSkillsSettings";

/**
 * A Skill's Cloud link (`?skill=<id>`) opens that Skill's editor over the page or the side panel, as before Gustav's
 * settings became a page. Back leaves the editor for the settings' Skills tab where there is one (`onBack`); closing
 * keeps the page. The editor is still v1's until the Skills tab's own port.
 */
export const openAssistantSkillLink = (skillId: string, onBack: () => void): Promise<void> =>
  prompts.dialog<void>(
    (close) => (
      <div class="dialog-fixed-frame flex min-h-0 flex-col overflow-hidden">
        <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--ui-radius-frame)] bg-[var(--k2b-surface)] [box-shadow:var(--ui-shadow-float)]">
          <AssistantSkillEditor
            request={{ skillId }}
            onBack={() => {
              close();
              onBack();
            }}
            onClose={() => close()}
          />
        </div>
      </div>
    ),
    { surface: "bare", header: false, size: "wide" },
  );
