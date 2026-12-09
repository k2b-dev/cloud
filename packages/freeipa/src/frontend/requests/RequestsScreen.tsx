import AdminWorkspace from "@k2b/cloud/ssr/AdminWorkspace";
import { mutation, query } from "@k2b/stdlib/solid";
import { Button, Dialog, Facts, Failed, Field, Input, type NavProps, Notice, Pane, Table, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { AccountRequest } from "../../backend/requests";
import { type RequestMessages, requestMessages } from "./messages";

/** `source` is Core's code when `code` is `refused`. */
type Refusal = { code: string; suggestion?: string; source?: string };

/** Core's refusals the administrator can act on; any other code keeps the generic `refused` text. */
const sourceText = (t: RequestMessages, source: string | undefined) =>
  source === "local_linux_identity" ? t.refusedLinuxIdentity : source === "account_conflict" ? t.refusedAccountConflict : null;

/** A page of requests; `next` continues after its last one. */
type Page = { requests: AccountRequest[]; next: string | null };

/** The first page as the server read it; null when the read failed. */
export type RequestsPage = Page | null;

/** A refusal of the server, in the administrator's words. */
class Refused extends Error {
  constructor(
    readonly refusal: Refusal,
    text: string,
  ) {
    super(text);
  }
}

/** Refusals about the username, which stand at its field. */
const HANDLE_REFUSALS = ["handle_required", "handle_taken", "entry_exists"];

const nameOf = (request: AccountRequest) => request.displayName || `${request.givenName} ${request.familyName}`;

/**
 * A refusal in the administrator's words; an unknown code is the generic one. A request of a Cloud account carries the
 * account's username, which the administrator cannot change, so a refusal about it says what is left to do.
 */
const refusalText = (t: RequestMessages, refusal: Refusal, account = false) => {
  if (account && HANDLE_REFUSALS.includes(refusal.code)) return t.accountHandleTaken;
  if (refusal.code === "handle_taken" && refusal.suggestion) return t.handleSuggestion({ suggestion: refusal.suggestion });
  const source = refusal.code === "refused" ? sourceText(t, refusal.source) : null;
  if (source) return source;
  const known = t[refusal.code as keyof RequestMessages];
  return typeof known === "string" ? known : t.unavailable;
};

/** A username FreeIPA takes, from the email's local part: lower case letters, digits, dot, dash and underscore. */
const usernameFrom = (email: string) =>
  (email.split("@")[0] ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 32);

/** The server's refusal of a response that is not ok. */
const refusalOf = async (t: RequestMessages, response: { json(): Promise<unknown> }, account = false) => {
  const refusal = ((await response.json().catch(() => null)) as Refusal | null) ?? { code: "unavailable" };
  return new Refused(refusal, refusalText(t, refusal, account));
};

/**
 * One request: what the person gave, the username for a person without a Cloud account, and the decision. Declining
 * asks for an optional reason first.
 */
function ReviewDialog(props: { t: RequestMessages; request: AccountRequest; close: (message: string | null) => void }) {
  const [handle, setHandle] = createSignal(props.request.handle ?? usernameFrom(props.request.email));
  const [declining, setDeclining] = createSignal(false);
  const [reason, setReason] = createSignal("");
  const [handleMissing, setHandleMissing] = createSignal(false);
  const unreachable = (abortSignal: AbortSignal) => () => {
    abortSignal.throwIfAborted();
    throw new Error(props.t.unavailable);
  };
  const approval = mutation.create({
    mutation: async (handle: string | undefined, { abortSignal }) => {
      const response = await apiClient.requests[":id"].approve
        .$post({ param: { id: props.request.id }, json: handle ? { handle } : {} }, { init: { signal: abortSignal } })
        .catch(unreachable(abortSignal));
      if (response.ok) return (await response.json()).handle;
      const refused = await refusalOf(props.t, response, props.request.account !== null);
      // a taken name comes with a free one, ready to approve again
      if (!props.request.account && refused.refusal.suggestion) setHandle(refused.refusal.suggestion);
      throw refused;
    },
  });
  const denial = mutation.create({
    mutation: async (reason: string, { abortSignal }) => {
      const response = await apiClient.requests[":id"].deny
        .$post({ param: { id: props.request.id }, json: { reason: reason.trim() || undefined } }, { init: { signal: abortSignal } })
        .catch(unreachable(abortSignal));
      if (!response.ok) throw await refusalOf(props.t, response);
    },
  });
  onCleanup(() => {
    approval.abort();
    denial.abort();
  });
  const busy = () => approval.loading() || denial.loading();
  // only a request without a Cloud account has a username field; an account's refusal stands in the notice
  const aboutHandle = (error: Error | null) =>
    !props.request.account && error instanceof Refused && HANDLE_REFUSALS.includes(error.refusal.code);
  const handleError = () => {
    if (handleMissing()) return props.t.handle_required;
    const error = approval.error();
    return error && aboutHandle(error) ? error.message : undefined;
  };
  const error = () => {
    const failed = declining() ? denial.error() : approval.error();
    return failed && !aboutHandle(failed) ? failed.message : null;
  };
  const approve = async () => {
    const name = handle().trim();
    if (!props.request.account && !name) return setHandleMissing(true);
    if ((await approval.mutate(props.request.account ? undefined : name)) === "success")
      props.close(props.t.approved({ handle: approval.data() ?? name }));
  };
  const decline = async () => {
    if ((await denial.mutate(reason())) === "success") props.close(props.t.declined);
  };
  const facts = () => [
    { label: props.t.email, value: props.request.email, copy: props.request.email },
    ...(props.request.phone ? [{ label: props.t.phone, value: props.request.phone }] : []),
    { label: props.t.cloudAccount, value: props.request.account ? (props.request.handle ?? "") : props.t.noAccount },
    ...(props.request.comment ? [{ label: props.t.purpose, value: props.request.comment, quote: true }] : []),
  ];
  return (
    <Dialog
      title={declining() ? props.t.declineTitle({ name: nameOf(props.request) }) : props.t.reviewTitle({ name: nameOf(props.request) })}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(null);
      }}
      foot={
        <Show
          when={declining()}
          fallback={
            <>
              <Button disabled={busy()} onClick={() => setDeclining(true)}>
                {props.t.decline}
              </Button>
              <Button variant="primary" icon="check" mutation={approval} failed={false} action={() => void approve()}>
                {props.t.approve}
              </Button>
            </>
          }
        >
          <Button disabled={busy()} onClick={() => setDeclining(false)}>
            {props.t.back}
          </Button>
          <Button variant="primary" icon="x" mutation={denial} failed={false} action={() => void decline()}>
            {props.t.declineRequest}
          </Button>
        </Show>
      }
    >
      <Show
        when={error()}
        fallback={
          // why an earlier approval stopped, until this one answers
          <Show when={!declining() && props.request.failure}>
            {(failure) => (
              <Notice tone="warn" icon="alert-triangle">
                {refusalText(
                  props.t,
                  { code: failure(), ...(props.request.failureSource ? { source: props.request.failureSource } : {}) },
                  props.request.account !== null,
                )}
              </Notice>
            )}
          </Show>
        }
      >
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
      <Show
        when={declining()}
        fallback={
          <>
            <Facts items={facts()} />
            <Show when={!props.request.account}>
              <Field name="handle" label={props.t.username} hint={props.t.usernameHint} required error={handleError()}>
                <Input
                  value={handle()}
                  disabled={busy()}
                  onInput={(value) => {
                    setHandle(value);
                    setHandleMissing(false);
                  }}
                  autocomplete="off"
                />
              </Field>
            </Show>
          </>
        }
      >
        <Field name="reason" label={props.t.reason} hint={props.t.reasonHint} optional={props.t.optional}>
          <Input multiline value={reason()} disabled={busy()} onInput={setReason} />
        </Field>
      </Show>
    </Dialog>
  );
}

