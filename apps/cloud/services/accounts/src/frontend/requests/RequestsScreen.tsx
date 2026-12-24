import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Chip,
  Dialog,
  Field,
  Illustration,
  Inline,
  Input,
  Notice,
  Pane,
  StatusRow,
  Table,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { usePageSwap } from "@/frontend/lib/page-swap";
import AccountsNav from "../AccountsNav";
import { useAccountsMessages } from "../messages";
import { useRequestMessages } from "./messages";
import { type RequestRow, requestRow } from "./request-rows";
import { REQUEST_STATUSES, REQUESTS_PER_PAGE, type RequestStatusView, requestHref, requestsHref } from "./requests-url";

export type { RequestRow } from "./request-rows";

export type RequestsScreenProps = {
  status: RequestStatusView;
  /** The server's first page. */
  requests: RequestRow[];
  total: number;
  /** The person's time zone, for the dates of the pages the list loads at its end. */
  timeZone: string;
  /** Creating an account from a request needs FreeIPA, as before v2. */
  freeIpaEnabled: boolean;
  /** Of the pending requests on this page: when the oldest came, formatted, and how many wait longer than a week. */
  oldest: string | null;
  overdue: number;
  pendingRequests: number;
};

const statusTone = { pending: "warn", completed: "ok", denied: "bad" } as const;

type FirstPage = Pick<RequestsScreenProps, "requests" | "total" | "status">;
/** One page of the list, and the number of the page after it while there is one. */
type RequestPage = { rows: RequestRow[]; next: number | null };
const firstPage = (first: FirstPage): RequestPage => ({ rows: first.requests, next: first.total > first.requests.length ? 2 : null });

