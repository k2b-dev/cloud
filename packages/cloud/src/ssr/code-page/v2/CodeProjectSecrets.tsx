import { documentNavigate, refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { confirm, Menu, Notice, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import type { CodePageData, CodePageReady, CodePageSecret } from "../data";
import { type CodePageMessages, codePageMessages } from "../messages";
import { deleteSecret, resubmitLatest, SECRET_ROWS, secretAddress, secretPageUrl } from "../secret-writes";
import { CreateSecretDialog, SecretBindingDialog, SecretValueDialog } from "./CodeProjectSecretDialogs";

/** The one secret dialog that is open: create one, enter or replace a value, or change the URL. */
type OpenDialog = { kind: "create" } | { kind: "value" | "binding"; secret: CodePageSecret };

/**
 * The secrets as v2 Rights draws them (mockup cloud-dev/code-ueberall v4): one flat row per secret with its name, where
 * it goes and since when, and "Replace"; "None." without one; "Add secret" under the list. The dialogs and notices are
 * v2 (`CodeProjectSecretDialogs`) and write as the v1 secrets tab does.
 */
export function CodeSecretsList(props: {
  data: CodePageData;
  state: CodePageReady;
  words: { none: string; add: string; replace: string; more: string };
}): JSX.Element {
  const locale = useLocale();
  const t = createMemo(() => codePageMessages.resolve([locale()]).t);
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.data.dates.timeZone, day: "2-digit", month: "2-digit" }).format(new Date(iso));
  const [all, setAll] = createSignal(false);
  const [dialog, setDialog] = createSignal<OpenDialog | null>(null);
  const close = () => setDialog(null);
  const secrets = () => props.state.secrets;
  const selected = () => secrets()?.items.find((item) => item.name === secrets()?.selected) ?? null;
  const secretDialog = (kind: "value" | "binding") => {
    const open = dialog();
    return open && open.kind === kind ? open.secret : null;
  };
  return (
    <Show when={secrets()} fallback={<p class="cp-muted">{t().secretLoadFailedTitle}</p>}>
      {(list) => (
        <>
          <SecretNotices
            data={props.data}
            state={props.state}
            t={t()}
            secret={selected()}
            enterAgain={(secret) => setDialog({ kind: "value", secret })}
          />
          <Show when={list().items.length > 0} fallback={<p class="cp-muted">{props.words.none}</p>}>
            <ul class="cp-grants">
              <For each={all() ? list().items : list().items.slice(0, SECRET_ROWS)}>
                {(secret) => (
                  <FlatSecretRow
                    state={props.state}
                    secret={secret}
                    t={t()}
                    date={date}
                    words={props.words}
                    open={(kind) => setDialog({ kind, secret })}
                  />
                )}
              </For>
            </ul>
            <Show when={!all() && list().items.length > SECRET_ROWS}>
              <button type="button" class="cp-link cp-after" onClick={() => setAll(true)}>
                {t().showMore({ count: list().items.length - SECRET_ROWS })}
              </button>
            </Show>
            <Show when={list().more}>
              <p class="cp-muted cp-after">{t().secretMore}</p>
            </Show>
          </Show>
          <p class="cp-after">
            <button type="button" class="cp-sbtn" onClick={() => setDialog({ kind: "create" })}>
              <i class="ti ti-plus" aria-hidden="true" />
              {props.words.add}
            </button>
          </p>
          {/* the dialogs belong to the Code page: their main button is its blue primary, also inside the assistant */}
          <Show when={dialog()}>
            <span class="k2-ui cp-ai" data-k2b-primary="blue">
              <Switch>
                <Match when={dialog()?.kind === "create"}>
                  <CreateSecretDialog data={props.data} state={props.state} t={t()} close={close} />
                </Match>
                <Match when={secretDialog("value")}>
                  {(secret) => <SecretValueDialog data={props.data} state={props.state} t={t()} secret={secret()} close={close} />}
                </Match>
                <Match when={secretDialog("binding")}>
                  {(secret) => <SecretBindingDialog data={props.data} state={props.state} t={t()} secret={secret()} close={close} />}
                </Match>
              </Switch>
            </span>
          </Show>
        </>
      )}
    </Show>
  );
}

