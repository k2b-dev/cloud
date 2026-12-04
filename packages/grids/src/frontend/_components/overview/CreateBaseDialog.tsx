import { navigateTo } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Check, Dialog, Field, Input, Notice, Select, Text } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { errorMessage } from "../utils/api-helpers";
import { overviewMessages } from "./messages";

export type BaseTemplate = {
  id: string;
  name: string;
  description: string;
  highlights: [string, string, string];
  icon: string;
};

/** The template the dialog starts with: `blank` for an empty base. */
export const BLANK = "blank";

/**
 * Creates a base, empty or from a template, and opens it. The address names the open dialog (`?new=`), so the page
 * opens it on the first picture and reload keeps it; `onClose` takes it out of the address again.
 */
export default function CreateBaseDialog(props: { start: string | null; templates: BaseTemplate[]; onClose: () => void }) {
  const locale = useLocale();
  const t = () => overviewMessages.resolve([locale()]).t;
  const known = (id: string | null) => (id && props.templates.some((template) => template.id === id) ? id : BLANK);
  const [choice, setChoice] = createSignal(known(props.start));
  const template = createMemo(() => props.templates.find((each) => each.id === choice()));
  const [name, setName] = createSignal(template()?.name ?? "");
  const [description, setDescription] = createSignal("");
  const [sampleData, setSampleData] = createSignal(true);
  const [submitted, setSubmitted] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let focused: Element | null = null;

  // Each opening starts from the template the address names; a template's name stands in until one is typed.
  createEffect(
    on(
      () => props.start,
      (start) => {
        if (start === null) return;
        setChoice(known(start));
        setName(template()?.name ?? "");
        setDescription("");
        setSampleData(true);
        setSubmitted(false);
        setError(null);
      },
    ),
  );
  const pick = (next: string) => {
    const before = template()?.name ?? "";
    setChoice(known(next));
    if (name() === before) setName(template()?.name ?? "");
  };
  const dirty = () => name() !== (template()?.name ?? "") || description().length > 0 || !sampleData();

  const close = async () => {
    if (createBase.loading()) return;
    if (
      dirty() &&
      !(await Dialog.confirm({
        title: t().discardTitle,
        description: t().discardDescription,
        confirm: t().discard,
        cancel: t().keepEditing,
      }))
    )
      return;
    props.onClose();
  };

  const createBase = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      setError(null);
      const chosen = template();
      const response = chosen
        ? await apiClient.templates[":templateId"].$post(
            {
              param: { templateId: chosen.id },
              json: { name: name().trim(), withSampleData: sampleData() },
            },
            { init: { signal: abortSignal } },
          )
        : await apiClient.bases.$post(
            { json: { name: name().trim(), description: description().trim() || null } },
            { init: { signal: abortSignal } },
          );
      if (!response.ok) throw new Error(await errorMessage(response, chosen ? t().createFromTemplateFailed : t().createBaseFailed));
      const base = await response.json();
      navigateTo(`/app/grids/${base.id}`);
      return new Promise<never>(() => {});
    },
    onError: (failure) => {
      setError(failure.message);
      // the fields take input again; the focus goes back to where the person was
      if (focused instanceof HTMLElement) focused.focus();
    },
  });
  const create = () => {
    setSubmitted(true);
    if (!name().trim() || createBase.loading()) return;
    focused = document.activeElement;
    return createBase.mutate();
  };
  const submitOnEnter = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !isComposingKey(event)) {
      event.preventDefault();
      void create();
    }
  };

  return (
    <Dialog
      title={template() ? t().createTemplate({ name: template()?.name ?? "" }) : t().newBase}
      open={props.start !== null}
      onOpenChange={(open) => {
        if (!open) void close();
      }}
      foot={
        <>
          <Button onClick={() => void close()} disabled={createBase.loading()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="plus" mutation={createBase} action={create} failed={false}>
            {t().createBase}
          </Button>
        </>
      }
    >
      <Show when={error()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
      {/* Creating ends on the new base's page: while it runs the fields take no edit, which would be lost. */}
      <Field
        label={t().template}
        name="template"
        hint={
          template()
            ? `${template()?.description} ${t().includes({ list: template()?.highlights.join(", ") ?? "" })}`
            : t().blankBaseDescription
        }
      >
        <Select
          value={choice()}
          onChange={pick}
          disabled={createBase.loading()}
          options={[{ value: BLANK, label: t().blankBase }, ...props.templates.map((each) => ({ value: each.id, label: each.name }))]}
        />
      </Field>
      <Field
        label={t().name}
        name="name"
        required
        hint={template() ? t().renameTemplateDescription : undefined}
        error={submitted() && !name().trim() ? t().requiredName : undefined}
      >
        <Input
          value={name()}
          onInput={setName}
          placeholder={t().baseNameExample}
          onKeyDown={submitOnEnter}
          disabled={createBase.loading()}
        />
      </Field>
      <Show
        when={template()}
        fallback={
          <Field label={t().description} name="description" optional={t().optional}>
            <Input multiline value={description()} onInput={setDescription} disabled={createBase.loading()} />
          </Field>
        }
      >
        <Check label={t().includeSampleData} checked={sampleData()} onChange={setSampleData} disabled={createBase.loading()} />
        <Text type="meta" muted>
          {t().includeSampleDataDescription}
        </Text>
      </Show>
    </Dialog>
  );
}
