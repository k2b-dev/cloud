import { principalLabel } from "@k2b/cloud/access/ui";
import type { Principal } from "@k2b/cloud/contracts";
import type { ServiceAccountKind } from "@k2b/cloud/services";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Failed, List, Row, Section, Text } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { SavedQueriesPage, SavedQuery } from "../../service/saved-queries";
import { usePulseMessages } from "../use-messages";
import { QUERIES_PER_PAGE } from "../workspace/source-page";
import { useScreenMessages } from "./messages";

/** Who changed a saved query, as `resolveDisplayNames` names a person or an agent. */
export type QueryAuthor = { principal: Principal; displayName?: string; serviceAccountKind?: ServiceAccountKind };

/**
 * A saved query's mark tells what it reads, from the first view after FROM: measured values, events, states, the
 * hourly rollups or the sources; anything else keeps the plain code mark.
 */
const QUERY_MARKS: Record<string, { icon: string; color: string }> = {
  samples: { icon: "chart-line", color: "#2563eb" },
  rollups: { icon: "chart-bar", color: "#4f46e5" },
  series: { icon: "list-details", color: "#0891b2" },
  events: { icon: "bolt", color: "#d97706" },
  states: { icon: "toggle-right", color: "#7c3aed" },
  sources: { icon: "plug", color: "#059669" },
};
const queryMark = (sql: string) =>
  QUERY_MARKS[/\bFROM\s+([a-z_]+)/i.exec(sql)?.[1]?.toLowerCase() ?? ""] ?? { icon: "file-code", color: "#0d9488" };

/**
 * The saved queries of a base beside the SQL console (headless concept v3: "Konsole mit gespeicherten Abfragen"),
 * newest change first, one page at a time. A row opens the query in the console; the open one is marked.
 */
export function SavedQueries(props: {
  /** The page the address names; null when it could not be read. */
  page: SavedQueriesPage | null;
  offset: number;
  authors: Record<string, QueryAuthor>;
  timeZone: string;
  /** The query open in the console. */
  current?: string;
  queryHref: (queryId: string) => string;
  pageHref: (offset: number) => string;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const time = (value: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const author = (query: SavedQuery) => {
    const id = query.updatedBy ?? query.createdBy;
    const entry = id ? props.authors[id] : undefined;
    return entry ? principalLabel(entry, locale()) : undefined;
  };
  return (
    <Show when={props.page} fallback={<Failed text={t().sqlSavedLoadFailed} onRetry={() => location.reload()} />}>
      {(page) => (
        <Section icon="bookmark" title={words().queries} count={page().total}>
          <Show when={page().items.length > 0} fallback={<Text muted>{words().savedQueriesEmpty}</Text>}>
            <List label={words().queries}>
              <For each={page().items}>
                {(query) => (
                  <Row
                    mark={queryMark(query.sql)}
                    lines={[query.name, author(query) ? `${author(query)} · ${time(query.updatedAt)}` : time(query.updatedAt)]}
                    current={props.current === query.id}
                    href={props.queryHref(query.id)}
                  />
                )}
              </For>
            </List>
          </Show>
          <Show when={props.offset > 0 || page().nextOffset !== null}>
            <Bar
              start={
                <Text type="meta" muted>
                  {`${props.offset + 1}–${props.offset + page().items.length} / ${page().total}`}
                </Text>
              }
              end={
                <>
                  <Button
                    icon="chevron-left"
                    label={words().previousPage}
                    disabled={props.offset === 0}
                    href={props.offset > 0 ? props.pageHref(Math.max(0, props.offset - QUERIES_PER_PAGE)) : undefined}
                  />
                  <Button
                    icon="chevron-right"
                    label={words().nextPage}
                    disabled={page().nextOffset === null}
                    href={page().nextOffset !== null ? props.pageHref(page().nextOffset ?? 0) : undefined}
                  />
                </>
              }
            />
          </Show>
        </Section>
      )}
    </Show>
  );
}
