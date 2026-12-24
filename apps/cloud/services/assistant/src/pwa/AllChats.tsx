import type { AiConversation, AiConversationPage, AiOpenQuestion } from "@k2b/cloud/ai";
import { Link, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { Button, Placeholder, TextInput, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { assistantApi } from "../api/client";
import { calendarDaysBefore } from "../frontend/chat-sidebar-model";
import { pwaMessages } from "./messages";
import { archiveHref } from "./paths";
import { ChatRows, SkeletonRows } from "./rows";

/** Chats per page, as the web's list of all chats. */
export const ALL_CHATS_PAGE = 20;
/** Typing settles this long before a search runs. */
const SEARCH_DELAY_MS = 250;

/**
 * What the server read for the address: the first page and how many chats the archive holds. `undefined` when the
 * list opened in place and loads now; `null` when the read failed.
 */
export type AllChatsSnapshot = { query: string; page?: AiConversationPage | null; archived?: number | null };

type Section = { key: string; title: string; chats: AiConversation[] };

/**
 * Every chat of the person, newest first and pinned ones on top, or the archive. Older chats load while scrolling.
 * The search field keeps the query in the address; offline the list stays readable and the reserved line under the
 * field says why searching waits.
 */
export function AllChats(props: {
  archived: boolean;
  initial: AllChatsSnapshot;
  questions: readonly AiOpenQuestion[];
  selected: string | null;
  now: string;
  timeZone: string;
  online: boolean;
  onOpen: (chat: Pick<AiConversation, "id">, event: LinkNavigateEvent) => void;
  onQueryChange: (query: string) => void;
  onArchive: (event: LinkNavigateEvent) => void;
  /** Bumped by the part when chats change, such as through live updates or an archived chat. */
  revision: number;
}) {
  const locale = useLocale();
  const t = () => pwaMessages.resolve([locale()]).t;
  // Read once: the list starts from it and then reads for itself.
  const initial = props.initial;
  const [query, setQuery] = createSignal(initial.query);
  const [searched, setSearched] = createSignal(initial.query);
  const [chats, setChats] = createSignal<AiConversation[]>(initial.page?.items ?? []);
  const [hasNext, setHasNext] = createSignal(initial.page?.hasNext ?? false);
  const [total, setTotal] = createSignal(initial.page?.total ?? 0);
  const [state, setState] = createSignal<"ready" | "loading" | "failed">(
    initial.page ? "ready" : initial.page === undefined ? "loading" : "failed",
  );
  const [archivedCount, setArchivedCount] = createSignal(initial.archived ?? null);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [failure, setFailure] = createSignal<"more" | "refresh">();
  let pageNumber = 1;
  let request: AbortController | undefined;
  // A new search starts a new generation: a page of the one before that arrives late is dropped.
  let generation = 0;
  let more: AbortController | undefined;
  const refreshArchived = () => {
    if (props.archived) return;
    void assistantApi
      .listConversationsPage({ page: 1, perPage: 1, archived: true })
      .then((page) => setArchivedCount(page.total))
      .catch(() => undefined);
  };

  // A live hint that arrives while the list is busy (a first page or a search on its way, the next page, a failed
  // page) is kept, not dropped: the list reads again quietly once it is idle. A read that starts after the hint
  // already holds its change.
  let stale = false;
  const settle = () => {
    if (!stale || request || loadingMore() || failure() || state() !== "ready" || query().trim() !== searched()) return;
    stale = false;
    void load(searched(), true);
  };
  const load = async (search: string, quiet = false) => {
    stale = false;
    request?.abort();
    more?.abort();
    setLoadingMore(false);
    setFailure(undefined);
    generation += 1;
    const current = new AbortController();
    request = current;
    if (!quiet) setState("loading");
    try {
      const page = await assistantApi.listConversationsPage({
        q: search || undefined,
        page: 1,
        perPage: ALL_CHATS_PAGE,
        archived: props.archived,
        signal: current.signal,
      });
      if (current.signal.aborted) return;
      pageNumber = 1;
      setSearched(search);
      setChats(page.items);
      setHasNext(page.hasNext);
      setTotal(page.total);
      setState("ready");
    } catch {
      if (current.signal.aborted) return;
      if (quiet && chats().length) setFailure("refresh");
      else setState("failed");
    } finally {
      if (request === current) {
        request = undefined;
        settle();
      }
    }
  };
  const loadMore = async () => {
    if (request || !hasNext() || loadingMore() || state() !== "ready" || !navigator.onLine) return;
    const current = generation;
    const next = new AbortController();
    more = next;
    setFailure(undefined);
    setLoadingMore(true);
    try {
      const page = await assistantApi.listConversationsPage({
        q: searched() || undefined,
        page: pageNumber + 1,
        perPage: ALL_CHATS_PAGE,
        archived: props.archived,
        signal: next.signal,
      });
      if (current !== generation) return;
      pageNumber += 1;
      const known = new Set(chats().map((chat) => chat.id));
      setChats((current) => [...current, ...page.items.filter((chat) => !known.has(chat.id))]);
      setHasNext(page.hasNext);
    } catch {
      if (current === generation && !next.signal.aborted) setFailure("more");
    } finally {
      if (current === generation) {
        setLoadingMore(false);
        settle();
      }
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const type = (value: string) => {
    setQuery(value);
    clearTimeout(timer);
    timer = setTimeout(() => {
      props.onQueryChange(value.trim());
      void load(value.trim());
    }, SEARCH_DELAY_MS);
  };
  onCleanup(() => {
    clearTimeout(timer);
    request?.abort();
    more?.abort();
  });
  createEffect(
    on(
      () => props.revision,
      () => {
        // A live hint never cancels a search, including the debounce before it starts: it waits until the list is idle.
        stale = true;
        settle();
        refreshArchived();
      },
      { defer: true },
    ),
  );
  onMount(() => {
    if (initial.page !== undefined) return;
    void load(searched());
    refreshArchived();
  });

  // The end of the list loads the next page when it comes into view; it appears once the first page is there.
  const [end, setEnd] = createSignal<HTMLElement>();
  createEffect(() => {
    const element = end();
    if (!element || failure() || !props.online || !hasNext() || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !failure()) void loadMore();
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  });

  const sections = createMemo((): Section[] => {
    if (searched()) return [{ key: "results", title: t().results({ count: total() }), chats: chats() }];
    const pinned = chats().filter((chat) => chat.pinnedAt && !props.archived);
    const rest = chats().filter((chat) => !chat.pinnedAt || props.archived);
    const groups = new Map<string, Section>();
    for (const chat of rest) {
      const recent = calendarDaysBefore(chat.lastUsedAt, props.now, props.timeZone) < 7;
      const date = new Date(chat.lastUsedAt);
      const sameYear =
        new Intl.DateTimeFormat("en", { timeZone: props.timeZone, year: "numeric" }).format(date) ===
        new Intl.DateTimeFormat("en", { timeZone: props.timeZone, year: "numeric" }).format(new Date(props.now));
      const key = recent
        ? "week"
        : new Intl.DateTimeFormat("en", { timeZone: props.timeZone, year: "numeric", month: "2-digit" }).format(date);
      const title = recent
        ? t().thisWeek
        : new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, month: "long", ...(sameYear ? {} : { year: "numeric" }) }).format(
            date,
          );
      const section = groups.get(key) ?? { key, title, chats: [] };
      section.chats.push(chat);
      groups.set(key, section);
    }
    return [...(pinned.length ? [{ key: "pinned", title: t().pinned, chats: pinned }] : []), ...groups.values()];
  });

  return (
    <div class="assistant-pwa-list assistant-pwa-all-chats">
      <div class="assistant-pwa-search">
        <TextInput
          type="search"
          icon="ti ti-search"
          value={query}
          onValueChange={type}
          placeholder={t().searchChats}
          aria-label={t().searchChats}
          aria-describedby="assistant-pwa-search-note"
          disabled={!props.online || (state() !== "ready" && !searched() && chats().length === 0)}
        />
        {/* Always reserved, so going offline moves nothing; the field points at it for screen readers. */}
        <p id="assistant-pwa-search-note" class="assistant-pwa-search__note">
          <Show when={!props.online}>
            <i class="ti ti-wifi-off" aria-hidden="true" /> {t().searchOffline}
          </Show>
        </p>
      </div>
      <Switch>
        <Match when={state() === "loading" && searched() !== query().trim()}>
          <h2 class="assistant-pwa-section">{t().searching}</h2>
          <SkeletonRows count={3} label={t().searching} />
        </Match>
        <Match when={state() === "loading" && chats().length === 0}>
          <h2 class="assistant-pwa-section">{t().pinned}</h2>
          <SkeletonRows count={1} label={t().loadingChats} />
          <h2 class="assistant-pwa-section">{t().thisWeek}</h2>
          <SkeletonRows count={6} label={t().loadingChats} />
        </Match>
        <Match when={state() === "failed"}>
          <Placeholder
            state="error"
            title={searched() || query().trim() ? t().searchFailedTitle : t().chatsFailedTitle}
            titleLevel={2}
            description={t().loadAgain}
            inlineAction={{ label: t().loadAgainAction, onClick: () => void load(query().trim()) }}
          />
        </Match>
        <Match when={searched() && chats().length === 0}>
          <Placeholder
            state="no-results"
            title={t().noResultsTitle({ query: searched() })}
            titleLevel={2}
            description={t().noResults}
            inlineAction={{
              label: t().clearSearch,
              onClick: () => {
                clearTimeout(timer);
                setQuery("");
                props.onQueryChange("");
                void load("");
              },
            }}
          />
        </Match>
        <Match when={true}>
          <For each={sections()}>
            {(section) => (
              <>
                <h2 class="assistant-pwa-section">{section.title}</h2>
                <ChatRows
                  chats={section.chats}
                  questions={props.questions}
                  selected={props.selected}
                  now={props.now}
                  timeZone={props.timeZone}
                  onOpen={props.onOpen}
                />
              </>
            )}
          </For>
          <Show when={failure() && props.online}>
            <div class="assistant-pwa-more" role="status">
              {t().allFailed}{" "}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => (failure() === "more" ? void loadMore() : void load(query().trim(), true))}
              >
                {t().retry}
              </Button>
            </div>
          </Show>
          <Show when={hasNext() && (!failure() || !props.online)}>
            <p ref={setEnd} class="assistant-pwa-more">
              {props.online ? t().loadingOlder : t().olderOffline}
            </p>
          </Show>
          <Show when={!props.archived && !searched() && archivedCount()}>
            {(count) => (
              <Link class="assistant-pwa-all" href={archiveHref} onNavigate={props.onArchive}>
                <i class="ti ti-archive assistant-pwa-all__lead" aria-hidden="true" /> {t().archive}{" "}
                <span class="assistant-pwa-all__count">{count()}</span>
                <i class="ti ti-chevron-right assistant-pwa-all__chevron" aria-hidden="true" />
              </Link>
            )}
          </Show>
        </Match>
      </Switch>
    </div>
  );
}
