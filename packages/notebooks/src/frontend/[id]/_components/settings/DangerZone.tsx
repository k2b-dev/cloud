import { navigateTo } from "@k2b/ssr/nav";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Button, Field, Input, Section, type Settings, useLocale } from "@k2b/ui/v2";
import { createSignal, onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readErrorMessage } from "./utils";

export function DangerZone(props: { settings: Settings; notebook: Notebook }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const mutation = mutations.create({
    mutation: async (_: void, { abortSignal }) => {
      const res = await apiClient[":id"].$delete(
        {
          param: { id: props.notebook.id },
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, t().deleteFailed));
    },
    onSuccess: () => navigateTo("/app/notebooks"),
  });
  onCleanup(mutation.abort);
  const [name, setName] = createSignal("");
  return (
    <Section title={t().deleteNotebook} summary={t().deleteDescription}>
      <Field name="delete-confirm" label={t().deletePrompt({ name: props.notebook.name })}>
        <Input value={name()} onInput={setName} />
      </Field>
      <Button
        danger
        mutation={mutation}
        failed={false}
        disabled={props.settings.dirty() || name() !== props.notebook.name}
        action={() => mutation.mutate(undefined)}
      >
        {t().deleteNotebook}
      </Button>
      {mutation.error()?.message}
    </Section>
  );
}