/** The requests that wait for an administrator, oldest first; a row opens the request to approve or decline it. */
export default function RequestsScreen(props: { nav: NavProps; initial: RequestsPage }) {
  const locale = useLocale();
  const t = createMemo(() => requestMessages.resolve([locale()]).t);
  const toast = useToast();
  // a first read that failed on the server waits for the retry
  const [retried, setRetried] = createSignal(false);
  const pages = query.createInfinite<"requests", Page, string>({
    source: () => "requests",
    initial: { source: "requests", pages: props.initial ? [props.initial] : [] },
    enabled: () => props.initial !== null || retried(),
    loadPage: async (_, { cursor, abortSignal }) => {
      const response = await apiClient.requests.$get({ query: cursor ? { after: cursor } : {} }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().loadFailed);
      return response.json();
    },
    getNextCursor: (page) => page.next,
  });
  onCleanup(pages.abort);
  // a failed read of the whole list stands above it and is tried again as one; the table loads the next page near the
  // list's end and tries a failed one again itself
  const [refreshFailed, setRefreshFailed] = createSignal(false);
  const refresh = async () => {
    setRefreshFailed(false);
    await pages.refresh();
    setRefreshFailed(pages.error() !== null);
  };
  // a decided request leaves the list at once; the next read confirms it
  const [decided, setDecided] = createSignal<ReadonlySet<string>>(new Set());
  const rows = () =>
    pages
      .pages()
      .flatMap((page) => page.requests)
      .filter((row) => !decided().has(row.id));
  const neverLoaded = () => pages.pages().length === 0 && !pages.loading();
  const [open, setOpen] = createSignal<AccountRequest | null>(null);
  const date = (iso: string) => new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(iso));
  const stateOf = (request: AccountRequest) => {
    if (request.status === "approving") return { text: t().stateApproving, tone: undefined };
    if (request.failure) return { text: t().stateStopped, tone: "warn" as const };
    return { text: t().stateWaiting, tone: undefined };
  };
  const mark = (request: AccountRequest) =>
    request.account ? { icon: "user-check", color: "#2563eb" } : { icon: "user-plus", color: "#7e22ce" };
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().requests} scrollKey="freeipa-requests">
        <Show
          when={!neverLoaded()}
          fallback={
            <Failed
              text={t().loadFailed}
              onRetry={() => {
                if (retried()) void refresh();
                else setRetried(true);
              }}
            />
          }
        >
          <Table
            label={t().requests}
            rows={rows()}
            rowKey={(row) => row.id}
            loading={pages.loading()}
            paging={pages}
            open={(row) => ({ onOpen: () => setOpen(row) })}
            empty={{ icon: "user-plus", text: t().empty }}
            // on the phone the email is always the second line; a state other than waiting stands before it
            phone={(row) => ({
              mark: mark(row),
              time: date(row.createdAt),
              lines: [
                nameOf(row),
                row.status === "pending" && !row.failure ? (
                  row.email
                ) : (
                  <>
                    <Text tone={stateOf(row).tone}>{stateOf(row).text}</Text> · {row.email}
                  </>
                ),
              ],
            })}
            columns={[
              {
                title: t().person,
                width: { min: 180, default: 240 },
                mark,
                cell: (row) => <Text weight="strong">{nameOf(row)}</Text>,
              },
              { title: t().email, width: { min: 180, default: 260 }, cell: (row) => row.email },
              {
                title: t().cloudAccount,
                width: { min: 120, default: 160 },
                drop: true,
                cell: (row) => (row.account ? row.handle : <Text muted>{t().noAccount}</Text>),
              },
              { title: t().requested, width: { min: 110, default: 130 }, drop: true, cell: (row) => date(row.createdAt) },
              {
                title: t().state,
                width: { min: 120, default: 160 },
                drop: true,
                cell: (row) => <Text tone={stateOf(row).tone}>{stateOf(row).text}</Text>,
              },
            ]}
          />
          <Show when={refreshFailed() && pages.error()}>
            {(error) => (
              <Notice tone="bad" icon="alert-circle" primary={{ label: t().retry, onClick: () => void refresh() }}>
                {error().message}
              </Notice>
            )}
          </Show>
        </Show>
      </Pane>
      <Show when={open()} keyed>
        {(request) => (
          <ReviewDialog
            t={t()}
            request={request}
            close={(message) => {
              setOpen(null);
              if (!message) return;
              setDecided(new Set([...decided(), request.id]));
              toast(message, { status: "ok" });
              void refresh();
            }}
          />
        )}
      </Show>
    </AdminWorkspace>
  );
}
