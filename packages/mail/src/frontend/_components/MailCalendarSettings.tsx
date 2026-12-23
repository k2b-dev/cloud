import { mutation, query } from "@k2b/stdlib/solid";
import { createDraft, Empty, Failed, Illustration, Loading, Section, Select, Setting, type Settings, useLocale } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import { readApiError } from "./api-response";
import { mailRetry } from "./mail-failure-text";
import { mailSettingsMessages } from "./mail-settings-messages";

export default function MailCalendarSettings(props: { mailboxId: string; settings: Settings }) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const draft = createDraft<{ id: string | null }>({ id: null });
  const spaceId = () => draft.value().id;
  const savedSpaceId = () => draft.stored().id;
  const [items, setItems] = createSignal<Array<{ id: string; name: string; color: string }>>([]);

  // client-only: this panel mounts when the user opens settings or visits its tab.
  const destinations = query.create({
    enabled: () => !isServer,
    source: () => props.mailboxId,
    load: async (mailboxId: string, { abortSignal }: { abortSignal: AbortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["calendar-destinations"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadCalendarDestinations));
      return response.json();
    },
  });

  const save = mutation.create<void, void>({
    mutation: async (_input, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["calendar-destination"].$put(
        { param: { mailboxId: props.mailboxId }, json: { spaceId: spaceId() } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedSaveCalendarDestination));
      const data = await response.json();
      draft.saved({ id: data.selectedSpaceId });
      setItems(data.items);
    },
  });

  createEffect(
    on(destinations.data, (data) => {
      if (!data) return;
      setItems(data.items);
      const selected = data.items.some((item) => item.id === data.selectedSpaceId) ? data.selectedSpaceId : null;
      draft.saved({ id: selected });
    }),
  );
  onCleanup(save.abort);
  const label = (id: string | null) => items().find((item) => item.id === id)?.name ?? messages().noDefaultSpace;
  props.settings.add({
    changes: () =>
      spaceId() === savedSpaceId() ? [] : [messages().defaultSpace + " · " + label(savedSpaceId()) + " → " + label(spaceId())],
    discard: draft.discard,
    save: async () => {
      if ((await save.mutate()) !== "success") throw save.error();
    },
  });
  return (
    <Section title={messages().defaultDestination} summary={messages().defaultDestinationDescription}>
      <Show when={!destinations.loading()} fallback={<Loading rows={1} />}>
        <Show
          when={!destinations.error()}
          fallback={
            <Failed
              title={messages().spacesUnavailableTitle}
              titleLevel={4}
              {...mailRetry(locale())}
              onRetry={() => void destinations.refresh()}
            />
          }
        >
          <Show
            when={items().length}
            fallback={
              <Empty
                illustration={<Illustration name="lock" />}
                title={messages().noWritableSpacesTitle}
                titleLevel={4}
                text={messages().noWritableSpaces}
              />
            }
          >
            <Setting name="calendar" label={messages().defaultSpace} hint={messages().defaultSpaceDescription}>
              <Select
                value={spaceId() ?? ""}
                onChange={(value) => draft.set("id", value || null)}
                options={[
                  { value: "", label: messages().noDefaultSpace },
                  ...items().map((item) => ({ value: item.id, label: item.name })),
                ]}
              />
            </Setting>
          </Show>
        </Show>
      </Show>
    </Section>
  );
}