function FlatSecretRow(props: {
  state: CodePageReady;
  secret: CodePageSecret;
  t: CodePageMessages;
  date: (iso: string) => string;
  words: { replace: string; more: string };
  open: (kind: "value" | "binding") => void;
}) {
  const t = () => props.t;
  const toast = useToast();
  const removal = mutation.create({
    mutation: async () => {
      if (!(await deleteSecret(props.state, props.secret)))
        return void toast(t().secretDeleteFailedTitle, { status: "bad", retry: () => removal.mutate(undefined) });
      toast(t().secretDeleted, { status: "ok" });
      refreshCurrentPath();
    },
  });
  const remove = async () => {
    const confirmed = await confirm({
      title: t().secretDeleteTitle({ name: props.secret.name }),
      description: t().secretDeleteBody,
      confirm: t().secretDeleteConfirm,
      danger: true,
    });
    if (confirmed) await removal.mutate(undefined);
  };
  const meta = () =>
    [
      t().secretOnlyTo({ address: secretAddress(props.secret) }),
      props.secret.configured && props.secret.valueSetAt
        ? t().secretChangedBy({ date: props.date(props.secret.valueSetAt), name: props.secret.valueSetBy?.name ?? null })
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <li class="cp-grant">
      <span class="cp-w cp-mono">{props.secret.name}</span>
      <span class="cp-o">{meta()}</span>
      <span class="cp-s">
        <Show when={!props.secret.configured}>
          <span class="cp-state" data-tone="bad" title={t().secretMissingEffect}>
            {t().secretNoValue}
          </span>
        </Show>
        <button type="button" class="cp-sbtn" onClick={() => props.open("value")}>
          {props.secret.configured ? props.words.replace : t().secretEnterValue}
        </button>
        <Menu
          label={props.words.more}
          disabled={removal.loading()}
          items={[
            { label: t().secretChangeAddress, icon: "world", onClick: () => props.open("binding") },
            ...(props.secret.configured ? [{ label: t().secretRemove, icon: "trash", danger: true, onClick: () => void remove() }] : []),
          ]}
        />
      </span>
    </li>
  );
}

/** What just happened to a secret, from the URL, so a reload keeps it; "unclear" offers only "Check status". */
function SecretNotices(props: {
  data: CodePageData;
  state: CodePageReady;
  t: CodePageMessages;
  secret: CodePageSecret | null;
  enterAgain: (secret: CodePageSecret) => void;
}) {
  const t = () => props.t;
  const toast = useToast();
  const notice = () => props.state.secrets?.notice ?? null;
  const resubmit = mutation.create({
    mutation: async (name: string) => {
      if (!props.state.secrets?.latest) return;
      const failure = await resubmitLatest(props.state);
      // A newer version exists: the page is behind, so "Check status" loads it; any other failure can be tried again.
      if (failure === "conflict")
        return void toast(t().secretSubmitFailedTitle, {
          status: "bad",
          action: { label: t().checkStatus, onClick: () => refreshCurrentPath() },
        });
      if (failure) return void toast(t().secretSubmitFailedTitle, { status: "bad", retry: () => resubmit.mutate(name) });
      documentNavigate(secretPageUrl(props.data, { secret: name, notice: "submitted" }));
    },
  });
  const unsubmitted = () => (notice() === null ? (props.state.secrets?.items.find((item) => item.unsubmitted) ?? null) : null);
  return (
    <Switch>
      <Match when={notice() === "replaced"}>
        <Notice tone="neutral" icon="circle-check" inset title={t().secretReplacedTitle}>
          {t().secretReplacedDetail}
        </Notice>
      </Match>
      <Match when={notice() === "saved"}>
        <Notice tone="neutral" icon="circle-check" inset title={t().secretSavedTitle}>
          {t().secretSavedDetail}
        </Notice>
      </Match>
      <Match when={notice() === "submitted" && props.state.waiting}>
        {(waiting) => (
          <Notice tone="neutral" icon="circle-check" inset title={t().secretSubmittedTitle({ version: waiting().number })}>
            {waiting().status === "pending"
              ? t().secretSubmittedWaiting({ running: props.state.active?.number ?? null })
              : t().secretSubmittedReady}
          </Notice>
        )}
      </Match>
      <Match when={notice() === "submit-failed"}>
        <Notice tone="bad" inset>
          {t().secretSubmitFailed}
        </Notice>
      </Match>
      <Match when={notice() === "refused" && props.secret}>
        {(secret) => (
          <Notice tone="bad" inset primary={{ label: t().secretEnterAgain, onClick: () => props.enterAgain(secret()) }}>
            {t().secretRefused({ name: secret().name })}
          </Notice>
        )}
      </Match>
      <Match when={notice() === "unknown"}>
        <Notice
          tone="warn"
          inset
          title={t().secretUnknown}
          primary={{
            label: t().checkStatus,
            href: secretPageUrl(props.data, props.secret ? { secret: props.secret.name } : {}),
          }}
        >
          {t().secretUnknownNext}
        </Notice>
      </Match>
      <Match when={unsubmitted()}>
        {(secret) => (
          <Notice
            tone="warn"
            icon="user-shield"
            inset
            title={t().secretUnsubmittedTitle}
            primary={{
              label: t().secretSubmitVersion({ version: (props.state.secrets?.latest?.number ?? 0) + 1 }),
              busy: resubmit.loading(),
              onClick: () => void resubmit.mutate(secret().name),
            }}
          >
            {`${secret().name}: ${t().secretUnsubmittedDetail}`}
          </Notice>
        )}
      </Match>
    </Switch>
  );
}
