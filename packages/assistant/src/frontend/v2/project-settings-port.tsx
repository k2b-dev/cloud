import { principalLabel } from "@k2b/cloud/access/ui";
import type { AiProject } from "@k2b/cloud/ai";
import { AiModelField } from "@k2b/cloud/ai/ui";
import { useLocale } from "@k2b/ui";
import type { Draft } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { createProjectSettings, ProjectFields } from "../AssistantProjectSettingsDialog";
import { assistantV2Messages } from "./assistant-v2-messages";

const initials = (name: string) =>
  name
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("") || "?";

/**
 * A Project's settings as the view "Einstellungen" of its object head, ported from the approved mockup
 * (cloud-dev/v2-assistant-mockup v2, screen 5 "Projekt-Einstellungen": taste.css `.sec`, `.shead`, `.desc`, `.field`,
 * `.rows`, `.r`, `.av`): sections with their words on the left and their fields on the right. The fields write into
 * the page's draft; the Project's head saves and discards it with the `UnsavedBar`. Members are listed; "Einladen"
 * opens Cloud's access dialog, where roles change. Styles: `styles/project.port.css` (`.gs`).
 */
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
          <label class="gs-label">
            <span>{t().settingsName}</span>
            <input
              class="gs-field"
              value={value().name}
              maxLength={120}
              required
              disabled={readOnly()}
              aria-invalid={value().name.trim() ? undefined : "true"}
              onInput={(event) => props.draft.set("name", event.currentTarget.value)}
            />
            <Show when={!value().name.trim()}>
              <small class="gs-error">{t().settingsNameRequired}</small>
            </Show>
          </label>
          <label class="gs-label">
            <span>{t().settingsDescription}</span>
            <textarea
              class="gs-field gs-area"
              rows={2}
              value={value().description}
              maxLength={500}
              disabled={readOnly()}
              onInput={(event) => props.draft.set("description", event.currentTarget.value)}
            >
              {/* the saved words as content too: the server writes a textarea's `value` as an attribute, which browsers
                  ignore, so without it the field stood empty until the page came alive */}
              {props.draft.stored().description}
            </textarea>
          </label>
        </div>
      </section>

      <section class="gs-sec" aria-labelledby="gs-instructions">
        <div class="gs-shead">
          <h2 id="gs-instructions">{text("Instructions")}</h2>
          <p class="gs-desc">{t().settingsInstructionsHint}</p>
        </div>
        <div class="gs-fields gs-wide">
          <textarea
            class="gs-field gs-area"
            rows={4}
            aria-labelledby="gs-instructions"
            value={value().instructions}
            maxLength={16_000}
            disabled={readOnly()}
            onInput={(event) => props.draft.set("instructions", event.currentTarget.value)}
          >
            {props.draft.stored().instructions}
          </textarea>
          <small class="gs-hint">{t().settingsInstructionsNote}</small>
        </div>
      </section>

      <section class="gs-sec" aria-labelledby="gs-model">
        <div class="gs-shead">
          <h2 id="gs-model">{t().settingsModel}</h2>
          <p class="gs-desc">{t().settingsModelHint}</p>
        </div>
        <div class="gs-fields">
          {/* Cloud's shared model field (`@k2b/cloud/ai/ui`) chooses among the models people may use. */}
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
            <button type="button" class="gs-btn" onClick={props.settings.runEditAccess}>
              <i class="ti ti-user-plus" aria-hidden="true" />
              {t().settingsInvite}
            </button>
          </div>
          <div class="gs-fields gs-wide">
            <Show
              when={access().data()}
              fallback={
                <Show when={access().error()} fallback={<p class="gs-none">{t().settingsMembersLoading}</p>}>
                  {(error) => (
                    <p class="gs-none" role="alert">
                      {text("Could not load access")} {error().message}{" "}
                      <button type="button" class="gs-link" onClick={() => void access().refresh()}>
                        {text("Retry")}
                      </button>
                    </p>
                  )}
                </Show>
              }
            >
              {(entries) => (
                <ul class="gs-rows">
                  <For each={entries()}>
                    {(entry) => {
                      const name = () => principalLabel(entry, locale());
                      return (
                        <li class="gs-r">
                          <span class="gs-av" aria-hidden="true">
                            {initials(name())}
                          </span>
                          <span class="gs-main">
                            <span class="gs-nm">{name()}</span>
                          </span>
                          <span class="gs-role">{t().settingsRole({ level: entry.permission })}</span>
                        </li>
                      );
                    }}
                  </For>
                </ul>
              )}
            </Show>
          </div>
        </section>
      </Show>
    </div>
  );
}
