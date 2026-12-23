import { formatDateTime } from "@k2b/cloud/shared";
import { swapPage } from "@k2b/ssr/nav";
import { Button, Input, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { AI_AREA_PATH } from "./area";
import type { AiContentMessages } from "./content-messages";
import { type AiTablePage, createAiTable } from "./table-pages";

type ContentQuery = { page: string; perPage: string; search?: string };

/** Use the request's time zone for new entries too. Detail actions use the server's selected row. */
export function createContentTable<T extends { shortId: string; updatedAt: string; createdAt: string }>(
  data: { page: number; perPage: number; total: number; timeZone?: string; search: string },
  items: (NoInfer<T> & { updated: string; created: string })[],
  read: (query: ContentQuery, signal: AbortSignal) => Promise<AiTablePage<T> | { status: number }>,
) {
  const locale = useLocale();
  const word = (iso: string) => formatDateTime(iso, { locale: locale(), timeZone: data.timeZone });
  const { page, perPage, total } = data;
  return createAiTable(
    { page, perPage, total, items },
    (row) => row.shortId,
    async (next, signal) => {
      const result = await read({ page: String(next), perPage: String(perPage), search: data.search || undefined }, signal);
      if ("status" in result) return result;
      return {
        page: result.page,
        perPage: result.perPage,
        total: result.total,
        items: result.items.map((row) => ({ ...row, updated: word(row.updatedAt), created: word(row.createdAt) })),
      };
    },
  );
}

/** Where a list of the AI area's shared content stands: its section, search, page and the open entry. */
export type ContentAddress = { sec: "skills" | "projects"; search: string; page: number; open?: string | null };

/** The address of a list place; the open entry's key is `skill` or `project`, page 1 and an empty search stay out. */
export const contentHref = (address: ContentAddress): string => {
  const params = new URLSearchParams({ sec: address.sec });
  if (address.search) params.set("search", address.search);
  if (address.page > 1) params.set("page", String(address.page));
  if (address.open) params.set(address.sec === "skills" ? "skill" : "project", address.open);
  return `${AI_AREA_PATH}?${params}`;
};

/**
 * The list's search in the head. Enter sends `search` with the section also without JavaScript (a GET form); where the
 * island runs it loads the first page of the matches. Escape in a filled field shows everything again.
 */
export const ContentSearch = (props: { address: ContentAddress; label: string; placeholder: string }) => {
  const search = (text: string) => void swapPage(contentHref({ sec: props.address.sec, search: text.trim(), page: 1 }), { replace: true });
  return (
    <Input
      type="search"
      icon="search"
      name="search"
      label={props.label}
      placeholder={props.placeholder}
      value={props.address.search}
      send={{ action: AI_AREA_PATH, params: [["sec", props.address.sec]], onSearch: search }}
      onKeyDown={(event) => {
        if (event.isComposing) return;
        const input = event.currentTarget as HTMLInputElement;
        if (event.key === "Escape" && input.value) {
          input.value = "";
          search("");
        }
      }}
    />
  );
};

export const ContentStart = (props: { address: ContentAddress; t: AiContentMessages }) => (
  <Show when={props.address.page > 1}>
    <Button variant="ghost" icon="chevrons-up" href={contentHref({ ...props.address, open: null, page: 1 })}>
      {props.t.firstPage}
    </Button>
  </Show>
);
