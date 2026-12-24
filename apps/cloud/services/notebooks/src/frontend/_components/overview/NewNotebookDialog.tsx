import { swapPage } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Dialog, Field, Input, Loading, Notice, Select } from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { notebooksPageMessages } from "../../messages";

/** A built-in template as the server lists it (`GET /api/notebooks/templates`). */
export type TemplateSummary = { id: string; name: string; description: string; icon: string };

/** Where a new notebook starts: blank (with the welcome note), or from a template, the given one or the first. */
export type NewNotebookSource = { kind: "blank" } | { kind: "template"; templateId?: string };

/** What the server keeps of a name and a description (CreateNotebookSchema, InstantiateTemplateSchema in api). */
const NAME_MAX = 100;
const DESCRIPTION_MAX = 500;

/** The server's own words for a refused request, else the fixed sentence. */
const reasonOf = async (response: Pick<Response, "json">, fallback: string) => {
  const body: unknown = await response.json().catch(() => null);
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" && body.message
    ? body.message
    : fallback;
};

/**
 * The one way to make a notebook, on the start page and from the notebook switcher: blank with its name (and a
 * description), or from a template, which may keep the template's name. The new notebook opens after. A refusal or an
 * answer that is no notebook says so in the dialog, which stays open and usable.
 */
export default function NewNotebookDialog(props: {
  templates: readonly TemplateSummary[];
  loading?: boolean;
  retry?: () => void;
  source: NewNotebookSource | null;
  onClose: () => void;
  onLeave: () => void;
}) {
  const locale = useLocale();
  const t = () => notebooksPageMessages.resolve([locale()]).t;
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [templateId, setTemplateId] = createSignal("");
  // A document navigation can return before the browser leaves. Keep the closing form locked throughout that gap.
  const [leaving, setLeaving] = createSignal(false);
  const busy = () => leaving() || createNotebook.loading();
  // a refusal without a field stands under the fields; what is wrong with a field stands at that field
  const [failed, setFailed] = createSignal<string | null>(null);
  const [nameError, setNameError] = createSignal<string | undefined>();
  const [descriptionError, setDescriptionError] = createSignal<string | undefined>();
  // whether the person wrote a name of their own: until then the name is the chosen template's
  let named = false;
  const [blank, setBlank] = createSignal(false);
  // a new start opens on the template it was opened for, with its name ready to keep or change
  createEffect(
    on(
      () => props.source,
      (source) => {
        setBlank(false);
        if (!source) return;
        setLeaving(false);
        const chosen = source.kind === "template" ? (source.templateId ?? props.templates[0]?.id ?? "") : "";
        named = false;
        setName(props.templates.find((candidate) => candidate.id === chosen)?.name ?? "");
        setDescription("");
        setFailed(null);
        setNameError(undefined);
        setDescriptionError(undefined);
        setTemplateId(chosen);
      },
    ),
  );
  const fromTemplate = () => props.source?.kind === "template" && !blank();
  createEffect(() => {
    const first = props.templates[0];
    if (!fromTemplate() || templateId() || !first) return;
    setTemplateId(first.id);
    if (!named) setName(first.name);
  });
  const template = () => (fromTemplate() ? props.templates.find((candidate) => candidate.id === templateId()) : undefined);
  const blankAction = () => ({
    label: t().blankNotebook,
    onClick: () => {
      setBlank(true);
    },
  });
  const close = () => {
    if (!busy()) props.onClose();
  };
  const create = async () => {
    if (!props.source || busy()) return;
    const chosen = template();
    if (fromTemplate() && !chosen) return;
    if (!fromTemplate() && !name().trim()) {
      setNameError(t().nameRequired);
      return;
    }
    // the server keeps at most 100 characters of a name and 500 of a description (api/index.ts); say so here instead
    // of a refusal. k2b-ui gap: the v2 Input takes no maxLength.
    if (name().trim().length > NAME_MAX) {
      setNameError(t().nameTooLong({ max: NAME_MAX }));
      return;
    }
    if (!fromTemplate() && description().trim().length > DESCRIPTION_MAX) {
      setDescriptionError(t().descriptionTooLong({ max: DESCRIPTION_MAX }));
      return;
    }
    void createNotebook.mutate({ chosen, name: name().trim(), description: description().trim() });
  };
  const createNotebook = mutation.create({
    mutation: async (intent: { chosen: TemplateSummary | undefined; name: string; description: string }, { abortSignal }) => {
      const fallback = intent.chosen ? t().createFromTemplateFailed : t().createFailed;
      setFailed(null);
      try {
        const response = await (intent.chosen
          ? apiClient.templates[":templateId"].$post(
              { param: { templateId: intent.chosen.id }, json: { name: intent.name || undefined } },
              { init: { signal: abortSignal } },
            )
          : apiClient.index.$post(
              { json: { name: intent.name, description: intent.description || undefined } },
              { init: { signal: abortSignal } },
            )
        ).catch(() => {
          throw new Error(fallback);
        });
        if (!response.ok) throw new Error(await reasonOf(response, fallback));
        const created: unknown = await response.json().catch(() => null);
        if (!created || typeof created !== "object" || !("id" in created) || typeof created.id !== "string") throw new Error(fallback);
        setLeaving(true);
        props.onLeave();
        await swapPage(`/app/notebooks/${created.id}`);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(fallback);
        setFailed(failure.message);
        throw failure;
      }
    },
  });
  return (
    <Dialog
      title={t().newNotebook}
      open={props.source !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      foot={
        <>
          <Button onClick={close} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            icon="plus"
            mutation={createNotebook}
            busy={leaving()}
            failed={false}
            disabled={fromTemplate() && !template()}
            action={() => void create()}
          >
            {t().create}
          </Button>
        </>
      }
    >
      <Show when={fromTemplate()}>
        <Show
          when={props.templates.length > 0}
          fallback={
            <Show when={!props.loading} fallback={<Loading rows={2} lines={1} />}>
              <Notice
                tone="bad"
                icon="alert-circle"
                actions={props.retry ? [{ label: t().retry, onClick: props.retry }, blankAction()] : [blankAction()]}
              >
                {t().templatesLoadFailed}
              </Notice>
            </Show>
          }
        >
          <Field name="template" label={t().template} hint={template()?.description}>
            <Select
              options={props.templates.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
              value={templateId()}
              disabled={busy()}
              onChange={(value) => {
                // the request in flight makes the template it was sent for
                if (busy()) return;
                setTemplateId(value);
                if (!named) setName(template()?.name ?? "");
                setFailed(null);
              }}
            />
          </Field>
        </Show>
      </Show>
      <Field name="name" label={t().name} required={!fromTemplate()} error={nameError()}>
        <Input
          value={name()}
          placeholder={template()?.name ?? t().notebookName}
          disabled={busy()}
          onInput={(value) => {
            named = true;
            setName(value);
            setNameError(undefined);
            setFailed(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingKey(event)) void create();
          }}
        />
      </Field>
      <Show when={!fromTemplate()}>
        <Field name="description" label={t().description} error={descriptionError()}>
          <Input
            multiline
            value={description()}
            placeholder={t().optionalDescription}
            disabled={busy()}
            onInput={(value) => {
              setDescription(value);
              setDescriptionError(undefined);
            }}
          />
        </Field>
      </Show>
      <Show when={failed()}>
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}
