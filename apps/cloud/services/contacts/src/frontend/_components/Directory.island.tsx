import { consumeCommandLink, registerCommandHandler, registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { publishPageContext } from "@k2b/cloud/browser/panel";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import { registerSearchNavigation } from "@k2b/cloud/browser/search";
import type { GeoAvailabilityData } from "@k2b/cloud/contracts/geo";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { createNavigation, protectUnsavedInput } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { createDelayedLoading } from "@k2b/ui";
import {
  Bar,
  Button,
  Empty,
  Failed,
  Icon,
  Illustration,
  Loading,
  Menu,
  Nav,
  type NavGroup,
  Pane,
  pageAccent,
  Row,
  type RowsHandle,
  StatusRow,
  useLocale,
  usePhone,
  useToast,
  VirtualList,
  Workspace,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "@/api/client";
import { ContactComposeInputSchema } from "../../commands";
import type { DirectoryItem, DirectoryPage } from "../../directory";
import type { Contact } from "../../service";
import type { DirectoryContact, Navigation } from "../../service/directory";
import { MAX_BULK_CONTACTS, resolveContactName } from "../../shared";
import { buildContactsQueryHref } from "../contacts-query";
import { directoryContext, directoryRoute, editHref, root } from "../directory-route";
import { readErrorMessage } from "./api";
import { bookMessages } from "./book-messages";
import ContactAddressEditor from "./ContactAddressEditor";
import ContactsBulkActions from "./ContactsBulkActions";
import { contactsSearchOptions, createContactsSearch, spotlightMessages } from "./contact-spotlight";
import { listenForContactsLiveInvalidation, requiresContactsResultsRefresh, requiresContactsShellRefresh } from "./contacts-live";
import { buildContactDetailHref } from "./contacts-search";
import DirectoryDetail, { face } from "./DirectoryDetail";
import DirectoryEditor from "./DirectoryEditor";
import { detailMessages } from "./detail-messages";
import { directoryMessages } from "./directory-messages";

const isSearchEntry = (state: unknown) =>
  typeof state === "object" && state !== null && "contactsSearch" in state && state.contactsSearch === true;

type Visit = { href: string; fromSearch: boolean; applied?: boolean };

type Props = {
  href: string;
  navigation: Navigation;
  firstPage: DirectoryPage;
  initialContact: DirectoryContact | null;
  userId: string;
  timeZone: string;
  availability?: GeoAvailabilityData;
};
/** The menu that is on the screen, also while it closes. */
const shownMenu = () => [...document.querySelectorAll('[role="menu"]')].find((each) => each.getClientRects().length > 0);
/**
 * Notes, from a choice in the open menu until `stop`, whether the person has done something else: a click or a right
 * click anywhere but on the busy entry, Escape, Tab, or a shortcut. Whatever happens without them, such as a window that
 * loses the focus or a sidebar that folds away, changes nothing. Pressing the busy entry chooses it again. `gone`
 * resolves once the menu is off the screen, in the task after that: by then it has given the focus back.
 */
const watchChoice = () => {
  const menu = shownMenu();
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let wanted = true;
  const pressed = ({ target }: Event) => {
    wanted = target instanceof Element && !!menu?.contains(target) && !!target.closest('[aria-busy="true"]');
  };
  window.addEventListener("click", pressed, options);
  window.addEventListener("contextmenu", pressed, options);
  window.addEventListener(
    "keydown",
    ({ key, ctrlKey, metaKey, shiftKey, altKey }) => {
      const shortcut = key.length === 1 && (ctrlKey || metaKey) && (shiftKey || altKey);
      if (key === "Escape" || key === "Tab" || shortcut) wanted = false;
    },
    options,
  );
  const task = () => new Promise<void>((resolve) => setTimeout(resolve));
  return {
    wanted: () => wanted,
    stop: () => listeners.abort(),
    gone: async () => {
      await task();
      // A menu that was opened again meanwhile does not close with its Promise. Its own button closes it, which nothing
      // else hears: a key would also close the sheet of the sidebar around the menu.
      if (shownMenu()?.hasAttribute("data-open"))
        document.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]')?.click();
      // should a menu stay for a reason nobody thought of, the review opens over it
      const end = performance.now() + 1000;
      while (shownMenu() && performance.now() < end) await task();
      await task();
    },
  };
};

export default function Directory(props: Props) {
  const locale = useLocale(),
    toast = useToast();
  const t = () => directoryMessages.resolve([locale()]).t,
    d = () => detailMessages.resolve([locale()]).t;
  // A list click returns focus to its row. A global hit can be thousands of rows away,
  // so its history entry leaves the saved list position alone.
  const [visit, setVisit] = createSignal<Visit>({ href: props.href, fromSearch: !isServer && isSearchEntry(history.state) });
  const route = createMemo(() => directoryRoute(visit().href));
  const list = createMemo(() => route().list);
  const filters = createMemo(() => directoryRoute(list()).filters);
  // The query retains its last response. Editing keeps the same selection, but reopening
  // a closed contact needs a new response even if its book and contact IDs are identical.
  const selection = createMemo(() => route().selected, null, {
    equals: (a, b) => a?.bookId === b?.bookId && a?.contactId === b?.contactId,
  });
  const [selecting, setSelecting] = createSignal(false),
    [selected, setSelected] = createSignal<string[]>([]);
  const navigation = query.create<string, Navigation>({
    source: () => root,
    initial: { source: root, data: props.navigation },
    load: async (_, { abortSignal }) => {
      const res = await apiClient.directory.navigation.$get({}, { init: { signal: abortSignal } });
      if (!res.ok) throw new Error(await readErrorMessage(res, t().error));
      return res.json();
    },
  });
  const nav = () => navigation.data()!;
  const books = () => nav().books;
  const writable = createMemo(() => books().filter((b) => b.permission === "write" || b.permission === "admin"));
  const canWrite = (id?: string) => writable().some((b) => b.id === id);
  const missingBook = createMemo(() => !!filters().book && !books().some((book) => book.id === filters().book));
  const defaultBook = createMemo(() => {
    // While the new book is joining the navigation, never start a draft in a different book.
    if (missingBook()) return undefined;
    const tag = filters().tag;
    const target = route().target ?? (tag && nav().tags.find((item) => item.id === tag)?.bookId);
    // A named destination must never fall back to a differently shared address book.
    if (target) return writable().find((b) => b.id === target);
    return tag ? undefined : writable()[0];
  });
  const editing = () => route().editor && !!(route().create ? defaultBook() : canWrite(route().selected?.bookId));
  const search = createContactsSearch();
  const phone = usePhone();
  let handle: RowsHandle | undefined;
  const returnRow = () => (visit().fromSearch ? undefined : selection()?.contactId);
  const create = (bookId?: string) => {
    const book = bookId ?? defaultBook()?.id;
    if (!book || !canWrite(book)) return toast(d().noWritableBookHint, { status: "bad" });
    change(editHref(editHref(route().reader, "new"), "target", book));
  };
  const edit = () => change(editHref(route().reader, "edit"));
  // client-only: exact navigation counts are optional and can scan a whole book.
  const stats = query.create({
    source: () => root,
    enabled: () => !isServer,
    load: async (_, { abortSignal }) => {
      const response = await apiClient.directory.counts.$get({}, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().error));
      return response.json();
    },
  });
  const pages = query.createInfinite<string, DirectoryPage & { source: string }, string>({
    source: list,
    initial: { source: list(), pages: [{ ...props.firstPage, source: list() }] },
    loadPage: async (source, { abortSignal, cursor }) => {
      const response = await apiClient.directory.$get(
        { query: { ...directoryRoute(source).filters, after: cursor ?? undefined } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().error));
      return { ...(await response.json()), source };
    },
    getNextCursor: (p) => p.next,
  });
  const current = () => pages.pages()[0]?.source === list();
  const rows = createMemo(() => {
    const seen = new Set<string>();
    return current()
      ? pages
          .pages()
          .flatMap((p) => p.items)
          .filter((c) => !seen.has(c.id) && seen.add(c.id))
      : [];
  });
  const initialSelection = selection();
  const detail = query.create({
    source: selection,
    enabled: () => !!selection(),
    initial:
      initialSelection && props.initialContact
        ? { source: initialSelection, data: { source: initialSelection, contact: props.initialContact } }
        : undefined,
    load: async (source, { abortSignal }) => {
      if (!source) throw new Error(t().unavailable);
      const res = await apiClient.directory[":bookId"][":contactId"].$get({ param: source }, { init: { signal: abortSignal } });
      if ([403, 404].includes(res.status)) return { source, contact: null };
      if (!res.ok) throw new Error(t().error);
      return { source, contact: await res.json() };
    },
  });
  const currentDetail = () => detail.data()?.source === selection();
  // The list and the detail share one URL. A 403/404 is an authoritative empty detail.
  // A completed edit or deletion already changed the source, so a failed refresh cannot undo it.
  const visits = createNavigation({
    source: visit,
    setSource: (next) => {
      const row = returnRow();
      const previous = list();
      setVisit(next);
      if (row && !selection() && list() === previous) handle?.reveal(row);
    },
    href: (next) => next.href,
    state: (next) => (next.fromSearch ? { contactsSearch: true } : null),
    ready: () => visit().applied || (current() && (!selection() || currentDetail())),
    error: () => {
      if (visit().applied) return;
      if (!current()) return pages.error();
      if (selection() && !currentDetail()) return detail.error();
    },
  });
  const failure = visits.failed;
  // An error above a long list would put Retry far outside the viewport.
  const failedDetail = createMemo(() => {
    const failed = failure();
    return failed && !selection() && directoryRoute(failed.target.href).selected ? failed : undefined;
  });
  const retryChange = () => failure()?.retry();
  const change = (next: string, options: { replace?: boolean; applied?: boolean; fromSearch?: boolean } = {}) => {
    if (locked() && !options.applied) {
      toast(t().editing);
      return;
    }
    if (visit().href === next) return;
    // Opening and closing the editor keeps the history origin of the same reader.
    const fromSearch = options.fromSearch ?? (visit().fromSearch && directoryRoute(next).reader === route().reader);
    visits.navigate({ href: next, fromSearch, applied: options.applied }, { replace: options.replace });
  };
  const follow = ({ href }: { href: string }) => change(href);
  const back = () => {
    if (failedDetail()) return visits.cancel();
    change(list());
  };
  // Phones switch screens immediately. Beside the list, skip the temporary pane for a fast response.
  // Once open, keep the pane between contacts, showing only the new request's state.
  const placeholder = createDelayedLoading(() => !!selection() && !phone() && !currentDetail(), { minimum: 0 });
  const showingDetail = createMemo<boolean>(
    (visible) => (selection() ? visible || phone() || currentDetail() || !!detail.error() || placeholder() : !!failedDetail()),
    !!initialSelection,
  );
  // Match the server on first render. On wide screens CSS hides the floating action.
  // Adding or removing it there would restyle the whole workspace, including every book.
  const showFloatingAction = createMemo<boolean>((shown) => (phone() || shown === undefined ? !showingDetail() && !editing() : shown));
  const contact = () => (currentDetail() ? detail.data()?.contact : undefined);
  const locked = createMemo(
    () =>
      (editing() && (route().create || !!contact())) ||
      !!(route().address && canWrite(route().selected?.bookId) && contact()?.addresses.some((a) => a.id === route().address)),
  );
  visits.follow((url, state) => ({ href: url.pathname + url.search, fromSearch: isSearchEntry(state) }));
  // An open editor ends with Save or Cancel, never with a link, Back or Forward.
  protectUnsavedInput({
    dirty: locked,
    leaves: (url) => url.pathname + url.search !== visit().href,
    confirm: () => {
      toast(t().editing);
      return false;
    },
  });
  const refresh = async () => {
    await Promise.all([pages.refresh(), stats.refresh(), ...(selection() && !locked() ? [detail.refresh()] : [])]);
  };
  const shell = async () => {
    await Promise.all([navigation.refresh(), refresh()]);
  };
  const openSettings = async (bookId: string) => {
    const module = await importOnDemand(() => import("./BookSettingsDialog"));
    // A live update can remove the tag from navigation before the dialog closes.
    const tags = nav().tags;
    const result = await module?.openBookSettingsDialog({ bookId, local: true, protectDraft: locked() });
    if (result?.deleted) {
      const scope = filters().book ?? tags.find((tag) => tag.id === filters().tag)?.bookId;
      const next = scope === bookId ? root : selection()?.bookId === bookId ? list() : undefined;
      if (next) change(next, { replace: true, applied: true });
      // A new list URL loads automatically. Only a cross-book list needs a refresh in place.
      await Promise.all([navigation.refresh(), stats.refresh(), !scope && pages.refresh()]);
    } else if (result?.workspaceChanged) await shell();
  };
  const addBook = async () => {
    if (locked()) return toast(t().editing);
    const module = await importOnDemand(() => import("./NewBook"));
    const book = await module?.openNewBook();
    if (book) {
      // Settings load their own permissions using the ID returned by the write.
      void stats.refresh();
      void navigation.refresh();
      change(root + "/" + book);
      await openSettings(book);
    }
  };
  // The last thing a person chose counts. The review opens when its code arrives, unless the person did something else
  // meanwhile or is on another page: then they have moved on, and choose again. The menu gets a Promise that ends with
  // the code, not with the review, as a menu behind the dialog can take its focus.
  const duplicates = async (book: string) => {
    const choice = watchChoice();
    const page = location.href;
    const module = await importOnDemand(() => import("./ContactDuplicatesDialog"));
    choice.stop();
    if (module && choice.wanted() && location.href === page) void showDuplicates(module, book, choice.gone);
  };
  const showDuplicates = async (module: typeof import("./ContactDuplicatesDialog"), book: string, menuGone: () => Promise<void>) => {
    // the menu closes only now that its Promise ends
    await menuGone();
    const outcome = await module.openContactDuplicatesDialog(book);
    if (!outcome) return;
    if (outcome === "merged") toast(d().contactsMerged, { status: "ok" });
    await refresh();
  };
  const changed = (updated: Contact | null) => {
    const sourceBook = route().create ? filters().book : selection()?.bookId;
    const base = updated && filters().book && updated.bookId !== sourceBook ? root + "/" + updated.bookId : list();
    change(updated ? buildContactDetailHref(base, updated.id, updated.bookId) : base, { replace: true, applied: true });
    void refresh();
  };
  let deferred = false;
  createEffect(() => {
    if (!locked() && deferred) {
      deferred = false;
      void refresh();
    }
  });
  createEffect(() => {
    list();
    setSelecting(false);
    setSelected([]);
  });
  onMount(() => {
    onCleanup(
      registerSearchNavigation(({ href }) => {
        const url = new URL(href, location.origin);
        if (url.origin !== location.origin || !/^\/app\/contacts(?:\/[A-Za-z0-9]{6})?$/.test(url.pathname)) return false;
        const target = directoryRoute(url.pathname + url.search).selected;
        if (target) change(buildContactDetailHref(list(), target.contactId, target.bookId), { fromSearch: true });
        else change(url.pathname + url.search);
        return true;
      }),
    );
    onCleanup(
      registerCommandHandler("contacts.contact.compose", ContactComposeInputSchema, async (input) => {
        create(input.bookId);
      }),
    );
    void consumeCommandLink();
    const copy = spotlightMessages.resolve([locale()]).t;
    onCleanup(
      registerContextAwareCommand({
        id: "contacts.search",
        title: copy.searchContacts,
        description: copy.searchDescription,
        icon: "ti ti-search",
        shortcut: "mod+shift+k",
        action: { search: contactsSearchOptions(locale()) },
      }),
    );
    // Only confirmed reads can change the panel's resource.
    const accepted = createMemo((previous: { book?: string; selected: ReturnType<typeof selection> } | undefined) => {
      if (selection() && currentDetail() && !contact()) return { book: current() ? filters().book : undefined, selected: null };
      if (!current() || (selection() && !currentDetail())) return previous;
      return { book: filters().book, selected: selection() };
    });
    publishPageContext(() => {
      const { book, selected } = accepted() ?? {};
      const readable = (id?: string) => books().some((entry) => entry.id === id);
      const { scope, open } = directoryContext(
        readable(book) ? book : undefined,
        readable(selected?.bookId) ? selected?.contactId : undefined,
      );
      return { scope: scope ?? null, open };
    });
    createEffect(() => {
      const c = contact();
      if (locked()) return;
      if (defaultBook())
        onCleanup(
          registerContextAwareCommand({
            id: "contacts.contact.compose",
            title: d().newContact,
            description: d().chooseBookDescription,
            icon: "ti ti-user-plus",
            shortcut: "mod+alt+n",
            action: { command: "contacts.contact.compose", input: {} },
          }),
        );
      if (c && canWrite(c.bookId))
        onCleanup(
          registerContextAwareCommand({
            scope: "selection",
            id: `contacts.${c.id}.edit`,
            title: d().editContactCommand({ name: resolveContactName(c) }),
            description: d().editContactDescription,
            icon: "ti ti-edit",
            shortcut: "e",
            action: edit,
          }),
        );
      if (c?.emails.length)
        onCleanup(
          registerContextAwareCommand({
            scope: "selection",
            id: `contacts.${c.id}.compose`,
            title: d().composeToContact({ name: resolveContactName(c) }),
            description: d().composeToContactDescription,
            icon: "ti ti-mail-plus",
            action: { command: "mail.compose", input: { contact: { type: "contacts.contact", id: c.id } } },
          }),
        );
    });
    onCleanup(
      listenForContactsLiveInvalidation("results", async (event) => {
        if (requiresContactsShellRefresh(event)) await navigation.invalidate();
        if (requiresContactsResultsRefresh(event) || requiresContactsShellRefresh(event))
          await Promise.all([pages.invalidate(), stats.invalidate()]);
      }),
    );
    onCleanup(
      listenForContactsLiveInvalidation("detail", async (event) => {
        if (event.bookId !== selection()?.bookId || event.type === "notes.changed") return;
        if (locked()) {
          deferred = true;
          return;
        }
        await detail.invalidate();
      }),
    );
    // Closed comments have no cached page. The mounted timeline also registers its own refresh.
    onCleanup(listenForContactsLiveInvalidation("notes", () => Promise.resolve()));
  });
  const primary = () =>
    writable().length || missingBook()
      ? { label: d().newContact, icon: "plus", onClick: () => create(), disabled: locked() || !defaultBook() }
      : { label: t().newBook, icon: "plus", onClick: addBook };
  const searchAction = () => ({ label: t().search, icon: "search", onClick: search });
  const active = () => filters().tag ?? filters().book ?? (filters().favorites ? "favorites" : filters().companies ? "companies" : "all");
  const entry = (id: string, label: string, icon: string, target: string, count?: number) => ({
    label,
    icon,
    count,
    current: active() === id,
    href: target,
    onNavigate: follow,
  });
  const groups = createMemo((): NavGroup[] => [
    {
      items: [
        entry("all", t().all, "users", root, stats.data()?.total),
        entry("favorites", t().favorites, "star", root + "?favorites=true", stats.data()?.favorites),
        entry("companies", t().companies, "building", root + "?companies=true", stats.data()?.companies),
      ],
    },
    {
      label: t().books,
      action: { label: t().newBook, icon: "plus", onClick: addBook, disabled: locked() },
      items: books().map((book) => ({
        ...entry(book.id, book.name, "book-2", root + "/" + book.id, stats.data() ? (stats.data()?.books[book.id] ?? 0) : undefined),
        menu: canWrite(book.id)
          ? [
              ...(book.permission === "admin"
                ? [
                    {
                      label: bookMessages.resolve([locale()]).t.openSettingsFor({ name: book.name }),
                      icon: "settings",
                      onClick: () => openSettings(book.id),
                    },
                  ]
                : []),
              { label: t().duplicate, icon: "users", disabled: locked(), onClick: () => duplicates(book.id) },
            ]
          : undefined,
      })),
    },
    ...(nav().tags.length
      ? [
          {
            label: t().tags,
            items: nav().tags.map((tag) => ({
              ...entry(tag.id, tag.name, "tag", root + "?tag_id=" + tag.id, stats.data() ? (stats.data()?.tags[tag.id] ?? 0) : undefined),
              color: tag.color,
            })),
          },
        ]
      : []),
  ]);
  const currentEntry = createMemo(() =>
    groups()
      .flatMap((g) => g.items ?? [])
      .find((i) => i.current),
  );
  const title = () => currentEntry()?.label ?? (missingBook() ? t().book : t().all);
  const count = () => currentEntry()?.count;
  const narrowed = () => !!filters().search || filters().email !== "all" || filters().phone !== "all";
  const label = () =>
    narrowed()
      ? title()
      : active() === "all" && typeof stats.data()?.total === "number"
        ? t().count({ n: stats.data()!.total })
        : title() + (count() != null ? " · " + count() : "");
  const unfiltered = () => {
    const url = new URL(buildContactsQueryHref(list(), { email: "all", phone: "all" }), "http://contacts.local");
    url.searchParams.delete("search");
    return url.pathname + url.search;
  };
  /** The list holds nobody: a search or a filter hides them, or there is no contact, or not even a book, yet. */
  const nobody = () =>
    narrowed() ? (
      <Empty
        illustration={<Illustration name={filters().search ? "search" : "filter"} />}
        text={filters().search ? t().noHit : t().noFiltered}
        inlineAction={{
          label: filters().search ? t().clearSearch : t().clearFilter,
          onClick: () => change(unfiltered(), { replace: true }),
        }}
      />
    ) : (
      <Empty
        illustration={<Illustration name="welcome" />}
        text={!books().length ? t().noBook : defaultBook() ? t().emptyText : t().emptyReadOnly}
        inlineAction={
          !books().length
            ? { label: t().noBookAct, onClick: () => void addBook() }
            : defaultBook()
              ? { label: t().emptyAct, onClick: () => create() }
              : undefined
        }
      />
    );
  const rowName = (c: DirectoryItem) => resolveContactName(c, "") || c.email || c.phone || d().unnamedContact;
  const select = (ids: string[]) => {
    if (ids.length > MAX_BULK_CONTACTS) return toast(t().selectionLimit({ n: MAX_BULK_CONTACTS }), { status: "bad" });
    setSelected(ids);
  };
  const toggle = (id: string) => select(selected().includes(id) ? selected().filter((i) => i !== id) : [...selected(), id]);
  const listActions = () => [
    ...(canWrite(filters().book) ? [{ label: t().select, icon: "checks", onClick: () => setSelecting(true) }] : []),
    {
      title: t().sort,
      items: (["name", "company", "updated", "created"] as const).map((sort) => ({
        label: t()[sort],
        checked: filters().sort === sort,
        onClick: () => change(buildContactsQueryHref(list(), { sort }), { replace: true }),
      })),
    },
    ...(["email", "phone"] as const).map((field) => ({
      title: field === "email" ? d().email : t().phone,
      items: (["all", "yes", "no"] as const).map((value) => ({
        label: value === "all" ? t().any : t()[value],
        checked: filters()[field] === value,
        onClick: () => change(buildContactsQueryHref(list(), { [field]: value }), { replace: true }),
      })),
    })),
  ];
  const cancel = () => change(route().reader, { replace: true, applied: true });
  const ready = () => route().create || !!contact();
  return (
    <>
      <V2WorkspaceNavigation
        label={t().contacts}
        groups={groups()}
        foot={[{ label: t().newBook, icon: "plus", onClick: addBook }]}
        search={searchAction()}
      />
      <Workspace
        accent={pageAccent("#4f46e5")}
        detail={430}
        sidebar={<Nav title={t().contacts} icon="address-book" primary={primary()} actions={[searchAction()]} groups={groups()} />}
        primary={showFloatingAction() ? primary() : undefined}
      >
        <Pane.Split>
          <Pane
            label={title()}
            width={{ min: 308, default: 390 }}
            status={
              <Show
                when={selecting() && filters().book}
                fallback={
                  <StatusRow
                    lead={label()}
                    facts={
                      !narrowed() && active() === "all" && stats.data()
                        ? [{ value: stats.data()!.favorites, after: stats.data()!.favorites === 1 ? t().favorite : t().favorites }]
                        : []
                    }
                    filters={<Menu label={t().filter} items={listActions()} />}
                  />
                }
              >
                {(bookId) => (
                  <ContactsBulkActions
                    bookId={bookId()}
                    tags={nav().tags.filter((v) => v.bookId === bookId())}
                    writableBooks={writable()}
                    selectedIds={selected}
                    visibleIds={() => rows().map((c) => c.id)}
                    onClear={() => {
                      setSelecting(false);
                      setSelected([]);
                    }}
                    onSelectVisible={() => select(rows().map((c) => c.id))}
                    onChanged={refresh}
                  />
                )}
              </Show>
            }
          >
            <Show when={!showingDetail() && failure()}>{(error) => <Failed text={error().error.message} onRetry={retryChange} />}</Show>
            <Show when={navigation.error() || stats.error()}>
              {(error) => <Failed text={error().message} onRetry={() => void shell()} />}
            </Show>
            <Show when={!pages.loadingMore() && pages.error()}>
              {(error) => <Failed text={error().message} onRetry={() => void pages.refresh()} />}
            </Show>
            <Show when={current()} fallback={!pages.error() ? <Loading rows={6} /> : undefined}>
              <Show when={rows().length} fallback={nobody()}>
                <VirtualList
                  ref={(value) => {
                    handle = value;
                  }}
                  label={t().contacts}
                  items={rows()}
                  rowKey={(c) => c.id}
                  restoreKey={phone() && (showingDetail() || route().create) ? undefined : list()}
                  lines={2}
                  paging={pages}
                  group={filters().sort === "name" ? (c) => ({ key: c.letter || "#", label: c.letter || "#" }) : undefined}
                  row={(item) => {
                    const c = () => item();
                    const target = () => buildContactDetailHref(list(), c().id, c().bookId);
                    return (
                      <Row
                        lines={[
                          rowName(c()),
                          c().firstName || c().lastName
                            ? c().companyName || c().jobTitle || c().email || t().person
                            : c().jobTitle || t().company,
                        ]}
                        {...face(c(), rowName(c()))}
                        current={selection()?.bookId === c().bookId && selection()?.contactId === c().id}
                        href={selecting() ? undefined : target()}
                        onNavigate={follow}
                        onOpen={selecting() ? () => toggle(c().id) : undefined}
                        select={selecting() ? { selected: selected().includes(c().id), mode: "tint" } : undefined}
                        end={c().favorite ? <Icon name="star" color="#ae7915" label={t().favorite} /> : undefined}
                      />
                    );
                  }}
                />
              </Show>
            </Show>
          </Pane>
          <Show when={route().create && !defaultBook()}>
            <Pane detail label={d().newContact} back={{ label: t().contacts, onClick: cancel }}>
              <Empty
                illustration={<Illustration name="lock" />}
                text={t().cannotCreate}
                inlineAction={{ label: t().close, onClick: cancel }}
              />
            </Pane>
          </Show>
          <Show
            when={editing() && ready()}
            fallback={
              <Show when={!route().create && showingDetail()}>
                <Show
                  when={contact()}
                  keyed
                  fallback={
                    <Pane
                      detail
                      label={t().details}
                      back={{ label: t().contacts, onClick: back }}
                      head={<Bar end={<Button label={t().close} icon="x" closes variant="ghost" onClick={back} />} />}
                    >
                      <Show
                        when={!failedDetail() && (detail.loading() || detail.refreshing() || (!currentDetail() && !detail.error()))}
                        fallback={
                          <Failed
                            text={failedDetail()?.error.message ?? detail.error()?.message ?? t().unavailable}
                            onRetry={() => (failedDetail() ? retryChange() : void detail.refresh())}
                          />
                        }
                      >
                        <Loading rows={5} />
                      </Show>
                    </Pane>
                  }
                >
                  {(c) => (
                    <Show
                      when={route().address}
                      fallback={
                        <DirectoryDetail
                          contact={c}
                          error={failure()?.error.message ?? detail.error()?.message}
                          onRetry={() => (failure() ? retryChange() : void detail.refresh())}
                          navigation={nav()}
                          canWrite={canWrite(c.bookId)}
                          onEdit={edit}
                          onClose={back}
                          onChanged={changed}
                          refresh={refresh}
                          onAddress={(id) => change(editHref(route().reader, "address", id))}
                          userId={props.userId}
                          availability={props.availability}
                          timeZone={props.timeZone}
                        />
                      }
                    >
                      <Pane detail label={t().address} back={{ label: t().close, onClick: cancel }}>
                        <Show
                          when={canWrite(c.bookId) && c.addresses.some((a) => a.id === route().address)}
                          fallback={
                            <Empty
                              illustration={<Illustration name="missing" />}
                              text={d().addressUnavailableDescription}
                              inlineAction={{ label: d().backToContact, onClick: cancel }}
                            />
                          }
                        >
                          <ContactAddressEditor
                            contact={c}
                            addressId={route().address!}
                            geoAvailability={props.availability}
                            onCancel={cancel}
                            onSaved={changed}
                            onReload={() => {
                              cancel();
                              void detail.refresh();
                            }}
                          />
                        </Show>
                      </Pane>
                    </Show>
                  )}
                </Show>
              </Show>
            }
          >
            <DirectoryEditor
              contact={route().create ? undefined : (contact() ?? undefined)}
              bookId={route().create ? defaultBook()!.id : contact()!.bookId}
              navigation={nav()}
              timeZone={props.timeZone}
              seed={route().seed}
              tag={filters().tag}
              onCancel={cancel}
              onSaved={changed}
              availability={props.availability}
            />
          </Show>
        </Pane.Split>
      </Workspace>
    </>
  );
}
