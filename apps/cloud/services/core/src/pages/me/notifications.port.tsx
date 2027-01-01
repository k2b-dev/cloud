// Konto V5, Benachrichtigungen. The topic matrix and the side column use notifications.port.css.
import type { UserNotificationPreference } from "@k2b/cloud/contracts";
import { Button, Check, Empty, Icon, Illustration, Input, Select, tipText, useLocale } from "@k2b/ui/v2";
import { createMemo, For, type JSX, Show } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";
import { useNotificationMessages } from "./notification-messages";
import { notificationChannelAvailability, notificationChannelMeta } from "./notification-ui";

type Topics = {
  apps: { value: string; label: string }[];
  app?: string;
  search: string;
  onSearch: (value: string) => void;
  onApp: (value: string) => void;
  clear: () => void;
  groups: Map<string, string[]>;
  item: (id: string) => UserNotificationPreference;
  available: string[];
  pending: (id: string) => boolean;
  update: (item: UserNotificationPreference, channels: string[] | null) => void;
};

const columns = ["browser", "email"];
const channelsFor = (item: UserNotificationPreference, available: string[]) => [
  ...new Set([...available, ...item.requiredChannels, ...item.recommendedChannels, ...item.selectedChannels]),
];

const Topic = (props: { topics: Topics; id: string; columns: string[] }) => {
  const t = useAccountMessages();
  const locale = useLocale();
  const item = createMemo(() => props.topics.item(props.id));
  const channels = createMemo(() => channelsFor(item(), props.topics.available));
  const extra = () => channels().filter((channel) => !columns.includes(channel));
  const busy = () => props.topics.pending(props.id);
  const meta = (channel: string) => notificationChannelMeta(channel, locale());
  const availability = (channel: string) =>
    notificationChannelAvailability(
      props.topics.available.includes(channel),
      locale(),
      item().excludedChannels.includes(channel) ? item().excludedReason : undefined,
    );
  const reasons = createMemo(() =>
    [
      ...new Set(
        channels()
          .map((channel) => availability(channel).description)
          .filter(Boolean),
      ),
    ].join(" "),
  );
  const control = (channel: string) => {
    const label = () => `${item().label} · ${meta(channel).label}`;
    const selected = () => item().selectedChannels.includes(channel) && !item().excludedChannels.includes(channel);
    const toggle = (enabled: boolean) => {
      const next = item().selectedChannels.filter(
        (value) => value !== channel && props.topics.available.includes(value) && !item().excludedChannels.includes(value),
      );
      if (enabled) next.push(channel);
      props.topics.update(item(), next);
    };
    return (
      <Show when={channels().includes(channel)} fallback="–">
        <Show
          when={!item().requiredChannels.includes(channel)}
          fallback={
            <span data-k2-tip={tipText(t().requiredChannel({ label: meta(channel).label }))}>
              <Icon name="lock" label={t().requiredChannel({ label: label() })} />
            </span>
          }
        >
          <Check
            switch
            labelHidden
            label={label()}
            checked={selected()}
            disabled={busy() || item().excludedChannels.includes(channel) || !availability(channel).enabled}
            onChange={toggle}
          />
        </Show>
      </Show>
    );
  };
  return (
    <div class="topic-row">
      <div class="topic-copy">
        <span>{item().label}</span>
        <div class="topic-description">{item().description}</div>
        <Show when={reasons()}>
          <div class="topic-description">{reasons()}</div>
        </Show>
        <Show when={channels().length === 0}>
          <div class="topic-description">{t().noDeliveryChannel}</div>
        </Show>
        <Show when={extra().length}>
          <div class="extra-channels">
            <For each={extra()}>
              {(channel) => (
                <span class="extra-channel">
                  {meta(channel).label}
                  {control(channel)}
                </span>
              )}
            </For>
          </div>
        </Show>
      </div>
      <Show when={item().customized}>
        <Button
          variant="ghost"
          icon="restore"
          label={`${t().useAppDefault} · ${item().label}`}
          disabled={busy()}
          onClick={() => props.topics.update(item(), null)}
        />
      </Show>
      <For each={props.columns}>{(channel) => <span class="topic-channel">{control(channel)}</span>}</For>
    </div>
  );
};

export function NotificationTopics(props: Topics) {
  const t = useAccountMessages();
  const labels = useNotificationMessages();
  const locale = useLocale();
  const shown = createMemo(() => props.apps.map((app) => app.value).filter((app) => props.groups.has(app)));
  return (
    <div class="me-notifications" data-port="">
      <div class="topic-search">
        <Input
          type="search"
          icon="search"
          label={labels().search}
          placeholder={labels().search}
          name="q"
          value={props.search}
          onInput={props.onSearch}
          send={{
            action: "/me/notifications",
            params: props.app ? [["app", props.app]] : [],
            onSearch: props.onSearch,
            clearOnEscape: true,
          }}
        />
        <div class="topic-app">
          <Select
            label={labels().app}
            value={props.app ?? ""}
            options={[{ value: "", label: t().all }, ...props.apps]}
            onChange={props.onApp}
          />
        </div>
      </div>
      <For
        each={shown()}
        fallback={
          <Empty
            illustration={<Illustration name="search" />}
            text={labels().noMatch}
            inlineAction={{ label: labels().showAll, onClick: props.clear }}
          />
        }
      >
        {(app) => {
          const ids = () => props.groups.get(app) ?? [];
          const activeColumns = createMemo(() =>
            columns.filter(
              (channel) =>
                props.available.includes(channel) || ids().some((id) => channelsFor(props.item(id), props.available).includes(channel)),
            ),
          );
          return (
            <section class="topic-group">
              <div class="topic-head">
                <h2>{props.apps.find((item) => item.value === app)?.label}</h2>
                <For each={activeColumns()}>
                  {(channel) => {
                    const meta = () => notificationChannelMeta(channel, locale());
                    return (
                      <span class="topic-channel">
                        <span class="topic-symbol">
                          <Icon name={meta().icon.replace(/^ti ti-/, "")} />
                        </span>
                        {meta().label}
                      </span>
                    );
                  }}
                </For>
              </div>
              <For each={ids()}>{(id) => <Topic topics={props} id={id} columns={activeColumns()} />}</For>
            </section>
          );
        }}
      </For>
    </div>
  );
}

/** `id` is the anchor of a link to this section; unique on the page. */
export function NotificationSection(props: { id?: string; title: string; icon?: string; children: JSX.Element }) {
  return (
    <section class="topic-group" data-port="" id={props.id}>
      <div class="side-heading">
        <Show when={props.icon}>{(icon) => <Icon name={icon()} tone="subtle" />}</Show>
        <h2>{props.title}</h2>
      </div>
      {props.children}
    </section>
  );
}

export function NotificationRow(props: { title: string; description: string; icon?: string; children: JSX.Element }) {
  return (
    <div class="side-row" data-port="">
      <Show when={props.icon}>{(icon) => <Icon name={icon()} tone="subtle" />}</Show>
      <div class="topic-copy">
        {props.title}
        <div class="topic-description">{props.description}</div>
      </div>
      {props.children}
    </div>
  );
}
