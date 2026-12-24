import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Failed, Illustration, type NavProps, Pane } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import { mailPageMessages } from "../../pages-messages";
import { mailRetry } from "../mail-failure-text";

type Batch<Row> = { rows: Row[]; nextCursor: string | null };

/** A denied continuation invalidates every loaded batch. A failed request leaves them available for retry. */
export function createAdminPages<Row>(
  source: string,
  initial: Batch<Row>,
  key: (row: Row) => string,
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<Batch<Row> | null>,
) {
  const paging = query.createInfinite<string, Batch<Row> | null, string>({
    source: () => source,
    initial: { source, pages: [{ rows: initial.rows, nextCursor: initial.nextCursor }] },
    loadPage: (_source, { cursor, abortSignal }) => load(cursor, abortSignal),
    getNextCursor: (batch) => batch?.nextCursor ?? null,
  });
  const denied = () => paging.pages().includes(null);
  const rows = createMemo(() => {
    const seen = new Map<string, Row>();
    for (const batch of paging.pages()) {
      if (!batch) return [];
      for (const row of batch.rows) seen.set(key(row), row);
    }
    return [...seen.values()];
  });
  return { paging, rows, denied };
}

export function MailAdminAccessLost(props: { nav: NavProps }) {
  const locale = useLocale();
  const t = () => mailPageMessages.resolve([locale()]).t;
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().breadcrumbMail}>
        <Failed
          illustration={<Illustration name="lock" />}
          title={t().adminAccessLostTitle}
          {...mailRetry(locale(), t().adminAccessLost)}
          onRetry={() => void swapPage(location.href)}
        />
      </Pane>
    </AdminWorkspace>
  );
}
