import { isComposingKey } from "@k2b/stdlib/browser";
import { timed } from "@k2b/stdlib/solid";
import { announce, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount } from "solid-js";
import type { SearchRecentItem } from "../api/search/recent-schemas";
import { SEARCH_APP_RESULT_LIMIT, SEARCH_PAGE_SIZE, type SearchApp, type SearchItem } from "../api/search/schemas";
import type { BlockTree } from "../blocks/BlockTree";
import type { ViewFormHost } from "../blocks/forms";
import { issuedFormHost } from "../blocks/issued-form-host";
import type { CloudResourceRef } from "../contracts";
import { matchNavigationSearchItems, type NavigationSearchItem } from "./navigation-search";
import { importOnDemand } from "./reload";
import { cloudResourceSearchUrl, filterCloudResourceSearchItems, groupCloudResourceSearchItems } from "./resource-search";
import { commitTypedTags, matchingSearchTags, searchTags, tagAtCursor } from "./resource-search-input";
import { resourceSearchMessages } from "./resource-search-messages";
import type { GlobalSearchOptions, SearchScope } from "./search-bridge";
import { commandSearchItem, isShellCommand, matchingCommands, type PaletteCommand } from "./search-commands";
import { createSearchPreview } from "./search-preview";
import {
  applySearchLine,
  breakSearchRun,
  emptySearchRun,
  failedSearchApps,
  retrySearchApp,
  type SearchBlock,
  type SearchRun,
  searchFinished,
  searchingApps,
  streamCloudResourceSearch,
} from "./search-stream";

export type CloudResourceSearchProps = {
  commands?: readonly PaletteCommand[];
  commandsLoading?: boolean;
  commandsError?: boolean;
  onCommand?: (command: PaletteCommand, newTab: boolean) => void;
  onSelect: (item: SearchItem) => void;
  onOpenInNewTab?: (item: SearchItem) => void;
  onClose: () => void;
  selectionMode?: boolean;
  title?: string;
  initialAppId?: string;
  request?: GlobalSearchOptions;
  disabled?: boolean;
  navigationError?: string;
  placeholder?: string;
  requireReader?: boolean;
  resourceType?: string;
  navigationItems?: readonly NavigationSearchItem[];
  /** Global search only: what the person opened recently, listed while the input is empty. */
  recentItems?: readonly SearchRecentItem[];
  searchResources?: boolean;
  excludeRefs?: readonly CloudResourceRef[];
  /** Global search only: the window-filling size beside the close button; the host keeps and remembers it. */
  maximize?: { on: boolean; toggle: () => void };
};

/** What `/api/search` accepts as `q`; a prefilled query is cut to it as typing is. */
export const MAX_QUERY_LENGTH = 500;

const loadBlockTree = () => import("../blocks/BlockTree");

export const isLinkableCommand = (command: PaletteCommand) => typeof command.action !== "function" && "command" in command.action;

export const itemKey = (item: SearchItem) => `${item.ref.type}:${item.ref.id}`;
const URL_BASE = "https://cloud.invalid";

export type SearchMetadata = NonNullable<SearchItem["metadata"]>[number];
export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A date without a time is a calendar day and never shifts with the reader's time zone. */
const isCalendarDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
export const zoneFor = (entry: SearchMetadata) => (isCalendarDay(entry.value) ? "UTC" : localTimeZone());
export const validDate = (value: string) => Number.isFinite(Date.parse(value));
/** The first dated fact of a result, shown short at the end of its row. */
export const rowDate = (item: SearchItem) => item.metadata?.find((entry) => entry.format && validDate(entry.value));

export type ResourceSearchOptions = {
  /**
   * The keys of the view: `v1` (the picker) opens a new tab with Mod+Enter; `v2` (the global search dialog) runs the
   * hit's main action with Mod+Enter (`onPrimary`), opens a new tab with Shift+Mod+Enter, and Backspace in an empty
   * input removes the scope chip after the tags.
   */
  keys?: "v1" | "v2";
  /** v2: the main action of a hit, which Mod+Enter runs; the dialog opens the hit when it has none. */
  onPrimary?: (item: SearchItem) => void;
};

/**
 * The state of one resource search: its input, scope and tags, the streamed run per search URL, the rows, the
 * selection, the keys and the lazy preview. The picker's view (`CloudResourceSearch`) and the global search dialog
 * render it; neither keeps a second copy of what a search is.
 */
