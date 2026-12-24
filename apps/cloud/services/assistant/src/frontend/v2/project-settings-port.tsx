import type { AiProject } from "@k2b/cloud/ai";
import { AiModelField } from "@k2b/cloud/ai/v2";
import { useLocale } from "@k2b/ui";
import type { Draft } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { createProjectSettings, ProjectFields } from "../AssistantProjectSettingsDialog";
import { ProjectAccess } from "../AssistantProjectSettingsDialog";
import { assistantV2Messages } from "./assistant-v2-messages";
import { PortField, PortTextField } from "./port-controls";

/** The linked project settings page shares its draft and save with the embedded access editor. */
export function ProjectSettingsBody(props: {
  project: AiProject;

  draft: Draft<ProjectFields>;
  settings: ReturnType<typeof createProjectSettings>;
}) {
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  const text = props.settings.text;
  const readOnly = () => props.project.permission === "read";
  const value = () => props.draft.value();
  const access = () => props.settings.access;
  return (
    <div class="gs">
      <section class="gs-sec" aria-labelledby="gs-general">
        <div class="gs-shead">
          <h2 id="gs-general">{t().settingsGeneral}</h2>
          <p class="gs-desc">{t().settingsGeneralHint}</p>
        </div>
        <div class="gs-fields">
          <PortField
            label={t().settingsName}
            required
            error={value().name.trim() ? undefined : t().settingsNameRequired}
            value={value().name}
            maxLength={120}
            disabled={readOnly()}
            onInput={(next) => props.draft.set("name", next)}
          />
          <PortField
            multiline
            rows={2}
            label={t().settingsDescription}
            value={value().description}
            maxLength={500}
            disabled={readOnly()}
            onInput={(next) => props.draft.set("description", next)}
          />
        </div>
      </section>

      <section class="gs-sec" aria-labelledby="gs-instructions">
        <div class="gs-shead">
          <h2 id="gs-instructions">{text("Instructions")}</h2>
          <p class="gs-desc">{t().settingsInstructionsHint}</p>
        </div>
        <div class="gs-fields gs-wide">
          <PortTextField
            multiline
            rows={4}
            label={text("Instructions")}
            value={value().instructions}
            maxLength={16_000}
            disabled={readOnly()}
            onInput={(next) => props.draft.set("instructions", next)}
          />
          <small class="gs-hint">{t().settingsInstructionsNote}</small>
        </div>
      </section>

      <section class="gs-sec" aria-labelledby="gs-model">
        <div class="gs-shead">
          <h2 id="gs-model">{t().settingsModel}</h2>
          <p class="gs-desc">{t().settingsModelHint}</p>
        </div>
        <div class="gs-fields">
          {/* Cloud's shared model field in its v2 form (`@k2b/cloud/ai/v2`) chooses among the models people may use. */}
          <AiModelField
            label={t().settingsModel}
            noneLabel={text("No Project default")}
            state={
              props.settings.models.data()
                ? { status: "ready", models: props.settings.models.data()! }
                : props.settings.models.error()
                  ? { status: "error" }
                  : { status: "loading" }
            }
            onRetry={() => void props.settings.models.refresh()}
            value={value().defaultModel}
            onChange={(model) => props.draft.set("defaultModel", model)}
            disabled={readOnly()}
          />
        </div>
      </section>

      <Show when={props.project.permission === "admin"}>
        <section class="gs-sec" aria-labelledby="gs-members">
          <div class="gs-shead">
            <h2 id="gs-members">
              {t().settingsMembers}
              <Show when={access().data()?.length}>{(count) => <em>{count()}</em>}</Show>
            </h2>
            <p class="gs-desc">{t().settingsMembersHint}</p>
          </div>
          <div class="gs-fields gs-wide">
            <ProjectAccess state={props.settings} project={props.project} />
          </div>
        </section>
      </Show>
    </div>
  );
}
