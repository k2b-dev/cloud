import { beginNavigation, type LinkNavigateEvent, listenPopState, navigate, type PopStateNavigationEvent, swapPage } from "@k2b/ssr/nav";
import { query as queries, timed } from "@k2b/stdlib/solid";
import {
  Button,
  Disclosure,
  FilterChip,
  type FilterChipSection,
  InlineGuidance,
  Pagination,
  ScrollArea,
  Tag,
  TextInput,
  useLocale,
  ViewTabs,
} from "@k2b/ui";
import { createEffect, createSignal, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { Contact, ContactPresenceFilter, ContactSort, ContactTag } from "../../service";
import { buildContactsQueryHref, readContactsQueryOptions } from "../contacts-query";
import { readErrorMessage } from "./api";
import { openContactDuplicatesDialog } from "./ContactDuplicatesDialog";
import ContactsBulkActions from "./ContactsBulkActions";
import ContactsList from "./ContactsList";
import CreateBookAction from "./CreateBookAction";
import { type ContactsScope, contactsEmptyState } from "./contacts-empty-state";
import { createContactFavoriteProjection, listenForContactFavoriteChanges } from "./contacts-favorites";
import { listenForContactsLiveInvalidation, requiresContactsResultsRefresh } from "./contacts-live";
import { createContactsResultsNavigation, selectContactsResultsSnapshot } from "./contacts-results-navigation";
import {
  buildContactsPageHref,
  buildContactsPaginationBaseHref,
  buildContactsSearchHref,
  contactsResultHref,
  contactsResultSignature,
} from "./contacts-search";
import { syncContactDetailFromUrl } from "./context";
import { type ResultsMessages, resultsMessages } from "./results-messages";

type Props = {
  scope: ContactsScope;
  bookId?: string;
  initialSearch: string;
  initialHref: string;
  initialContacts: Contact[];
  initialTotal: number;
  initialPage: number;
  initialTotalPages: number;
  perPage: number;
  bookNames: Record<string, string>;
  showBookNames?: boolean;
  initialSelectedContactId: string | null;
  initialSelectedBookId: string | null;
  searchPlaceholder: string;
  tags?: ContactTag[];
  activeTagId?: string | null;
  filtersBasePath?: string;
  initialFavoriteKeys: string[];
  canWrite: boolean;
  writableBooks: Array<{ id: string; name: string }>;
};

type ContactsResultsSnapshot = {
  source: string;
  href: string;
  contacts: Contact[];
  favoriteKeys: string[];
  total: number;
  page: number;
  totalPages: number;
};

const pathWithQuery = () => `${window.location.pathname}${window.location.search}`;

const filterHref = (href: string, search: string, tagId?: string) => {
  const url = new URL(href, "http://contacts.local");
  if (search.trim()) url.searchParams.set("search", search.trim());
  else url.searchParams.delete("search");
  if (tagId) url.searchParams.set("tag_id", tagId);
  else url.searchParams.delete("tag_id");
  url.searchParams.delete("page");
  url.searchParams.delete("contact");
  url.searchParams.delete("contactBook");
  return `${url.pathname}${url.search}`;
};

const sortOptions = (t: ResultsMessages): FilterChipSection[] => [
  {
    options: [
      { value: "name", label: t.sortName, icon: "ti ti-sort-ascending-letters" },
      { value: "updated", label: t.sortRecentlyUpdated, icon: "ti ti-history" },
      { value: "created", label: t.sortRecentlyCreated, icon: "ti ti-clock-plus" },
      { value: "company", label: t.sortCompany, icon: "ti ti-building" },
    ],
  },
];

const reachOptions = (t: ResultsMessages): FilterChipSection[] => [
  {
    label: t.emailGroup,
    options: [
      { value: "email:all", label: t.anyEmail },
      { value: "email:yes", label: t.hasEmail, icon: "ti ti-mail-check" },
      { value: "email:no", label: t.noEmail, icon: "ti ti-mail-off" },
    ],
  },
  {
    label: t.phoneGroup,
    options: [
      { value: "phone:all", label: t.anyPhone },
      { value: "phone:yes", label: t.hasPhone, icon: "ti ti-phone-check" },
      { value: "phone:no", label: t.noPhone, icon: "ti ti-phone-off" },
    ],
  },
];

const fetchContactsResults = async (props: Pick<Props, "bookId" | "perPage">, href: string, signal: AbortSignal, errorFallback: string) => {
  const url = new URL(href, window.location.origin);
  const options = readContactsQueryOptions(href);
  const queryParams = {
    q: url.searchParams.get("search") || undefined,
    tag_id: url.searchParams.get("tag_id") || undefined,
    page: url.searchParams.get("page") ?? "1",
    per_page: String(props.perPage),
    sort: options.sort === "name" ? undefined : options.sort,
    email: options.email === "all" ? undefined : options.email,
    phone: options.phone === "all" ? undefined : options.phone,
    favorites: options.favorites ? ("true" as const) : undefined,
  };
  const response = props.bookId
    ? await apiClient.books[":bookId"].contacts.$get(
        {
          param: { bookId: props.bookId },
          query: queryParams,
        },
        { init: { signal } },
      )
    : await apiClient.search.$get({ query: queryParams }, { init: { signal } });
  if (!response.ok) throw new Error(await readErrorMessage(response, errorFallback));
  return await response.json();
};

const loadContactsResults = async (
  props: Pick<Props, "bookId" | "perPage">,
  source: string,
  signal: AbortSignal,
  errorFallback: string,
): Promise<ContactsResultsSnapshot> => {
  let href = source;
  let payload = await fetchContactsResults(props, href, signal, errorFallback);
  const totalPages = Math.max(1, payload.pagination.total_pages);
  if (payload.pagination.page > totalPages) {
    href = buildContactsPageHref(source, totalPages);
    payload = await fetchContactsResults(props, href, signal, errorFallback);
  }
  return {
    source,
    href,
    contacts: payload.data,
    favoriteKeys: payload.favoriteKeys,
    total: payload.pagination.total,
    page: payload.pagination.page,
    totalPages: Math.max(1, payload.pagination.total_pages),
  };
};

export default function ContactsResults(props: Props) {
  const locale = useLocale();
  const t = () => resultsMessages.resolve([locale()]).t;
  const initialSource = contactsResultHref(props.initialHref);
  const initialSnapshot: ContactsResultsSnapshot = {
    source: initialSource,
    href: initialSource,
    contacts: props.initialContacts,
    favoriteKeys: props.initialFavoriteKeys,
    total: props.initialTotal,
    page: props.initialPage,
    totalPages: props.initialTotalPages,
  };
  const [source, setSource] = createSignal(initialSource);
  const [query, setQuery] = createSignal(props.initialSearch);
  const [focused, setFocused] = createSignal(false);
  const [selectionMode, setSelectionMode] = createSignal(false);
  const [selectedIds, setSelectedIds] = createSignal<string[]>([]);
  const [failedSource, setFailedSource] = createSignal<string | null>(null);

  const results = queries.create<string, ContactsResultsSnapshot, unknown>({
    source,
    initial: { source: initialSource, data: initialSnapshot },
    load: async (href, { abortSignal }) => {
      setFailedSource(null);
      try {
        return await loadContactsResults(props, href, abortSignal, t().couldNotUpdateContacts);
      } catch (error) {
        if (!abortSignal.aborted) setFailedSource(href);
        throw error;
      }
    },
    subscribe: ({ invalidate }) => {
      const stopLiveInvalidations = listenForContactsLiveInvalidation("results", (event) => {
        if (requiresContactsResultsRefresh(event)) return invalidate(event);
      });
      const stopFavoriteChanges = listenForContactFavoriteChanges(() => {
        if (readContactsQueryOptions(currentHref()).favorites) void invalidate({ type: "favorite.changed" }).catch(() => undefined);
      });
      return () => {
        stopLiveInvalidations();
        stopFavoriteChanges();
      };
    },
  });

  const navigation = createContactsResultsNavigation({
    initialSource,
    initialHref: initialSource,
    setSource,
  });

  const current = (): ContactsResultsSnapshot | undefined => {
    return selectContactsResultsSnapshot({
      loaded: results.data(),
      source: source(),
      committedSource: navigation.committedSource(),
      canRenderCommitted: navigation.canRenderCommitted(),
    });
  };
  const currentHref = () => current()?.href ?? source();
  const favoriteProjection = createContactFavoriteProjection(() => current()?.favoriteKeys ?? props.initialFavoriteKeys);

  // The scope comes from SSR and never changes inside this island, so the action is created once.
  const createBookAction = props.scope === "noBooks" ? <CreateBookAction /> : undefined;
  const emptyState = () => {
    const href = currentHref();
    const url = new URL(href, "http://contacts.local");
    return contactsEmptyState(
      {
        ...readContactsQueryOptions(href),
        scope: props.scope,
        canWrite: props.bookId ? props.canWrite : props.writableBooks.length > 0,
        search: url.searchParams.get("search") ?? "",
        tagId: url.searchParams.get("tag_id"),
      },
      t(),
    );
  };

  const preserveAddressEditor = (href: string) => {
    const current = new URL(pathWithQuery(), "http://contacts.local");
    if (!current.searchParams.has("address")) return href;
    const next = new URL(href, current);
    for (const key of ["contact", "contactBook", "address"]) {
      const value = current.searchParams.get(key);
      if (value) next.searchParams.set(key, value);
    }
    return `${next.pathname}${next.search}`;
  };
  const commitHistory = (href: string) => {
    const next = preserveAddressEditor(href);
    navigate(next, { replace: true, scroll: "preserve", viewTransition: false });
    // The same editor owns an unsaved draft. Re-selecting its contact would
    // refresh/unmount it even though the URL kept the same address.
    if (next === href) syncContactDetailFromUrl();
  };

  const navigateHref = async (
    href: string,
    options: {
      link?: LinkNavigateEvent;
      traversal?: PopStateNavigationEvent;
      retainCommitted?: boolean;
      onApply?: (href: string) => void;
      onFallback?: (href: string) => void;
    } = {},
  ) => {
    const intent = options.link ? undefined : (options.traversal?.beginNavigation ?? beginNavigation)();
    const signal = options.link?.signal ?? intent?.signal;
    if (signal?.aborted) return;
    const restore = options.traversal?.deferScrollRestore();
    signal?.addEventListener("abort", navigation.supersede, { once: true });
    setFailedSource(null);
    try {
      const result = await navigation.navigate(contactsResultHref(href), {
        onApply: options.onApply ?? commitHistory,
        onFallback:
          options.onFallback ??
          ((fallbackHref) => {
            // A failed list refresh must not discard an address draft through a document reload.
            if (preserveAddressEditor(fallbackHref) === fallbackHref) void swapPage(fallbackHref, { replace: true });
          }),
        retainCommitted: options.retainCommitted,
      });
      if (result.kind === "applied") restore?.();
    } finally {
      signal?.removeEventListener("abort", navigation.supersede);
      intent?.finish();
    }
  };

  const debounce = timed.debounce((value: string) => {
    void navigateHref(buildContactsSearchHref(pathWithQuery(), value));
  }, 200);

  createEffect(() => {
    if (!focused() && !debounce.isPending() && !results.loading()) {
      setQuery(new URL(currentHref(), "http://contacts.local").searchParams.get("search") ?? "");
    }
  });

  createEffect(() => {
    const loaded = results.data();
    if (!loaded || loaded.source !== source() || results.stale()) return;
    const applied = navigation.apply(loaded.source, loaded.href, () => {
      const visibleIds = new Set(loaded.contacts.map((contact) => contact.id));
      setSelectedIds((selected) => selected.filter((id) => visibleIds.has(id)));
      // A key typed meanwhile supersedes the search, so an answer that arrives here holds the words in the field, or
      // another view's. Same words keep the field as typed: a space at its end is the next word's start, and the caret
      // stays where it is.
      const search = new URL(loaded.href, window.location.origin).searchParams.get("search") ?? "";
      if (search !== untrack(query).trim()) setQuery(search);
    });
    if (applied) return;

    const visibleIds = new Set(loaded.contacts.map((contact) => contact.id));
    setSelectedIds((selected) => selected.filter((id) => visibleIds.has(id)));
  });

  createEffect(() => {
    const failed = failedSource();
    if (results.error() && failed && source() === failed) navigation.fail(failed);
  });

  const handlePopState = (traversal: PopStateNavigationEvent) => {
    const href = contactsResultHref(pathWithQuery());
    // Back can reopen a contact on the same list. A search from the entry we left must not replace it.
    debounce.cancel();
    if (contactsResultSignature(href) === contactsResultSignature(navigation.committedHref())) {
      navigation.supersede();
      setQuery(new URL(href, window.location.origin).searchParams.get("search") ?? "");
      return;
    }
    void navigateHref(href, {
      traversal,
      retainCommitted: false,
      onApply: () => syncContactDetailFromUrl(),
      onFallback: (fallbackHref) => void swapPage(fallbackHref, { replace: true }),
    });
  };
  const openCompactView = (href: string) => {
    debounce.cancel();
    return navigateHref(buildContactsSearchHref(href, query()));
  };
  onMount(() => {
    const stopFavoriteProjection = listenForContactFavoriteChanges(favoriteProjection.apply);
    onCleanup(listenPopState(handlePopState));
    onCleanup(() => {
      debounce.cancel();
      stopFavoriteProjection();
      navigation.dispose();
    });
  });

  const commitImmediately = (value: string) => {
    debounce.cancel();
    navigation.supersede();
    void navigateHref(buildContactsSearchHref(pathWithQuery(), value));
  };

  const updateOptions = (patch: Parameters<typeof buildContactsQueryHref>[1]) => {
    const href = buildContactsQueryHref(currentHref(), patch);
    if (!props.bookId && patch.favorites !== undefined) {
      void swapPage(href, { replace: true });
      return;
    }
    void navigateHref(href);
  };

  const clearSelection = () => {
    setSelectedIds([]);
    setSelectionMode(false);
  };
  const toggleSelection = (contactId: string) => {
    setSelectedIds((current) => (current.includes(contactId) ? current.filter((id) => id !== contactId) : [...current, contactId]));
  };
  const selectVisible = () => setSelectedIds(current()?.contacts.map((contact) => contact.id) ?? []);
  const refreshResults = () => results.invalidate({ type: "contacts.changed" });

  const committedSearch = () => new URL(currentHref(), "http://contacts.local").searchParams.get("search") ?? "";
  const formAction = () => new URL(props.initialHref, "http://contacts.local").pathname;
  const resultCopy = () =>
    !current()
      ? t().loadingContacts
      : committedSearch().trim()
        ? t().resultCount({ total: current()!.total, search: committedSearch().trim() })
        : t().contactCount({ total: current()!.total });

  // The snapshot knows the active total. Only a complete page without the favorites filter
  // can also supply the other count; page-local favorites are not a total.
  const compactViews = () => {
    const snapshot = current();
    const favorites = readContactsQueryOptions(currentHref()).favorites;
    return [
      {
        id: "all",
        label: t().allContactsView,
        href: buildContactsQueryHref(currentHref(), { favorites: false }),
        count: !favorites ? snapshot?.total : undefined,
      },
      {
        id: "favorites",
        label: t().favoritesView,
        href: buildContactsQueryHref(currentHref(), { favorites: true }),
        count: favorites
          ? snapshot?.total
          : snapshot && snapshot.total === snapshot.contacts.length
            ? snapshot.contacts.filter(favoriteProjection.favoriteFor).length
            : undefined,
      },
    ];
  };

  const renderSearchForm = () => (
    <form
      role="search"
      action={formAction()}
      method="get"
      onSubmit={(event) => {
        event.preventDefault();
        commitImmediately(query());
      }}
      onFocusIn={() => setFocused(true)}
      onFocusOut={() => setFocused(false)}
    >
      <TextInput
        name="search"
        type="search"
        aria-label={t().filterContacts}
        placeholder={props.searchPlaceholder}
        icon="ti ti-search"
        activeIcon="ti ti-search"
        value={query}
        onValueChange={(value) => {
          navigation.supersede();
          setQuery(value);
          debounce.debouncedFn(value);
        }}
        clearable
        clearLabel={t().clearSearch}
        onClear={() => {
          setQuery("");
          commitImmediately("");
        }}
        suffix={
          debounce.isPending() || results.loading() || results.refreshing() ? (
            <i class="ti ti-loader-2 animate-spin text-dimmed" aria-hidden="true" />
          ) : undefined
        }
      />
      <Show when={props.activeTagId}>{(tagId) => <input type="hidden" name="tag_id" value={tagId()} />}</Show>
      <Show when={readContactsQueryOptions(currentHref()).sort !== "name"}>
        <input type="hidden" name="sort" value={readContactsQueryOptions(currentHref()).sort} />
      </Show>
      <Show when={readContactsQueryOptions(currentHref()).email !== "all"}>
        <input type="hidden" name="email" value={readContactsQueryOptions(currentHref()).email} />
      </Show>
      <Show when={readContactsQueryOptions(currentHref()).phone !== "all"}>
        <input type="hidden" name="phone" value={readContactsQueryOptions(currentHref()).phone} />
      </Show>
      <Show when={readContactsQueryOptions(currentHref()).favorites}>
        <input type="hidden" name="favorites" value="true" />
      </Show>
    </form>
  );

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="contacts-results__compact-heading">
        <p class="sr-only" aria-live="polite">
          {resultCopy()}
        </p>
        <ViewTabs
          label={t().contactsViews}
          items={compactViews()}
          onOpenHref={openCompactView}
          current={readContactsQueryOptions(currentHref()).favorites ? "favorites" : "all"}
        />
        <Disclosure
          class="contacts-results__compact-search"
          surface="plain"
          summary={<span class="sr-only">{t().filterContacts}</span>}
          icon="ti ti-search"
          defaultValue={Boolean(props.initialSearch)}
        >
          {renderSearchForm()}
        </Disclosure>
      </div>
      <div class="contacts-results__normal-controls shrink-0 px-3 pb-3 sm:px-4">
        <p class="mb-2 text-xs text-dimmed" aria-live="polite">
          <span class="tabular-nums text-secondary">{resultCopy()}</span>
        </p>
        {renderSearchForm()}
        <Show when={(props.tags?.length ?? 0) > 0 && props.filtersBasePath}>
          <nav aria-label={t().filterContactsByTag} class="mt-2 flex min-w-0 items-center gap-1.5 overflow-x-auto pb-0.5">
            <a
              href={filterHref(currentHref(), query())}
              aria-current={!props.activeTagId ? "page" : undefined}
              class="inline-flex shrink-0 transition-opacity hover:opacity-80"
            >
              <Tag selected={!props.activeTagId} size="lg">
                {t().allTagsChip}
              </Tag>
            </a>
            {props.tags?.map((tag) => (
              <a
                href={filterHref(currentHref(), query(), tag.id)}
                aria-current={props.activeTagId === tag.id ? "page" : undefined}
                title={
                  props.showBookNames
                    ? t().tagInBookTitle({ tagName: tag.name, bookName: props.bookNames[tag.bookId] ?? t().contactBookFallback })
                    : undefined
                }
                class="inline-flex shrink-0 transition-opacity hover:opacity-80"
              >
                <Tag color={tag.color} icon="ti ti-point" selected={props.activeTagId === tag.id} size="lg">
                  {tag.name}
                </Tag>
              </a>
            ))}
          </nav>
        </Show>
        <div class="no-scrollbar mt-2 flex items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible">
          <FilterChip
            label={t().sortLabel}
            icon="ti ti-arrows-sort"
            options={sortOptions(t())}
            value={[readContactsQueryOptions(currentHref()).sort]}
            defaultValue={["name"]}
            isActive={readContactsQueryOptions(currentHref()).sort !== "name"}
            onValueChange={(value) => updateOptions({ sort: (value[0] ?? "name") as ContactSort })}
          />
          <FilterChip
            label={t().contactInfoLabel}
            icon="ti ti-address-book"
            options={reachOptions(t())}
            value={[`email:${readContactsQueryOptions(currentHref()).email}`, `phone:${readContactsQueryOptions(currentHref()).phone}`]}
            defaultValue={["email:all", "phone:all"]}
            isActive={readContactsQueryOptions(currentHref()).email !== "all" || readContactsQueryOptions(currentHref()).phone !== "all"}
            onValueChange={(value) =>
              updateOptions({
                email: (value.find((entry) => entry.startsWith("email:"))?.slice(6) ?? "all") as ContactPresenceFilter,
                phone: (value.find((entry) => entry.startsWith("phone:"))?.slice(6) ?? "all") as ContactPresenceFilter,
              })
            }
          />
          <Show when={props.canWrite && props.bookId}>
            <span class="ml-auto flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const changed = await openContactDuplicatesDialog(props.bookId!);
                  if (changed) void swapPage(currentHref(), { replace: true });
                }}
              >
                <i class="ti ti-users-group" /> {t().duplicates}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={selectionMode()}
                onClick={() => (selectionMode() ? clearSelection() : setSelectionMode(true))}
              >
                <i class="ti ti-list-check" /> {t().select}
              </Button>
            </span>
          </Show>
        </div>
        <Show when={selectionMode() && props.bookId}>
          <ContactsBulkActions
            bookId={props.bookId!}
            selectedIds={selectedIds}
            visibleIds={() => current()?.contacts.map((contact) => contact.id) ?? []}
            tags={props.tags ?? []}
            writableBooks={props.writableBooks}
            onSelectVisible={selectVisible}
            onClear={clearSelection}
            onChanged={refreshResults}
          />
        </Show>
      </div>

      <ScrollArea class="contacts-results__scroll flex-1 px-3 pb-3 sm:px-4" scrollPreserveKey="contacts-main-list">
        <Show when={results.error()}>
          {(error) => (
            <div class="mb-2 flex items-center justify-between gap-2">
              <InlineGuidance tone="danger" icon="ti ti-alert-circle" role="alert">
                {error().message}
              </InlineGuidance>
              <Button type="button" variant="ghost" size="xs" disabled={results.refreshing()} onClick={() => void results.refresh()}>
                {t().retry}
              </Button>
            </div>
          )}
        </Show>
        <Show when={current()} fallback={<p class="py-8 text-center text-sm text-dimmed">{t().loadingContacts}</p>}>
          {(snapshot) => (
            <>
              <ContactsList
                contacts={snapshot().contacts}
                bookNames={props.bookNames}
                showBookNames={props.showBookNames}
                initialSelectedContactId={props.initialSelectedContactId}
                initialSelectedBookId={props.initialSelectedBookId}
                detailBaseHref={snapshot().href}
                initialFavoriteKeys={snapshot().favoriteKeys}
                selectionMode={selectionMode()}
                selectedIds={selectedIds()}
                onToggleSelection={toggleSelection}
                emptyIllustration={emptyState().illustration}
                emptyTitle={emptyState().title}
                emptyDescription={emptyState().description}
                emptyAction={emptyState().action === "createBook" ? createBookAction : undefined}
              />
              <Show when={snapshot().totalPages > 1}>
                <div class="pt-3">
                  <Pagination
                    currentPage={snapshot().page}
                    totalPages={snapshot().totalPages}
                    baseUrl={buildContactsPaginationBaseHref(snapshot().href)}
                    onNavigate={async (event: LinkNavigateEvent) => {
                      await navigateHref(event.href, {
                        link: event,
                        onApply: (href) => {
                          event.push(href);
                          syncContactDetailFromUrl();
                        },
                        onFallback: (href) => event.fallback(href),
                      });
                    }}
                  />
                </div>
              </Show>
            </>
          )}
        </Show>
      </ScrollArea>
    </div>
  );
}
