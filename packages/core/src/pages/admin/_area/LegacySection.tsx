import { coreClient } from "@k2b/cloud/clients/core";
import { formatDateTime } from "@k2b/cloud/shared";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Chip, Dialog, Notice, Section, Table, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, Show } from "solid-js";
import { settingsMessages } from "../settings/_components/messages";

/** A stored setting no app declares any more, as the server lists it. */
export type LegacySetting = { key: string; updatedAt: string | null; decryptable: boolean };
/** The same with its time worded by the server, so the first picture in the browser is the server's. */
export type LegacyRow = LegacySetting & { updated: string };

/**
 * The stored settings no app declares any more, read by the server with the page, and the deed that removes them after
 * one question. The list is read again after the deed.
 */
export default function LegacySection(props: { items: LegacyRow[] }) {
  const locale = useLocale();
  const t = () => settingsMessages.resolve([locale()]).t;
  const toast = useToast();
  const [items, setItems] = createSignal(props.items);
  const snapshot = query.create({
    source: () => true,
    initial: { source: true, data: props.items },
    load: async (_, { abortSignal }) => {
      const response = await coreClient.admin.core.settings.legacy.$get(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().loadLegacyFailed);
      return ((await response.json()) as LegacySetting[]).map((item) => ({
        ...item,
        updated: formatDateTime(item.updatedAt, { locale: locale() }),
      }));
    },
  });
  createEffect(() => {
    const current = snapshot.data();
    if (current) setItems(current);
  });
  const busy = () => cleanUpMutation.loading();
  const message = async (response: { json(): Promise<unknown> }, fallback: string) =>
    ((await response.json().catch(() => null)) as { message?: string } | null)?.message ?? fallback;

  const cleanUpMutation = mutation.create({
    onBefore: () => ({ intent: { items: items() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const count = intent.items.length;
      // k2b-ui gap: a destructive question asks with a red button once #4275 lands (danger: true).
      if (!(await Dialog.confirm({ title: t().cleanUpConfirm({ count }), confirm: t().cleanUp }))) return;

      const response = await coreClient.admin.core.settings.legacy.$delete(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await message(response, t().cleanUpFailed));
      const { deleted } = (await response.json()) as { deleted: string[] };
      setItems((current) => current.filter((item) => !deleted.includes(item.key)));
      toast(t().legacyDeleted({ count: deleted.length }), { status: "ok" });
      void snapshot.refresh();
    },
    onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
  });
  const cleanUp = async () => cleanUpMutation.mutate();

  return (
    <Section
      icon="database-off"
      title={t().legacySettings}
      count={items().length}
      summary={t().legacySettingsDescription}
      actions={[{ label: t().cleanUp, icon: "trash", onClick: () => void cleanUp(), disabled: busy() || items().length === 0 }]}
    >
      <Show when={snapshot.error()}>{(error) => <Notice tone="bad">{error().message}</Notice>}</Show>
      <Table
        label={t().legacySettings}
        rows={items()}
        loading={snapshot.loading() || snapshot.refreshing() ? { rows: items().length, lines: 1 } : false}
        rowKey={(row) => row.key}
        empty={{ icon: "circle-check", text: t().noLegacySettings }}
        phone={(row) => ({ lines: [row.key, row.updated] })}
        columns={[
          { title: t().key, width: { min: 200, default: 320 }, cell: (row) => row.key },
          {
            title: t().status,
            width: { min: 120, default: 140 },
            cell: (row) => <Chip status={row.decryptable ? "warn" : "bad"}>{row.decryptable ? t().unregistered : t().unreadable}</Chip>,
          },
          { title: t().updated, align: "end", cell: (row) => row.updated, drop: true },
        ]}
      />
    </Section>
  );
}
