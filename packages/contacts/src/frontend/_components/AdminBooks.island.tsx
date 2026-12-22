import { openAccessDialog } from "@k2b/cloud/access/v2";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Pagination } from "@k2b/ui";
import { Bar, Chip, Figures, HeadSearch, Illustration, type NavProps, Pane, Table, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import type { ContactBookAdminListItem } from "../../service/types";
import { pagesMessages } from "../pages-messages";
import { readErrorMessage } from "./api";
import { bookMessages } from "./book-messages";
import { resultsMessages } from "./results-messages";

type Book = Pick<ContactBookAdminListItem, "id" | "name" | "description" | "contactCount" | "permissionCount">;

type Props = {
  nav: NavProps;
  rows: Book[];
  summary: { total: number; orphaned: number; totalContacts: number; totalPermissions: number };
  search: string;
  page: number;
  totalPages: number;
};

const root = "/admin/contacts";
const href = (search: string) => (search ? `${root}?search=${encodeURIComponent(search)}` : root);

const openPermissionDialog = async (book: Pick<Book, "id" | "name">, locale: string, signal: AbortSignal) => {
  const t = bookMessages.resolve([locale]).t;
  const response = await apiClient.admin.books[":bookId"].access.$get({ param: { bookId: book.id } }, { init: { signal } });
  if (!response.ok) throw new Error(await readErrorMessage(response, t.loadPermissionsFailed));
  const initialEntries = await response.json();
  // A late response must not open the dialog over another page.
  if (signal.aborted) return;
  // Set by every saved change, also when a later one fails and the person discards the rest.
  let wrote = false;
  await openAccessDialog({
    target: { type: "contacts.book", id: book.id },
    resourceName: book.name,
    subtitle: t.accessDialogSubtitle,
    initialEntries,
    signal,
    grantAccess: async (principal, permission) => {
      const response = await apiClient.admin.books[":bookId"].access.$post({
        param: { bookId: book.id },
        json: { principal, permission },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t.adminGrantAccessFailed));
      wrote = true;
      return response.json();
    },
    updateAccess: async (accessId, permission) => {
      const response = await apiClient.admin.books[":bookId"].access[":accessId"].$patch({
        param: { bookId: book.id, accessId },
        json: { permission },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t.adminUpdateAccessFailed));
      wrote = true;
    },
    revokeAccess: async (accessId) => {
      const response = await apiClient.admin.books[":bookId"].access[":accessId"].$delete({
        param: { bookId: book.id, accessId },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t.adminRevokeAccessFailed));
      wrote = true;
    },
  });
  // Refresh only the page that opened the dialog.
  if (wrote && !signal.aborted) refreshCurrentPath();
};

export default function AdminBooks(props: Props) {
  const locale = useLocale();
  const t = createMemo(() => pagesMessages.resolve([locale()]).t);
  const results = createMemo(() => resultsMessages.resolve([locale()]).t);
  const actions = createMemo(() => bookMessages.resolve([locale()]).t);
  const toast = useToast();
  const [opening, setOpening] = createSignal<string>();
  const permissions = mutation.create<void, Book>({
    abortOnCleanup: true,
    mutation: (book, { abortSignal }) => {
      setOpening(book.id);
      return openPermissionDialog(book, locale(), abortSignal);
    },
    onError: (error, _, run) => toast(error.message, { status: "bad", retry: run.retry }),
    onFinally: () => setOpening(undefined),
  });

  const access = (book: Book) =>
    book.permissionCount ? t().accessEntryCount({ count: book.permissionCount }) : <Chip status="bad">{t().statOrphanedNoAccess}</Chip>;
  const mark = { icon: "address-book" };

  return (
    <AdminWorkspace nav={props.nav}>
      <Pane
        label={t().adminTitle}
        scrollKey="contacts-admin-books"
        head={
          <Bar
            start={<Text type="lead">{t().adminTitle}</Text>}
            end={
              <HeadSearch
                name="search"
                label={t().adminSearchLabel}
                placeholder={t().adminSearchPlaceholder}
                value={props.search}
                send={{
                  action: root,
                  clearOnEscape: true,
                  onSearch: (text) => void swapPage(href(text.trim()), { replace: true }),
                }}
              />
            }
          />
        }
      >
        <Figures
          value={props.summary.total}
          label={props.search ? t().statBooksFiltered : t().statBooks}
          meta={t().booksCount({ count: props.rows.length, total: props.summary.total })}
          figures={[
            { label: t().statOrphaned, value: props.summary.orphaned, status: props.summary.orphaned ? "bad" : undefined },
            { label: t().statAccessEntries, value: props.summary.totalPermissions },
            { label: t().statContacts, value: props.summary.totalContacts },
          ]}
        />
        <Table
          label={t().statBooks}
          rows={props.rows}
          rowKey={(book) => book.id}
          columns={[
            {
              title: t().columnBook,
              width: { min: 130, default: 210 },
              mark: () => mark,
              cell: (book) => <Text title={book.name}>{book.name}</Text>,
            },
            {
              title: t().columnDescription,
              width: { min: 140, default: 280 },
              rest: true,
              cell: (book) =>
                book.description ? <Text title={book.description}>{book.description}</Text> : <Text muted>{t().noDescription}</Text>,
            },
            { title: t().columnContacts, width: { min: 90, default: 110 }, align: "end", cell: (book) => book.contactCount },
            { title: t().columnPermissions, width: { min: 150, default: 180 }, cell: access },
          ]}
          phone={(book) => ({
            mark,
            lines: [
              book.name,
              <>
                {results().contactCount({ total: book.contactCount })} · {access(book)}
              </>,
            ],
          })}
          expand={{
            when: (book) => !!book.description,
            content: (book) => <Text>{book.description}</Text>,
          }}
          rowAction={(book) => ({
            label: actions().managePermissionsFor({ name: book.name }),
            icon: opening() === book.id ? "loader-2" : "shield",
            // Keep the initiating button focusable so the dialog can return focus to it.
            disabled: permissions.loading() && opening() !== book.id,
            onClick: () => void permissions.mutate(book),
          })}
          empty={
            props.search
              ? {
                  illustration: <Illustration name="search" />,
                  text: t().emptyFiltered({ search: props.search }),
                  inlineAction: { label: results().clearSearch, href: root, onNavigate: () => swapPage(root, { replace: true }) },
                }
              : { illustration: <Illustration name="folder" />, text: t().emptyAll }
          }
        />
        <Pagination
          currentPage={props.page}
          totalPages={props.totalPages}
          baseUrl={`${href(props.search)}${props.search ? "&" : "?"}page=`}
        />
      </Pane>
    </AdminWorkspace>
  );
}
