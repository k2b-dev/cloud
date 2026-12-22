import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Illustration, NoticeCard, Placeholder, prompts, TextInput, toast, useLocale } from "@k2b/ui";
import { createMemo, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { secretCheck as checkDestination, valueAllowed, writeSecret } from "../../browser/code-secrets";
import { CodeSecretNameSchema } from "../../contracts/code-secrets";
import { Failed } from "./CodeRuns";
import type { CodePageData, CodePageReady, CodePageSecret } from "./data";
import { type CodePageMessages, codePageMessages } from "./messages";
import { Island, Quiet, Row, Status } from "./page-kit";
import {
  type Binding,
  type BindingDraft,
  type BindingErrors,
  bindingErrors,
  bindingLine,
  deleteSecret,
  secretPageUrl as pageUrl,
  parseBinding,
  resubmitLatest,
  SECRET_ROWS,
  secretAddress,
  secretValueSlot,
  submitAndShow,
  writeFailure,
} from "./secret-writes";

function ValueField(props: { t: CodePageMessages; value: string; onInput: (value: string) => void; error?: string; hint?: string }) {
  return (
    <TextInput
      label={props.t.secretValue}
      description={props.hint ?? props.t.secretValueHint}
      password
      icon={false}
      autocomplete="new-password"
      spellcheck={false}
      required
      value={props.value}
      onValueChange={props.onInput}
      error={props.error}
    />
  );
}
function BindingFields(props: {
  t: CodePageMessages;
  draft: BindingDraft;
  onInput: (field: keyof BindingDraft, value: string) => void;
  errors: BindingErrors;
}) {
  return (
    <>
      <div class="cloud-code__secret-fields">
        <TextInput
          label={props.t.secretOrigin}
          type="url"
          monospace
          icon={false}
          required
          spellcheck={false}
          placeholder="https://api.example.com"
          value={props.draft.origin}
          onValueChange={(value) => props.onInput("origin", value)}
          error={props.errors.origin}
        />
        <TextInput
          label={props.t.secretPath}
          monospace
          icon={false}
          required
          spellcheck={false}
          value={props.draft.path}
          onValueChange={(value) => props.onInput("path", value)}
          error={props.errors.path}
        />
      </div>
      <TextInput
        label={props.t.secretHeader}
        monospace
        icon={false}
        required
        spellcheck={false}
        value={props.draft.header}
        onValueChange={(value) => props.onInput("header", value)}
        error={props.errors.header}
      />
    </>
  );
}

function NewBindingNote(props: { t: CodePageMessages; state: CodePageReady }) {
  const next = () => (props.state.secrets?.latest ? props.state.secrets.latest.number + 1 : null);
  return (
    <NoticeCard
      tone="warning"
      icon="ti ti-user-shield"
      title={props.t.secretNewBindingTitle({ version: next() })}
      detail={next() === null ? undefined : props.t.secretNewBindingDetail({ running: props.state.active?.number ?? null })}
    />
  );
}

function CreateDialog(props: { data: CodePageData; state: CodePageReady; t: CodePageMessages; close: () => void }) {
  const t = props.t;
  const [name, setName] = createSignal("");
  const [draft, setDraft] = createSignal<BindingDraft>({ origin: "", path: "/", header: "Authorization" });
  const [value, setValue] = createSignal("");
  const [errors, setErrors] = createSignal<BindingErrors & { name?: string; value?: string }>({});
  const [refused, setRefused] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  // Cancelling during the address check stops the write.
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  // the value goes to the running call only, never as a mutation argument (see secretValueSlot)
  const slot = secretValueSlot();
  onCleanup(slot.clear);
  const create = mutation.create({
    mutation: async (input: { origin: string; secretName: string; binding: Binding }) => {
      const sent = slot.take();
      if (sent === null) return;
      const allowed = await checkDestination(props.state.code.id, input.binding);
      if (allowed === null) {
        setFailure(t.secretCheckFailed);
        return;
      }
      if (!allowed) {
        setRefused(input.origin);
        return;
      }
      if (closed) return;
      // From here the value has left the form: it does not stay in client state, whatever Core answers.
      setValue("");
      const written = await writeSecret(props.state.code.id, {
        name: input.secretName,
        value: sent,
        binding_revision: null,
        binding: input.binding,
      });
      if (!written.ok) {
        setFailure(writeFailure(written.error.status, t));
        return;
      }
      await submitAndShow(props.data, props.state, input.secretName);
      props.close();
    },
  });
  const submit = () => {
    if (create.loading()) return;
    setFailure(null);
    const next = {
      ...bindingErrors(draft(), t),
      name: CodeSecretNameSchema.safeParse(name().trim()).success ? undefined : t.secretNameInvalid,
      value: valueAllowed(value()) ? undefined : t.secretValueInvalid,
    };
    setErrors(next);
    const binding = parseBinding(draft());
    if (Object.values(next).some(Boolean) || !binding.success) return;
    // Everything sent is taken now, together: typing during the check cannot pair a new value with an old address.
    slot.put(value());
    void create.mutate({ origin: draft().origin, secretName: name().trim(), binding: binding.data });
  };
  const originError = () => (refused() === draft().origin ? t.secretOriginInvalid : errors().origin);
  return (
    <form
      class="cloud-code__secret-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextInput
        label={t.secretName}
        description={t.secretNameHint}
        monospace
        icon={false}
        required
        spellcheck={false}
        value={name()}
        onValueChange={setName}
        error={errors().name}
      />
      <BindingFields
        t={t}
        draft={draft()}
        onInput={(field, text) => setDraft({ ...draft(), [field]: text })}
        errors={{ ...errors(), origin: originError() }}
      />
      <ValueField t={t} value={value()} onInput={setValue} error={errors().value} />
      <NewBindingNote t={t} state={props.state} />
      <Show when={failure()}>{(text) => <NoticeCard tone="danger" icon="ti ti-alert-triangle" title={text()} role="alert" />}</Show>
      <div class="cloud-code__dialog-actions">
        <Button type="button" variant="secondary" onClick={() => props.close()}>
          {t.cancel}
        </Button>
        <Button type="submit" variant="primary" loading={create.loading()} disabled={refused() === draft().origin}>
          {props.state.secrets?.latest ? t.secretCreateAndSubmit : t.secretCreate}
        </Button>
      </div>
    </form>
  );
}

/** Replacing keeps the binding, so the next run uses it at once and no version or approval is involved. */
function ValueDialog(props: { data: CodePageData; state: CodePageReady; secret: CodePageSecret; t: CodePageMessages; close: () => void }) {
  const t = props.t;
  const [value, setValue] = createSignal("");
  const [error, setError] = createSignal<string | undefined>();
  const [failure, setFailure] = createSignal<string | null>(null);
  // the value goes to the running call only, never as a mutation argument (see secretValueSlot)
  const slot = secretValueSlot();
  onCleanup(slot.clear);
  const replace = mutation.create({
    mutation: async () => {
      const sent = slot.take();
      if (sent === null) return;
      const written = await writeSecret(props.state.code.id, {
        name: props.secret.name,
        value: sent,
        binding_revision: props.secret.binding_revision,
      });
      if (!written.ok) {
        const status = written.error.status;
        // A conflict stays here; a refusal or a lost answer is the page's state, so a reload keeps it.
        if (status === 409) {
          setFailure(writeFailure(status, t));
          return;
        }
        props.close();
        void swapPage(pageUrl(props.data, { secret: props.secret.name, notice: status >= 400 && status < 500 ? "refused" : "unknown" }));
        return;
      }
      props.close();
      void swapPage(pageUrl(props.data, { secret: props.secret.name, notice: "replaced" }));
    },
  });
  const submit = () => {
    if (replace.loading()) return;
    setFailure(null);
    if (!valueAllowed(value())) return setError(t.secretValueInvalid);
    setError(undefined);
    slot.put(value());
    setValue("");
    void replace.mutate(undefined);
  };
  return (
    <form
      class="cloud-code__secret-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p>{t.secretReplaceBody}</p>
      <ValueField t={t} value={value()} onInput={setValue} error={error()} />
      <Show when={failure()}>{(text) => <NoticeCard tone="danger" icon="ti ti-alert-triangle" title={text()} role="alert" />}</Show>
      <div class="cloud-code__dialog-actions">
        <Button type="button" variant="secondary" onClick={() => props.close()}>
          {t.cancel}
        </Button>
        <Button type="submit" variant="primary" loading={replace.loading()}>
          {t.secretSave}
        </Button>
      </div>
    </form>
  );
}

/** Changes the destination in the detail column. Core only accepts a new destination together with a value it receives now. */
function BindingEditor(props: {
  data: CodePageData;
  state: CodePageReady;
  secret: CodePageSecret;
  t: CodePageMessages;
  close: () => void;
}) {
  const t = props.t;
  const [draft, setDraft] = createSignal<BindingDraft>({
    origin: props.secret.origin,
    path: props.secret.pathPrefix,
    header: props.secret.headers.join(", "),
  });
  const [value, setValue] = createSignal("");
  const [errors, setErrors] = createSignal<BindingErrors & { value?: string }>({});
  const [refused, setRefused] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const parsed = createMemo(() => parseBinding(draft()));
  const old = () => bindingLine(props.secret);
  const changed = () => {
    const binding = parsed();
    return binding.success ? bindingLine(binding.data) : null;
  };
  const next = () => (props.state.secrets?.latest ? props.state.secrets.latest.number + 1 : null);
  // Cancelling during the address check stops the write.
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  // the value goes to the running call only, never as a mutation argument (see secretValueSlot)
  const slot = secretValueSlot();
  onCleanup(slot.clear);
  const change = mutation.create({
    mutation: async (input: { origin: string; binding: Binding }) => {
      const sent = slot.take();
      if (sent === null) return;
      const allowed = await checkDestination(props.state.code.id, input.binding);
      if (allowed === null) {
        setFailure(t.secretCheckFailed);
        return;
      }
      if (!allowed) {
        setRefused(input.origin);
        return;
      }
      if (closed) return;
      setValue("");
      const written = await writeSecret(props.state.code.id, {
        name: props.secret.name,
        value: sent,
        binding_revision: props.secret.binding_revision,
        binding: input.binding,
      });
      if (!written.ok) {
        setFailure(writeFailure(written.error.status, t));
        return;
      }
      await submitAndShow(props.data, props.state, props.secret.name);
    },
  });
  const submit = () => {
    if (change.loading()) return;
    setFailure(null);
    const nextErrors = { ...bindingErrors(draft(), t), value: valueAllowed(value()) ? undefined : t.secretValueInvalid };
    setErrors(nextErrors);
    const binding = parsed();
    if (Object.values(nextErrors).some(Boolean) || !binding.success) return;
    // Everything sent is taken now, together: typing during the check cannot pair a new value with an old address.
    slot.put(value());
    void change.mutate({ origin: draft().origin, binding: binding.data });
  };
  return (
    <form
      class="cloud-code__secret-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <BindingFields
        t={t}
        draft={draft()}
        onInput={(field, text) => setDraft({ ...draft(), [field]: text })}
        errors={{ ...errors(), origin: refused() === draft().origin ? t.secretOriginInvalid : errors().origin }}
      />
      <ValueField t={t} value={value()} onInput={setValue} error={errors().value} hint={t.secretValueAgain} />
      <Show when={changed() && changed() !== old()}>
        <ul class="cloud-code__binding-change cloud-code__secret-name">
          <li class="cloud-code__bad">
            <i class="ti ti-minus" aria-hidden="true" /> {old()}
          </li>
          <li class="cloud-code__ok">
            <i class="ti ti-plus" aria-hidden="true" /> {changed()}
          </li>
        </ul>
      </Show>
      <NewBindingNote t={t} state={props.state} />
      <Show when={failure()}>{(text) => <NoticeCard tone="danger" icon="ti ti-alert-triangle" title={text()} role="alert" />}</Show>
      <div class="cloud-code__secret-actions">
        <span class="cloud-code__secret-actions-gap" />
        <Button type="button" variant="secondary" onClick={() => props.close()}>
          {t.cancel}
        </Button>
        <Button type="submit" variant="primary" loading={change.loading()} disabled={refused() === draft().origin}>
          {next() === null ? t.secretSave : t.secretSubmitVersion({ version: next()! })}
        </Button>
      </div>
    </form>
  );
}

/** One secret: where its value may go, whether one is stored, and what the person can do with it. */
type SecretRowProps = {
  data: CodePageData;
  state: CodePageReady;
  secret: CodePageSecret;
  t: CodePageMessages;
  date: (iso: string) => string;
};

/** What a secret's row offers: its address in words, enter or replace its value, change its URL, delete it. */
function secretActions(props: SecretRowProps) {
  const t = () => props.t;
  const address = () => secretAddress(props.secret);
  const askValue = () =>
    void prompts.dialog<void>(
      (close) => <ValueDialog data={props.data} state={props.state} secret={props.secret} t={t()} close={() => close()} />,
      {
        title: props.secret.configured
          ? t().secretReplaceTitle({ name: props.secret.name })
          : t().secretSetTitle({ name: props.secret.name }),
        icon: "ti ti-key",
      },
    );
  const changeAddress = () =>
    void prompts.dialog<void>(
      (close) => <BindingEditor data={props.data} state={props.state} secret={props.secret} t={t()} close={() => close()} />,
      { title: t().secretChangeBinding, icon: "ti ti-world", size: "large" },
    );
  const removal = mutation.create({
    mutation: async () => {
      if (!(await deleteSecret(props.state, props.secret))) {
        toast.error(t().secretDeleteFailed, { title: t().secretDeleteFailedTitle });
        return;
      }
      toast.success(t().secretDeleted);
      refreshCurrentPath();
    },
  });
  const remove = async () => {
    const confirmed = await prompts.confirm(t().secretDeleteBody, {
      title: t().secretDeleteTitle({ name: props.secret.name }),
      confirmText: t().secretDeleteConfirm,
      variant: "danger",
    });
    if (confirmed) await removal.mutate(undefined);
  };
  return { address, askValue, changeAddress, remove, deleting: removal.loading };
}

function SecretRow(props: SecretRowProps) {
  const t = () => props.t;
  const { address, askValue, changeAddress, remove, deleting } = secretActions(props);
  return (
    <Row
      icon="ti ti-key"
      tile="key"
      title={props.secret.name}
      sub={t().secretOnlyTo({ address: address() })}
      extra={
        <span class="cloud-code__row-actions">
          <Show
            when={props.secret.configured}
            fallback={
              <Button type="button" size="sm" variant="secondary" onClick={askValue}>
                <i class="ti ti-pencil" aria-hidden="true" />
                {t().secretEnterValue}
              </Button>
            }
          >
            <Button type="button" size="sm" variant="secondary" onClick={askValue}>
              {t().secretReplaceValue}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              class="cloud-code__secret-delete"
              loading={deleting()}
              onClick={() => void remove()}
            >
              {t().secretRemove}
            </Button>
          </Show>
          <Button type="button" size="sm" variant="ghost" onClick={changeAddress}>
            {t().secretChangeAddress}
          </Button>
        </span>
      }
      trail={
        <Show
          when={props.secret.configured}
          fallback={
            <>
              <Status tone="warn" icon="ti ti-alert-triangle" label={t().secretNoValue} />
              <span class="cloud-code__meta">{t().secretMissingEffect}</span>
            </>
          }
        >
          <Status tone="ok" icon="ti ti-circle-check" label={t().secretStored} />
          <Show when={props.secret.valueSetAt}>
            {(at) => (
              <span class="cloud-code__meta">
                {t().secretChangedBy({ date: props.date(at()), name: props.secret.valueSetBy?.name ?? null })}
              </span>
            )}
          </Show>
        </Show>
      }
    />
  );
}

/** What just happened to a secret, from the URL, so a reload keeps it; "unclear" offers only "Check state". */
function SecretNotice(props: { data: CodePageData; state: CodePageReady; t: CodePageMessages; secret: CodePageSecret | null }) {
  const t = () => props.t;
  const notice = () => props.state.secrets?.notice ?? null;
  const resubmit = mutation.create({
    mutation: async () => {
      if (!props.state.secrets?.latest || !props.secret) return;
      const failure = await resubmitLatest(props.state);
      if (failure) {
        toast.error(failure === "conflict" ? t().secretSubmitConflict : t().secretSubmitFailed, { title: t().secretSubmitFailedTitle });
        return;
      }
      void swapPage(pageUrl(props.data, { secret: props.secret.name, notice: "submitted" }));
    },
  });
  const askAgain = () => {
    const secret = props.secret;
    if (!secret) return;
    void prompts.dialog<void>(
      (close) => <ValueDialog data={props.data} state={props.state} secret={secret} t={t()} close={() => close()} />,
      {
        title: t().secretReplaceTitle({ name: secret.name }),
        icon: "ti ti-key",
      },
    );
  };
  return (
    <>
      <Show when={notice() === "replaced"}>
        <NoticeCard tone="success" icon="ti ti-circle-check" title={t().secretReplacedTitle} detail={t().secretReplacedDetail} />
      </Show>
      <Show when={notice() === "saved"}>
        <NoticeCard tone="success" icon="ti ti-circle-check" title={t().secretSavedTitle} detail={t().secretSavedDetail} />
      </Show>
      <Show when={notice() === "submitted" && props.state.waiting}>
        {(waiting) => (
          <NoticeCard
            tone="success"
            icon="ti ti-circle-check"
            title={t().secretSubmittedTitle({ version: waiting().number })}
            detail={
              waiting().status === "pending"
                ? t().secretSubmittedWaiting({ running: props.state.active?.number ?? null })
                : t().secretSubmittedReady
            }
          />
        )}
      </Show>
      <Show when={notice() === "submit-failed"}>
        <NoticeCard tone="danger" icon="ti ti-alert-triangle" title={t().secretSubmitFailed} role="alert" />
      </Show>
      <Show when={notice() === "refused" && props.secret}>
        {(secret) => (
          <NoticeCard
            tone="danger"
            icon="ti ti-alert-circle"
            layout="card"
            role="alert"
            title={t().secretRefused({ name: secret().name })}
            actions={
              <Button type="button" size="sm" variant="secondary" onClick={askAgain}>
                {t().secretEnterAgain}
              </Button>
            }
          />
        )}
      </Show>
      <Show when={notice() === "unknown"}>
        <NoticeCard
          tone="warning"
          icon="ti ti-alert-triangle"
          layout="card"
          role="alert"
          title={t().secretUnknown}
          detail={t().secretUnknownNext}
          actions={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void swapPage(pageUrl(props.data, props.secret ? { secret: props.secret.name } : {}))}
            >
              {t().checkStatus}
            </Button>
          }
        />
      </Show>
      <Show when={notice() === null && props.state.secrets?.items.find((item) => item.unsubmitted)}>
        {(secret) => (
          <NoticeCard
            tone="warning"
            icon="ti ti-user-shield"
            layout="card"
            title={t().secretUnsubmittedTitle}
            detail={`${secret().name}: ${t().secretUnsubmittedDetail}`}
            actions={
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={resubmit.loading()}
                onClick={() => void resubmit.mutate(undefined)}
              >
                {t().secretSubmitVersion({ version: (props.state.secrets?.latest?.number ?? 0) + 1 })}
              </Button>
            }
          />
        )}
      </Show>
    </>
  );
}

