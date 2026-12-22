import { mutation } from "@k2b/stdlib/solid";
import { createSettings, Field, Input, openDialog, Section, SettingsDialog, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import { readErrorMessage } from "./api";
import { bookMessages } from "./book-messages";
import { directoryMessages } from "./directory-messages";

function NewBook(props: { close: (book?: string) => void }) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  const settings = createSettings();
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const create = mutation.create<{ id: string }, { name: string; description: string }>({
    mutation: async (json, { abortSignal }) => {
      const response = await apiClient.books.$post({ json }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().createBookFailed));
      return response.json();
    },
    onSuccess: (book) => props.close(book.id),
  });
  settings.add({
    changes: () => [...(name() ? [t().bookNameLabel] : []), ...(description() ? [t().descriptionLabel] : [])],
    invalid: () => !name().trim(),
    discard: () => {
      setName("");
      setDescription("");
    },
    save: async () => {
      if ((await create.mutate({ name: name().trim(), description: description().trim() })) !== "success") throw create.error();
    },
  });
  return (
    <SettingsDialog
      settings={settings}
      title={directoryMessages.resolve([locale()]).t.newBook}
      onClose={() => props.close()}
      tabs={[
        {
          id: "general",
          label: t().tabGeneral,
          icon: "address-book",
          content: () => (
            <Section title={t().tabGeneral}>
              <Field name="name" label={t().bookNameLabel} required>
                <Input value={name()} onInput={setName} />
              </Field>
              <Field name="description" label={t().descriptionLabel}>
                <Input multiline value={description()} onInput={setDescription} />
              </Field>
            </Section>
          ),
        },
      ]}
    />
  );
}
export const openNewBook = () => openDialog<string | undefined>((close) => <NewBook close={close} />);