/** Account requests on v2: the status views as tabs, one row per request, create and deny at the row's end. */
export default function RequestsScreen(props: RequestsScreenProps) {
  const t = useAccountsMessages();
  const r = useRequestMessages();
  const locale = useLocale();
  const { showChanges } = usePageSwap();
  const [denying, setDenying] = createSignal<RequestRow | null>(null);
  const statusLabel = (value: RequestStatusView) =>
    value === "all" ? t().all : value === "pending" ? t().pending : value === "completed" ? t().completed : t().denied;

  const newUser = { label: t().newUser, icon: "user-plus", href: "/app/accounts/users/new" };

  // The server sends the first page; the next ones load as the table's end comes near (#6152). A new first page (after
  // a denial) starts the list again, without asking the server for it once more.
  const list = query.createInfinite<FirstPage, RequestPage, number>({
    source: () => ({ requests: props.requests, total: props.total, status: props.status }),
    isSameSource: (left, right) => left.requests === right.requests && left.status === right.status,
    initial: { source: { requests: props.requests, total: props.total, status: props.status }, pages: [firstPage(props)] },
    loadPage: async (first, { cursor, abortSignal }) => {
      if (cursor === undefined) return firstPage(first);
      const response = await apiClient["account-requests"].$get(
        {
          query: {
            page: String(cursor),
            per_page: String(REQUESTS_PER_PAGE),
            ...(first.status === "all" ? { scope: "all" as const } : { status: first.status }),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(`Requests page ${cursor} failed with ${response.status}`);
      const answer = await response.json();
      const format = { locale: locale(), timeZone: props.timeZone, now: Date.now(), waited: (days: number) => r().waited({ days }) };
      return { rows: answer.requests.map((request) => requestRow(request, format)), next: answer.pagination.has_next ? cursor + 1 : null };
    },
    getNextCursor: (page) => page.next,
  });
  const rows = createMemo(() => {
    const known = new Set<string>();
    // a request that moved up a page since an earlier one was read stands once
    return list.pages().flatMap((page) =>
      page.rows.filter((request) => {
        if (known.has(request.id)) return false;
        known.add(request.id);
        return true;
      }),
    );
  });

  return (
    <Workspace
      // the head keeps the view tabs; the main action stands at the sidebar's top
      sidebar={<AccountsNav active="requests" pendingRequests={props.pendingRequests} primary={newUser} />}
      head={
        <Bar
          start={
            <Tabs
              label={t().requestStatus}
              items={REQUEST_STATUSES.map((value) => ({
                label: statusLabel(value),
                href: requestsHref(value),
                current: value === props.status,
                count: value === "pending" && props.pendingRequests > 0 ? props.pendingRequests : undefined,
              }))}
            />
          }
        />
      }
      primary={newUser}
    >
      <Show when={denying()}>
        {(request) => (
          <DenyDialog
            request={request()}
            close={(denied) => {
              setDenying(null);
              if (denied) void showChanges();
            }}
          />
        )}
      </Show>
      <Pane
        label={t().requests}
        scrollKey="accounts-requests"
        status={
          <StatusRow
            // k2b-ui gap: the mockup sets the count as the hero figure of the statement; StatusRow has a lead line only.
            lead={r().lead({ count: props.total, status: props.status })}
            facts={props.oldest ? [{ before: r().oldestBefore, value: props.oldest }] : undefined}
            // the one exception of the queue belongs to the statement and stays on the phone
            marks={props.overdue > 0 && <Chip status="warn">{r().overdue({ count: props.overdue })}</Chip>}
          />
        }
      >
        {/* k2b-ui gap: a table with column widths (data-grid) draws a line under its last row; the look rules want none. */}
        <Table
          label={t().requests}
          rows={rows()}
          rowKey={(request) => request.id}
          sticky
          // only the rows in view stand; while the next page loads, its rows have a request's shape: the avatar and its name
          virtual={{ restoreKey: `accounts-requests:${props.status}` }}
          paging={list}
          loadingShape={{ lead: "avatar" }}
          // k2b-ui gap: a Table opens every row or none; only pending requests have a page to open (the new-user form
          // with the request). In the pending view every row opens it, so the phone keeps "create" and "deny" there.
          open={props.status === "pending" && props.freeIpaEnabled ? (request) => ({ href: requestHref(request.id) }) : undefined}
          empty={
            props.status === "pending"
              ? { illustration: <Illustration name="done" />, text: r().emptyPending }
              : { illustration: <Illustration name="welcome" />, text: t().noRequests }
          }
          // k2b-ui gap: on the phone an address without a break point runs a few signs past the edge of the second line.
          phone={(request) => ({
            lines: [request.name, `${request.email} · ${request.requested}`],
            avatar: { name: request.name },
            // one status view says the state already; only "Alle" names it per request
            marks:
              props.status === "all" || request.waited ? (
                <>
                  {props.status === "all" && <Chip status={statusTone[request.status]}>{statusLabel(request.status)}</Chip>}
                  {request.waited && <Chip status="warn">{request.waited}</Chip>}
                </>
              ) : undefined,
          })}
          columns={[
            {
              title: t().request,
              width: { min: 180, default: 200 },
              cell: (request) => (
                <Inline>
                  <Avatar name={request.name} decorative />
                  <Text weight="strong">{request.name}</Text>
                </Inline>
              ),
            },
            { title: t().email, width: { min: 160, default: 220 }, cell: (request) => request.email, drop: true },
            ...(props.status === "all"
              ? [
                  {
                    title: t().status,
                    width: { min: 140, default: 150 },
                    cell: (request: RequestRow) => <Chip status={statusTone[request.status]}>{statusLabel(request.status)}</Chip>,
                  },
                ]
              : []),
            {
              title: t().requested,
              width: { min: 190, default: 200 },
              // the date, and how long it has waited where that is longer than a week
              cell: (request) => (
                <Inline>
                  <Text>{request.requested}</Text>
                  <Show when={request.waited}>{(waited) => <Chip status="warn">{waited()}</Chip>}</Show>
                </Inline>
              ),
              drop: true,
            },
            { title: t().comment, width: { min: 140, default: 220 }, cell: (request) => request.comment || "–", drop: true },
            // only pending requests have deeds: the views of decided ones leave the column out
            ...(props.status === "pending" || props.status === "all"
              ? [
                  {
                    title: t().actions,
                    width: { min: 210, default: 220 },
                    cell: (request: RequestRow) =>
                      request.status === "pending" ? (
                        <Inline>
                          <Show when={props.freeIpaEnabled}>
                            <Button
                              variant="text"
                              icon="user-plus"
                              href={requestHref(request.id)}
                              title={r().createFor({ name: request.name })}
                            >
                              {t().create}
                            </Button>
                          </Show>
                          <Button variant="text" icon="x" onClick={() => setDenying(request)} title={r().denyFor({ name: request.name })}>
                            {t().deny}
                          </Button>
                        </Inline>
                      ) : (
                        "–"
                      ),
                    drop: true,
                  },
                ]
              : []),
          ]}
        />
      </Pane>
    </Workspace>
  );
}

/** Asks once more before a request is denied, with an optional reason the person receives by email. */
function DenyDialog(props: { request: RequestRow; close: (denied: boolean) => void }) {
  const t = useAccountsMessages();
  const r = useRequestMessages();
  const [reason, setReason] = createSignal("");

  const denial = mutation.create({
    mutation: async (reason: string, { abortSignal }) => {
      const response = await apiClient["account-requests"][":id"].deny
        .$post({ param: { id: props.request.id }, json: { reason: reason.trim() || undefined } }, { init: { signal: abortSignal } })
        .catch(() => {
          abortSignal.throwIfAborted();
          throw new Error(t().denyRequestFailed);
        });
      if (!response.ok) {
        const body = response.headers.get("content-type")?.includes("application/json")
          ? ((await response.json().catch(() => null)) as { message?: string } | null)
          : null;
        throw new Error(body?.message ?? t().denyRequestFailed);
      }
    },
  });
  onCleanup(denial.abort);
  const busy = denial.loading;
  const error = () => denial.error()?.message;
  const deny = async () => {
    if ((await denial.mutate(reason())) === "success") props.close(true);
  };
  return (
    <Dialog
      title={t().denyAccountRequest}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(false);
      }}
      foot={
        <>
          <Button onClick={() => props.close(false)} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="x" mutation={denial} failed={false} action={() => void deny()}>
            {t().denyRequest}
          </Button>
        </>
      }
    >
      <Notice tone="warn">{t().denyConfirm({ name: props.request.firstName, email: props.request.email })}</Notice>
      <Field name="reason" label={t().reason} optional={r().optional} hint={t().denyReasonDescription}>
        <Input multiline value={reason()} onInput={setReason} placeholder={t().denyReasonPlaceholder} disabled={busy()} />
      </Field>
      <Show when={error()}>
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}