/** The secrets of one Code, for its editors (Bild 26): names and destinations from Core's list, values only ever written. */
export function CodeSecretsTab(props: { data: CodePageData; state: CodePageReady }): JSX.Element {
  const locale = useLocale();
  const t = createMemo(() => codePageMessages.resolve([locale()]).t);
  /** "30.10.": the day a value was set, short, in the page's time zone. */
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.data.dates.timeZone, day: "2-digit", month: "2-digit" }).format(new Date(iso));
  const [all, setAll] = createSignal(false);
  const create = () =>
    void prompts.dialog<void>((close) => <CreateDialog data={props.data} state={props.state} t={t()} close={() => close()} />, {
      title: t().secretNew,
      icon: "ti ti-key",
      size: "large",
    });
  const secrets = () => props.state.secrets;
  const selected = () => secrets()?.items.find((item) => item.name === secrets()?.selected) ?? null;
  const createButton = () => (
    <Button type="button" size="sm" variant="secondary" onClick={create}>
      <i class="ti ti-plus" aria-hidden="true" />
      {t().secretNew}
    </Button>
  );
  return (
    <div class="cloud-code__body cloud-code__secrets">
      <p class="cloud-code__lede">{t().secretIntro}</p>
      <Show when={secrets()} fallback={<Failed title={t().secretLoadFailedTitle} detail={t().loadKeeps} />}>
        {(list) => (
          <>
            <SecretNotice data={props.data} state={props.state} t={t()} secret={selected()} />
            <Show
              when={list().items.length > 0}
              fallback={
                <Placeholder
                  variant="panel"
                  title={t().secretNone}
                  description={t().secretNoneNext}
                  illustration={<Illustration name="lock" />}
                  inlineAction={{ label: t().secretNew, onClick: create }}
                />
              }
            >
              <Island title={t().secretsTitle} meta={String(list().items.length)} actions={createButton()}>
                <ul class="cloud-code__rows">
                  <For each={all() ? list().items : list().items.slice(0, SECRET_ROWS)}>
                    {(secret) => <SecretRow data={props.data} state={props.state} secret={secret} t={t()} date={date} />}
                  </For>
                </ul>
                <Show when={!all() && list().items.length > SECRET_ROWS}>
                  <button type="button" class="cloud-code__more" onClick={() => setAll(true)}>
                    <i class="ti ti-chevron-down" aria-hidden="true" />
                    {t().showMore({ count: list().items.length - SECRET_ROWS })}
                  </button>
                </Show>
              </Island>
              <Show when={list().more}>
                <Quiet icon="ti ti-terminal-2">{t().secretMore}</Quiet>
              </Show>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