export function createResourceSearch(props: CloudResourceSearchProps, options: ResourceSearchOptions = {}) {
  const keys = options.keys ?? "v1";
  const locale = useLocale();
  const t = () => resourceSearchMessages.resolve([locale()]).t;
  const id = createUniqueId();
  const [input, setInput] = createSignal((props.request?.query ?? "").slice(0, MAX_QUERY_LENGTH));
  const [tags, setTags] = createSignal<string[]>([]);
  const [scope, setScope] = createSignal<SearchScope | undefined>(
    props.request?.scope ?? (props.initialAppId ? { appId: props.initialAppId, label: props.initialAppId } : undefined),
  );
  const appId = () => scope()?.appId ?? scope()?.ref?.type.split(".")[0];
  const scopeLabel = () =>
    !props.request?.scope && props.initialAppId
      ? (catalogApps()?.find((app) => app.id === props.initialAppId)?.name ?? scope()?.label)
      : scope()?.label;
  createEffect(() => {
    const request = props.request;
    if (!request) return;
    setScope(request.scope ?? (props.initialAppId ? { appId: props.initialAppId, label: props.initialAppId } : undefined));
    if (request.query !== undefined) {
      const query = request.query.slice(0, MAX_QUERY_LENGTH);
      setInput(query);
      setCaret(query.length);
    }
    setTags([]);
    setBrowsingTags(false);
    queueMicrotask(() => refs.input?.focus());
  });
  const [caret, setCaret] = createSignal(0);
  const [browsingTags, setBrowsingTags] = createSignal(false);
  const [activeIndex, setActiveIndex] = createSignal(0);
  let userSelected = false;
  const selectIndex = (index: number) => {
    userSelected = true;
    setActiveIndex(index);
  };
  const [tagIndex, setTagIndex] = createSignal(0);
  const [selectedKey, setSelectedKey] = createSignal<string>();
  const [mobileDetails, setMobileDetails] = createSignal(false);
  const [previewFailed, setPreviewFailed] = createSignal(false);
  /** The elements the view renders: the input takes the focus and the caret, the body scrolls an option into sight. */
  const refs: { input?: HTMLInputElement; body?: HTMLElement } = {};

  const commandMode = () => !props.selectionMode && Boolean(props.onCommand) && input().trimStart().startsWith(">");
  const commandQuery = () => (commandMode() ? input().trimStart().slice(1).trim() : textQuery());
  const commandFor = (item: SearchItem) =>
    item.ref.type === "cloud.command" ? visibleCommands().find((command) => command.id === item.ref.id) : undefined;
  const tagContext = createMemo(() => (commandMode() ? null : tagAtCursor(input(), caret())));
  const choosingTag = () => !commandMode() && (browsingTags() || tagContext() !== null);
  const textQuery = createMemo(() => {
    const ctx = tagContext();
    return (ctx ? input().slice(0, ctx.start) + input().slice(ctx.end) : input()).trim();
  });
  const visibleCommands = createMemo(() =>
    props.selectionMode || !props.onCommand ? [] : matchingCommands(props.commands ?? [], commandQuery(), commandMode()),
  );
  const canSearch = () => !commandMode() && (Boolean(appId()) || tags().length > 0 || textQuery().length >= 2);
  const desiredUrl = createMemo(() =>
    cloudResourceSearchUrl({
      query: canSearch() ? textQuery() : "",
      tags: commandMode() ? [] : tags(),
      appId: commandMode() ? undefined : appId(),
      scope: commandMode() ? undefined : scope()?.ref,
      scopeTag: commandMode() ? undefined : scope()?.tag,
      requireReader: props.requireReader,
    }),
  );
  const [searchUrl, setSearchUrl] = createSignal(desiredUrl());
  // One streamed run per search URL. Apps answer in any order; their rows are appended and never reordered.
  // Rows that ask to stand last are appended once no app is searching any more.
  const [run, setRun] = createSignal<SearchRun>(emptySearchRun());
  const [runUrl, setRunUrl] = createSignal<string>();
  const [catalogApps, setCatalogApps] = createSignal<SearchApp[]>();
  // The last rows a run showed stay until the next run shows its first rows, so typing does not blank the list.
  const [stale, setStale] = createSignal<{ url: string; blocks: SearchBlock[] }>();
  /** The run shows its own rows, or that it found none, instead of the stale ones. */
  const shownRun = () => run().blocks.length > 0 || searchFinished(run());
  let controller: AbortController | undefined;
  const startRun = (url: string) => {
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const previous = runUrl();
    // What is on screen stays: the last run's rows, or none after it found nothing; a run that showed nothing yet
    // leaves the rows before it.
    if (previous && shownRun()) setStale({ url: previous, blocks: run().blocks });
    setRunUrl(url);
    if (props.searchResources === false) {
      setCatalogApps([]);
      setRun({ ...emptySearchRun(), done: true });
      return;
    }
    setRun(emptySearchRun());
    void streamCloudResourceSearch(url, {
      signal: own.signal,
      locale: locale(),
      onLine: (line) => {
        if (controller !== own) return;
        if (line.type === "start") setCatalogApps(line.apps);
        setRun((current) => applySearchLine(current, line));
      },
    }).catch(() => {
      if (controller === own && !own.signal.aborted) setRun(breakSearchRun);
    });
  };
  /** The latest request per app within the run; an older one that ends late never touches a newer one. */
  const appRequests = new Map<string, object>();
  /** Searches one app again within the current run; only rows not shown yet are appended at the end. */
  const searchAppAgain = (appId: string, params: Record<string, string>, limit?: number) => {
    const own = controller;
    const url = runUrl();
    if (!own || !url) return;
    const request = {};
    appRequests.set(appId, request);
    const target = new URL(url, URL_BASE);
    target.searchParams.set("app", appId);
    for (const [name, value] of Object.entries(params)) target.searchParams.set(name, value);
    const latest = () => controller === own && appRequests.get(appId) === request;
    setRun((current) => retrySearchApp(current, appId));
    const giveUp = () => {
      if (latest() && run().status[appId] === "searching")
        setRun((current) => applySearchLine(current, { type: "provider", provider: appId, status: "error", results: [], ms: 0 }));
    };
    void streamCloudResourceSearch(`${target.pathname}${target.search}`, {
      signal: own.signal,
      locale: locale(),
      onLine: (line) => {
        if (!latest() || line.type !== "provider" || line.provider !== appId) return;
        setRun((current) =>
          applySearchLine(current, {
            ...line,
            results: line.results.slice(0, limit),
            more: line.more || line.results.length > (limit ?? Infinity),
          }),
        );
      },
    }).then(giveUp, giveUp);
  };
  /** Retries an app that failed; narrowed to one app, the server samples more, so the section keeps the others' size. */
  const retryApp = (appId: string) => {
    const providerLimit = new URL(runUrl() ?? "/", URL_BASE).searchParams.get("provider_limit");
    searchAppAgain(appId, {}, run().providers.length > 1 && providerLimit ? Number(providerLimit) : undefined);
  };
  const shownCount = (appId: string) => run().blocks.reduce((count, block) => count + (block.appId === appId ? block.items.length : 0), 0);
  /**
   * Lists the next page of one app within the current run. The app answers its first rows again; only the new ones
   * are appended, so nothing on screen moves and the selection stays.
   */
  const loadMore = (appId: string) =>
    searchAppAgain(appId, { limit: String(Math.min(SEARCH_APP_RESULT_LIMIT, shownCount(appId) + SEARCH_PAGE_SIZE)) });
  createEffect(on(searchUrl, startRun));
  onCleanup(() => controller?.abort());

  const current = () => runUrl() === desiredUrl();
  const started = () => run().providers.length > 0 || run().done || run().failed;
  const finished = () => current() && searchFinished(run());
  const waiting = () => searchUrl() !== desiredUrl() || !started();
  const pendingApps = () => (current() ? searchingApps(run()) : []);
  const failedApps = () => (current() ? failedSearchApps(run()) : []);
  const appName = (appId: string) => run().apps.find((app) => app.id === appId)?.name ?? appId;
  /** Apps that found more than they listed, once they have answered and all their rows are on screen. */
  const moreApps = () =>
    current()
      ? run().providers.filter(
          (appId) => run().more[appId] && run().status[appId] === "ok" && !run().waiting.some((block) => block.appId === appId),
        )
      : [];
  const failureText = (failure: ReturnType<typeof failedSearchApps>[number]) =>
    failure.status === "timeout" ? t().appTimedOut({ app: appName(failure.appId) }) : t().appUnavailable({ app: appName(failure.appId) });
  // Only a search the user narrowed with the app chip or a tag names its one app when nothing matched.
  const narrowedApp = () => ((Boolean(appId()) || tags().length > 0) && run().providers.length === 1 ? run().providers[0] : undefined);
  const catalog = createMemo(() => searchTags(catalogApps() ?? [], appId()));
  const quickTags = createMemo(() =>
    catalog()
      .filter((tag, index, all) => all.findIndex((other) => other.appName === tag.appName) === index)
      .slice(0, 3),
  );
  const suggestions = createMemo(() => matchingSearchTags(catalog(), tagContext()?.prefix ?? "", tags()));
  const navigation = createMemo(() =>
    canSearch() && !scope()?.ref && scope()?.tag === undefined
      ? matchNavigationSearchItems(props.navigationItems ?? [], {
          query: textQuery(),
          tags: tags(),
          appId: appId(),
          requireReader: props.requireReader,
        })
      : [],
  );
  // Keep last-good rows only within the same context, never across scope changes.
  const sameScope = (url: string) => {
    const loaded = new URL(url, URL_BASE).searchParams;
    return (
      (loaded.get("scope_type") ?? undefined) === scope()?.ref?.type &&
      (loaded.get("scope_id") ?? undefined) === scope()?.ref?.id &&
      (loaded.get("app") ?? undefined) === appId() &&
      (loaded.get("scope_tag") ?? undefined) === scope()?.tag
    );
  };
  const shownBlocks = () => {
    const source = shownRun() ? { url: runUrl() ?? "", blocks: run().blocks } : stale();
    return source && sameScope(source.url) ? source.blocks : [];
  };
  /** Rows of the run for the current input; anything older is visible but cannot be chosen. */
  const freshResults = () => current() && shownRun();
  const allResults = createMemo(() =>
    canSearch()
      ? [
          ...navigation(),
          ...shownBlocks().flatMap((block) => groupCloudResourceSearchItems(filterCloudResourceSearchItems(block.items, props))),
        ]
      : [],
  );
  /**
   * The type filter of the v2 dialog: the rows on screen of one app (`app:<id>`), one tag (`tag:<tag>`) or one place
   * (`loc:<location>`, a chip of the scope's `filters`).
   */
  const [facet, setFacet] = createSignal<string>();
  const inFacet = (item: SearchItem, value: string | undefined = facet()) =>
    !value ||
    (value.startsWith("app:")
      ? item.appId === value.slice(4)
      : value.startsWith("loc:")
        ? item.location === value.slice(4)
        : item.tag === value.slice(4));
  const results = createMemo(() => (facet() ? allResults().filter((item) => inFacet(item)) : allResults()));
  const searchContext = () => JSON.stringify([desiredUrl(), commandMode(), commandQuery(), facet()]);
  /**
   * Actions come first. One that starts to match after rows below the actions are on screen, such as from a catalog
   * that loaded late, waits for the next keystroke instead of pushing those rows down.
   */
  const shownCommands = createMemo<{ context: string; commands: PaletteCommand[] }>((previous) => {
    const context = searchContext();
    const matching = visibleCommands();
    if (previous?.context !== context || results().length === 0) return { context, commands: matching };
    return { context, commands: matching.filter((command) => previous.commands.some((shown) => shown.id === command.id)) };
  });
  /** What the person opened recently as rows of their apps, the date of the opening as their date. */
  // A recent row is the row its app's search shows now; one without a date of its own says when it was opened.
  const recentRows = createMemo<SearchItem[]>(() =>
    (props.recentItems ?? []).map(({ openedAt, ...item }) =>
      rowDate(item)
        ? item
        : { ...item, metadata: [...(item.metadata ?? []), { label: t().opened, value: openedAt, format: "date-time" as const }] },
    ),
  );
  /** What the person opened recently, while there is nothing to search for. */
  const recent = () => (!canSearch() && !commandMode() && !choosingTag() ? recentRows() : []);
  const items = createMemo(() => {
    // The shell's own commands apply on every page, so they form the group "Cloud" ahead of the page's commands.
    const shown = shownCommands().commands;
    const commands = [...shown.filter(isShellCommand), ...shown.filter((command) => !isShellCommand(command))].map((command) =>
      commandSearchItem(command, isShellCommand(command) ? t().cloudActions : command.context ? t().contextActions : t().actions),
    );
    // Instant rows come first: streamed app sections are appended below them and never push them down. An empty input
    // lists what the person opened recently above the actions.
    return [...recent(), ...commands, ...results()];
  });
  const itemsByKey = createMemo(() => new Map(items().map((item) => [itemKey(item), item])));
  const selectable = (item: SearchItem) =>
    !props.disabled &&
    !choosingTag() &&
    (commandFor(item) || navigation().includes(item) || recent().includes(item) || (freshResults() && searchUrl() === desiredUrl()));
  const activeItem = () => items()[activeIndex()];
  const selectedItem = () => items().find((item) => itemKey(item) === selectedKey());
  const previewItem = () => (props.selectionMode ? (selectedItem() ?? activeItem()) : activeItem());
  const showList = () => !choosingTag() && items().length > 0;
  // An active search keeps the full height from its first keystroke, so arriving rows never resize the dialog.
  const searching = () => !choosingTag() && (canSearch() || commandMode() || recent().length > 0);
  const showResults = () => showList() && searching();
  const unknownTags = () => (current() && started() ? run().unsupportedTags : []);
  const noMatches = () =>
    !items().length && (commandMode() ? !props.commandsLoading : canSearch() && finished() && !run().failed && failedApps().length === 0);
  const stillSearching = () => {
    const names = pendingApps().map(appName);
    const shown = names.length > 3 ? [...names.slice(0, 2), t().moreApps({ count: names.length - 2 })] : names;
    return t().stillSearching({ apps: new Intl.ListFormat(locale(), { type: "conjunction" }).format(shown), count: names.length });
  };

  const { debouncedFn: scheduleSearch, cancel, trigger: submitSearch, isPending } = timed.debounce((url: string) => setSearchUrl(url), 200);
  createEffect(() => {
    const url = desiredUrl();
    if (choosingTag()) {
      cancel();
      return;
    }
    if (url === searchUrl()) {
      cancel();
      return;
    }
    if (canSearch()) scheduleSearch(url);
    else {
      cancel();
      setSearchUrl(url);
    }
  });
  createEffect(() => {
    desiredUrl();
    setSelectedKey(undefined);
    setMobileDetails(false);
    setFacet(undefined);
  });
  createEffect(
    on(
      () => ({ rows: items(), context: searchContext() }),
      (current, previous) => {
        if (userSelected && previous?.context === current.context) {
          const selected = previous.rows[activeIndex()];
          // Preserve the actual target across asynchronous catalog/context updates.
          // A removed target leaves no selection rather than selecting a different action.
          setActiveIndex(selected ? current.rows.findIndex((row) => itemKey(row) === itemKey(selected)) : -1);
        } else {
          userSelected = false;
          const explicitCommand = commandMode() && Boolean(commandQuery());
          const firstResult = current.rows.findIndex((row) => row.ref.type !== "cloud.command");
          // Actions are never implicitly selected; with text, the first result is.
          setActiveIndex(explicitCommand ? 0 : current.rows[0]?.ref.type === "cloud.command" && !textQuery() ? -1 : firstResult);
        }
      },
    ),
  );
  createEffect(
    on(
      () => canSearch() && !commandMode() && finished(),
      (done, wasDone) => {
        if (!done || wasDone) return;
        // Apps that did not answer are part of the outcome, so a missing answer never sounds like “not found”.
        if (run().failed) announce(t().searchFailed);
        else announce([t().searchDone({ count: results().length }), ...failedApps().map(failureText)].join(". "));
      },
    ),
  );
  createEffect(() => {
    suggestions();
    setTagIndex(0);
  });
  createEffect(() => {
    previewItem();
    setPreviewFailed(false);
  });
  onCleanup(cancel);
  onMount(() => {
    const frame = requestAnimationFrame(() => refs.input?.focus());
    onCleanup(() => cancelAnimationFrame(frame));
  });

  const focusInput = (pos = input().length) => {
    queueMicrotask(() => {
      refs.input?.focus();
      refs.input?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };
  /** Empties the field for other words; the focus stays in it, and tags and the area stay chosen. */
  const clearInput = () => {
    setInput("");
    focusInput(0);
  };
  const addTag = (tag: string) => {
    const ctx = tagContext();
    const next = ctx ? input().slice(0, ctx.start) + input().slice(ctx.end) : input();
    setInput(next.trim());
    setCaret(next.trim().length);
    setTags((prev) => [...new Set([...prev, tag])]);
    setBrowsingTags(false);
    focusInput();
  };
  const leaveTags = () => {
    const ctx = tagContext();
    if (ctx) {
      const next = (input().slice(0, ctx.start) + input().slice(ctx.end)).trim();
      setInput(next);
      setCaret(next.length);
    }
    setBrowsingTags(false);
    focusInput();
  };
  const onInput = (event: InputEvent & { currentTarget: HTMLInputElement }) => {
    const el = event.currentTarget;
    if (event.isComposing) {
      setInput(el.value);
      setCaret(el.selectionStart ?? el.value.length);
      return;
    }
    const parsed = commitTypedTags(el.value, el.selectionStart ?? el.value.length);
    setInput(parsed.input);
    setCaret(parsed.caret);
    if (parsed.tags.length) {
      setTags((prev) => [...new Set([...prev, ...parsed.tags])]);
      setBrowsingTags(false);
      focusInput(parsed.caret);
    }
    // A paste supplies the text at once. Unfinished filters still belong to the tag chooser.
    if (event.inputType === "insertFromPaste" && !props.disabled && canSearch() && !choosingTag()) submitSearch(desiredUrl());
  };
  const chooseItem = (item: SearchItem) => {
    if (!selectable(item)) return;
    const command = commandFor(item);
    if (command) {
      props.onCommand?.(command, false);
      return;
    }
    if (props.selectionMode) {
      setSelectedKey(itemKey(item));
      selectIndex(items().indexOf(item));
    } else props.onSelect(item);
  };
  const scrollOption = (index: number, kind: "tag" | "result") => {
    queueMicrotask(() => refs.body?.querySelector<HTMLElement>(`[data-${kind}-index="${index}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  const openNewTab = (item: SearchItem) => {
    const command = commandFor(item);
    if (command) {
      if (typeof command.action !== "function" && "command" in command.action) props.onCommand?.(command, true);
    } else props.onOpenInNewTab?.(item);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event)) return;
    // Holding the key that submitted the query must not also open the first result as it arrives.
    if (event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      if (mobileDetails()) {
        event.preventDefault();
        event.stopPropagation();
        setMobileDetails(false);
        focusInput();
      } else if (choosingTag()) {
        event.preventDefault();
        event.stopPropagation();
        leaveTags();
      }
      return;
    }
    if (choosingTag()) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!suggestions().length) return;
        const next = (tagIndex() + (event.key === "ArrowDown" ? 1 : -1) + suggestions().length) % suggestions().length;
        setTagIndex(next);
        scrollOption(next, "tag");
      } else if (event.key === "Enter") {
        event.preventDefault();
        const choice = suggestions()[tagIndex()];
        if (choice) addTag(choice.tag);
        else if (tagContext()?.prefix) addTag(tagContext()!.prefix);
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items().length) return;
      const next =
        activeIndex() < 0
          ? event.key === "ArrowDown"
            ? 0
            : items().length - 1
          : (activeIndex() + (event.key === "ArrowDown" ? 1 : -1) + items().length) % items().length;
      selectIndex(next);
      scrollOption(next, "result");
    } else if (event.key === "Enter") {
      const item = activeItem();
      const mod = event.metaKey || event.ctrlKey;
      // Local pages and commands can already be chosen. A row from an older query cannot.
      if (!mod && !event.shiftKey && !event.altKey && !props.disabled && isPending() && (!item || !selectable(item))) {
        event.preventDefault();
        submitSearch(desiredUrl());
        return;
      }
      if (!item) return;
      event.preventDefault();
      if (keys === "v2" && mod && !event.shiftKey && options.onPrimary && !props.selectionMode && !commandFor(item)) {
        if (selectable(item)) options.onPrimary(item);
      } else if (mod && (keys === "v1" || event.shiftKey) && props.onOpenInNewTab && !props.selectionMode) {
        if (selectable(item)) openNewTab(item);
      } else chooseItem(item);
    } else if (event.key === "Backspace" && !input() && tags().length) {
      event.preventDefault();
      setTags((prev) => prev.slice(0, -1));
    } else if (keys === "v2" && event.key === "Backspace" && !input() && scope() && (refs.input?.selectionEnd ?? 0) === 0) {
      // one press removes the last chip, the scope after the tags
      event.preventDefault();
      setScope(undefined);
      focusInput(0);
    }
  };
  const updateCaret = () => setCaret(refs.input?.selectionStart ?? input().length);
  const isApp = (item: SearchItem) => navigation().some((link) => link === item && link.kind === "app");
  // Only a hit the person may read asks its reader; the others keep the search facts.
  const previewRef = () => {
    const item = showResults() ? previewItem() : undefined;
    return item && "ref" in item && item.readable ? item.ref : undefined;
  };
  const preview = createSearchPreview(previewRef);
  /**
   * The preview's form, answered as the person: a new view replaces the preview with a short confirmation; an answer
   * without one keeps the view, and the next visit asks the reader again. An answer that arrives while the person looks
   * at another hit waits there for them. The sending code loads with the first answer.
   */
  const previewForm = createMemo((): ViewFormHost | undefined => {
    const state = preview();
    const ref = previewRef();
    if (state.state !== "view" || !state.form || !ref) return undefined;
    const host = issuedFormHost(state.form, {
      locale,
      onDone: (reply, confirmation) => (reply.view ? preview.replace(ref, reply.view, reply.formId, confirmation) : preview.spend(ref)),
      reload: () => preview.reload(ref, true),
    });
    return {
      ...host,
      draft: keys === "v2" ? state.draft : undefined,
      submit: async (values, confirmation) => {
        const reply = await host.submit(values, confirmation);
        if (reply.status === "expired") preview.spend(ref);
        return reply;
      },
    };
  });
  const previewNote = () => {
    const state = preview();
    return state.state === "view" ? state.note : undefined;
  };
  // A reader view draws with the block renderer, which pages using the search must not carry up front: the dialog
  // warms it silently, and a view that answers first keeps the held loading room until the renderer is there.
  const [blockTree, setBlockTree] = createSignal<typeof BlockTree>();
  const [blockTreeFailed, setBlockTreeFailed] = createSignal(false);
  let blockTreeRequested = false;
  onMount(
    () =>
      void loadBlockTree().then(
        (module) => setBlockTree(() => module.BlockTree),
        () => undefined,
      ),
  );
  createEffect(() => {
    if (preview().state !== "view" || blockTree() || blockTreeRequested) return;
    blockTreeRequested = true;
    void importOnDemand(loadBlockTree).then((module) => (module ? setBlockTree(() => module.BlockTree) : setBlockTreeFailed(true)));
  });
  const previewView = () => {
    const state = preview();
    return state.state === "view" && !blockTreeFailed() ? state.view : undefined;
  };
  const previewMetadata = () => (previewItem()?.metadata ?? []).filter((entry) => entry.label.trim() && entry.value.trim());

  return {
    locale,
    t,
    id,
    input,
    setInput,
    tags,
    setTags,
    scope,
    setScope,
    appId,
    scopeLabel,
    caret,
    setCaret,
    browsingTags,
    setBrowsingTags,
    activeIndex,
    setActiveIndex,
    selectIndex,
    tagIndex,
    setTagIndex,
    selectedKey,
    setSelectedKey,
    mobileDetails,
    setMobileDetails,
    previewFailed,
    setPreviewFailed,
    refs,
    commandMode,
    commandQuery,
    commandFor,
    tagContext,
    choosingTag,
    textQuery,
    visibleCommands,
    canSearch,
    desiredUrl,
    searchUrl,
    run,
    runUrl,
    catalogApps,
    shownRun,
    startRun,
    retryApp,
    shownCount,
    loadMore,
    current,
    started,
    finished,
    waiting,
    pendingApps,
    failedApps,
    appName,
    moreApps,
    failureText,
    narrowedApp,
    catalog,
    quickTags,
    suggestions,
    navigation,
    shownBlocks,
    freshResults,
    allResults,
    facet,
    recent,
    setFacet,
    inFacet,
    results,
    searchContext,
    shownCommands,
    items,
    itemsByKey,
    selectable,
    activeItem,
    selectedItem,
    previewItem,
    showList,
    searching,
    showResults,
    unknownTags,
    noMatches,
    stillSearching,
    focusInput,
    clearInput,
    addTag,
    leaveTags,
    onInput,
    chooseItem,
    openNewTab,
    handleKeyDown,
    updateCaret,
    isApp,
    preview,
    blockTree,
    blockTreeFailed,
    previewView,
    previewForm,
    previewNote,
    previewMetadata,
  };
}

export type ResourceSearch = ReturnType<typeof createResourceSearch>;
