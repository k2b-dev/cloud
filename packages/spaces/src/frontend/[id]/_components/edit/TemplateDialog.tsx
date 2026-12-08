import type { DateContext } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import type { ItemTemplateKind, SpaceItemTemplate, SpaceTag } from "@/contracts";
import { openDialog } from "../../../lib/open-dialog";
import { spaceMessages } from "../../messages";
import { browserTimeZone } from "../shared/item-form/templates";
import { TemplateForm, type TemplateSuggestions, type TemplateValue } from "./TemplatesSection";
import { readErrorMessage } from "./utils";

export type TemplateDialogOptions = {
  spaceId: string;
  kind: ItemTemplateKind;
  tags: SpaceTag[];
  /** The Space's templates as the page knows them, for the name check before saving. */
  templates: readonly SpaceItemTemplate[];
  dateConfig?: DateContext;
  locale: string;
  /** Values of an item saved as a template. */
  draft?: Parameters<typeof TemplateForm>[0]["draft"];
  suggestions?: TemplateSuggestions;
};

const sameName = (template: Pick<SpaceItemTemplate, "kind" | "name">, kind: ItemTemplateKind, name: string) =>
  template.kind === kind && template.name.trim().toLowerCase() === name.trim().toLowerCase();

/**
 * The template form as a dialog, where a "+" or an item's "…" opens it. Every failure keeps the input: a taken name
 * marks the field, a refusal says the right is gone, and an unclear failure offers to try again after checking that
 * the first try did not save after all. Resolves with the saved template, or null when the person cancels.
 */
export const openTemplateDialog = (options: TemplateDialogOptions): Promise<SpaceItemTemplate | null> => {
  const { t } = spaceMessages.resolve([options.locale]);
  return openDialog<SpaceItemTemplate | null>(options.locale, (finish) => {
    const toast = useToast();
    /** A saved template says so before the dialog leaves; a cancel closes quietly. */
    const close = (template: SpaceItemTemplate | null) => {
      if (template) toast(t.templateSaved({ name: template.name }), { status: "ok" });
      finish(template);
    };
    const [saveError, setSaveError] = createSignal<string>();
    const [nameTaken, setNameTaken] = createSignal(false);
    /** A failure whose outcome is unknown, such as a lost answer: the next try first looks for the template. */
    let unsure = false;
    const list = async (signal: AbortSignal): Promise<SpaceItemTemplate[] | null> => {
      const response = await apiClient[":id"].templates
        .$get({ param: { id: options.spaceId }, query: { kind: options.kind } }, { init: { signal } })
        .catch(() => null);
      return response?.ok ? response.json() : null;
    };
    const saveMutation = mutation.create({
      mutation: async (value: TemplateValue, { abortSignal }): Promise<SpaceItemTemplate> => {
        if (unsure) {
          // A lost answer may have saved: update that template instead of creating it again.
          const saved = (await list(abortSignal))?.find((template) => sameName(template, value.kind, value.name));
          if (saved) {
            const { kind: _kind, ...changes } = value;
            const updated = await apiClient[":id"].templates[":templateId"]
              .$patch({ param: { id: options.spaceId, templateId: saved.id }, json: changes }, { init: { signal: abortSignal } })
              .catch(() => null);
            if (updated?.ok) return updated.json();
            throw new Error(t.templateSaveFailed);
          }
        }
        const response = await apiClient[":id"].templates
          .$post({ param: { id: options.spaceId }, json: value }, { init: { signal: abortSignal } })
          .catch(() => null);
        if (response?.ok) return response.json();
        unsure = false;
        if (response?.status === 409) {
          const taken = (await list(abortSignal))?.some((template) => sameName(template, value.kind, value.name));
          if (taken) setNameTaken(true);
          throw new Error(taken ? t.templateNameTaken : await readErrorMessage(response, t.templateSaveFailed));
        }
        if (response?.status === 403 || response?.status === 404) throw new Error(t.templateNoPermission);
        if (response && response.status < 500) throw new Error(await readErrorMessage(response, t.templateSaveFailed));
        unsure = true;
        throw new Error(t.templateSaveFailed);
      },
      onSuccess: close,
      onError: (error) => {
        if (!nameTaken()) setSaveError(error.message);
      },
    });
    const save = async (value: TemplateValue) => {
      if (saveMutation.loading()) return;
      setSaveError(undefined);
      if (!unsure && options.templates.some((template) => sameName(template, value.kind, value.name))) {
        setNameTaken(true);
        return;
      }
      await saveMutation.mutate(value);
    };
    const title = options.draft ? t.saveAsTemplate : options.kind === "event" ? t.newEventTemplate : t.newTaskTemplate;
    return (
      <TemplateForm
        title={title}
        spaceId={options.spaceId}
        kind={options.kind}
        draft={options.draft}
        suggestions={options.suggestions}
        tags={options.tags}
        timeZone={options.dateConfig?.timeZone ?? browserTimeZone()}
        loading={saveMutation.loading()}
        mutation={saveMutation}
        saveError={saveError()}
        nameTaken={nameTaken()}
        onNameInput={() => setNameTaken(false)}
        variant="dialog"
        onCancel={() => close(null)}
        onSave={(value) => void save(value)}
      />
    );
  });
};
