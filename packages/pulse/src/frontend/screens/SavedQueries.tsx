import { principalLabel } from "@k2b/cloud/access/ui";
import type { Principal } from "@k2b/cloud/contracts";
import type { ServiceAccountKind } from "@k2b/cloud/services";
import { useLocale } from "@k2b/ui";
import { Menu, type MenuEntry } from "@k2b/ui/v2";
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
 * The saved queries of a base as the console's "Gespeicherte Abfragen" menu (headless concept v3, image 11), newest
 * change first, one page of QUERIES_PER_PAGE at a time: each entry opens its query, the open one carries the tick, and
 * "Neuere" and "Ältere" lead to the next page of them (`?queries=`), so the menu never holds more than one page.
 */
export function SavedQueriesMenu(props: {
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
  const date = (value: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, dateStyle: "short" }).format(new Date(value));
  const author = (query: SavedQuery) => {
    const id = query.updatedBy ?? query.createdBy;
    const entry = id ? props.authors[id] : undefined;
    return entry ? principalLabel(entry, locale()) : undefined;
  };
  const items = (): MenuEntry[] => {
    const page = props.page;
    if (!page) return [{ label: t().sqlSavedLoadFailed, icon: "alert-circle", disabled: true }];
    if (page.items.length === 0) return [{ label: words().savedQueriesEmpty, disabled: true }];
    return [
      ...page.items.map((query) => ({
        label: query.name,
        icon: queryMark(query.sql).icon,
        color: queryMark(query.sql).color,
        meta: author(query) ?? date(query.updatedAt),
        href: props.queryHref(query.id),
        ...(props.current === query.id ? { checked: true } : {}),
      })),
      ...(props.offset > 0 || page.nextOffset !== null ? ["separator" as const] : []),
      ...(props.offset > 0
        ? [{ label: words().newerQueries, icon: "chevron-up", href: props.pageHref(Math.max(0, props.offset - QUERIES_PER_PAGE)) }]
        : []),
      ...(page.nextOffset !== null
        ? [
            {
              label: words().olderQueries({ from: props.offset + page.items.length + 1, total: page.total }),
              icon: "chevron-down",
              href: props.pageHref(page.nextOffset),
            },
          ]
        : []),
    ];
  };
  return (
    <Menu icon="bookmark" items={items()}>
      {words().queries}
    </Menu>
  );
}
