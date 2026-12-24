import { apiClient } from "@k2b/cloud/clients/core";
import type { UserNotificationPreference, UserNotificationPreferencesResponse } from "@k2b/cloud/contracts";
import { listenPopState, navigate } from "@k2b/ssr/nav";
import { optimistic, query } from "@k2b/stdlib/solid";
import { Canvas, Empty, Illustration, Notice, Pane, useLocale, useToast } from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";
import { useNotificationMessages } from "./notification-messages";
import { NotificationTopics } from "./notifications.port";

export type NotificationAppMeta = { id: string; name: string };

export default function NotificationPreferencesSections(props: {
  initial: UserNotificationPreferencesResponse;
  apps: NotificationAppMeta[];
  path: string;
}) {
  const t = useAccountMessages();
  const labels = useNotificationMessages();
  const locale = useLocale();
  const toast = useToast();
  const endpoint = apiClient.me.notifications.preferences;
  const preferences = query.create({
    source: () => true,
    initial: { source: true, data: props.initial },
    load: async (_, { abortSignal }) => {
      const response = await endpoint.$get(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(labels().refreshFailed);
      return response.json();
    },
  });
  const failed = createMemo<boolean>((previous) => !!preferences.error() || (previous && preferences.refreshing()), false);
  const changes = optimistic.create<UserNotificationPreference>({
    key: (item) => item.id,
    onError: (_, failure) => toast(t().notificationPreferenceSaveFailed, { status: "bad", retry: () => void failure.retry() }),
  });

  // One reversible change per topic. Filtering a row out must not discard its save or restore stale switches.
  const update = (item: UserNotificationPreference, channels: string[] | null) => {
    const selectedChannels =
      channels ??
      item.recommendedChannels.filter((channel) => !item.requiredChannels.includes(channel) && !item.excludedChannels.includes(channel));
    changes.change(item.id, { selectedChannels, customized: channels !== null }, async (signal) => {
      const param = { definitionId: item.id };
      const target = endpoint[":definitionId"];
      const response =
        channels === null
          ? await target.$delete({ param }, { init: { signal } })
          : await target.$put({ param, json: { channels } }, { init: { signal } });
      if (!response.ok) throw new Error(t().notificationPreferenceSaveFailed);
      const saved = await response.json();
      toast(t().notificationPreferenceSaved, { status: "ok" });
      void preferences.invalidate();
      return { selectedChannels: saved.selectedChannels, customized: saved.customized };
    });
  };

  const names = new Map(props.apps.map((app) => [app.id, app.name]));
  const snapshot = () => preferences.data() ?? props.initial;
  const definitions = createMemo(() => new Map(snapshot().definitions.map((item) => [item.id, item])));
  const apps = createMemo(() =>
    [...new Set(snapshot().definitions.map((item) => item.appId))]
      .map((value) => ({ value, label: names.get(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label, locale())),
  );
  const topics = createMemo(() =>
    defineListQuery({
      key: "account-notifications",
      fields: { app: field.choice({ label: labels().app, options: apps(), multiple: false }) },
      search: { label: labels().search },
      sort: { fixed: { field: "app", direction: "asc", label: labels().app } },
    }),
  );
  const [path = "/me/notifications", ...parameters] = props.path.split("?");
  const [search, setSearch] = createSignal(parameters.join("?"));
  const filters = createMemo(() => topics().parse(search()).state);
  const apply = (next: ListQueryStateOf<ReturnType<typeof topics>> | undefined, replace = false) => {
    if (!next) return;
    const params = topics().serialize(next).toString();
    if (params === search()) return;
    setSearch(params);
    navigate(params ? `${path}?${params}` : path, { replace, state: history.state, scroll: "manual", viewTransition: false });
  };
  onMount(() => onCleanup(listenPopState(({ url }) => setSearch(url.searchParams.toString()))));
  const visible = createMemo(() => {
    const {
      filters: { app },
      search,
    } = filters();
    const term = search?.trim().toLocaleLowerCase(locale());
    const groups = new Map<string, string[]>();
    for (const item of definitions().values()) {
      if (app && app !== item.appId) continue;
      const name = names.get(item.appId) ?? item.appId;
      if (term && ![name, item.label, item.description].some((text) => text.toLocaleLowerCase(locale()).includes(term))) continue;
      const ids = groups.get(item.appId) ?? [];
      ids.push(item.id);
      groups.set(item.appId, ids);
    }
    return groups;
  });

  return (
    <Pane label={t().notifications}>
      <Show when={apps().length} fallback={<Empty illustration={<Illustration name="done" />} text={t().noConfigurableNotifications} />}>
        <Show when={failed()}>
          <Notice tone="bad" actions={[{ icon: "refresh", label: labels().retry, onClick: () => void preferences.refresh() }]}>
            {labels().refreshFailed}
          </Notice>
        </Show>
        <Canvas label={t().notifications}>
          <NotificationTopics
            apps={apps()}
            search={filters().search ?? ""}
            app={filters().filters.app}
            onSearch={(value) => apply(topics().set(filters(), "q", value), true)}
            onApp={(value) => apply(value ? topics().set(filters(), "app", value) : topics().clear(filters(), "app"))}
            clear={() => apply(topics().reset())}
            groups={visible()}
            item={(id) => changes.item(definitions().get(id)!)}
            available={snapshot().availableChannels}
            pending={changes.pending}
            update={update}
          />
        </Canvas>
      </Show>
    </Pane>
  );
}
