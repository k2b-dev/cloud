import { documentNavigate, refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, NoticeCard, Placeholder, prompts, TextInput, toast, useLocale } from "@k2b/ui";
import { Menu } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { z } from "zod";
import { secretCheck as checkDestination, valueAllowed, writeSecret } from "../../browser/code-secrets";
import { invokeCapabilityWithDataSchema } from "../../capabilities/client";
import { CodeSecretBindingSchema, CodeSecretNameSchema } from "../../contracts/code-secrets";
import { Failed } from "./CodeRuns";
import type { CodePageData, CodePageReady, CodePageSecret } from "./data";
import { type CodePageMessages, codePageMessages } from "./messages";
import { Island, Quiet, Row, Status } from "./page-kit";

/** The list shows this many secrets before "Show n more". */
const SECRET_ROWS = 6;

/** Same-origin Core routes the CLI uses too; a check against a Runner may outlast an ordinary capability call. */
const authoring = async <T extends z.ZodType>(
  command: "secretCheck" | "resubmit",
  body: unknown,
  schema: T,
): Promise<{ ok: true; data: z.output<T> } | { ok: false; status: number | null }> => {
  try {
    const response = await fetch(`/api/code/authoring/${command}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) return { ok: false, status: response.status };
    const parsed = schema.safeParse(await response.json());
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: null };
  } catch {
    return { ok: false, status: null };
  }
};
const SubmittedSchema = z.object({ submission: z.object({ version: z.object({ number: z.number() }) }) });
const DeletedSchema = z.object({ deleted: z.boolean() });

const pageUrl = (data: CodePageData, params: Record<string, string>) =>
  `${data.href}?${new URLSearchParams({ tab: "secrets", ...params }).toString()}`;

/** Accepts a trailing slash and upper case in a host, since the stored form is exact. */
const normalizedOrigin = (text: string) => {
  try {
    const url = new URL(text.trim());
    return url.pathname === "/" && !url.search && !url.hash ? url.origin : text.trim();
  } catch {
    return text.trim();
  }
};
type BindingDraft = { origin: string; path: string; header: string };
type Binding = z.output<typeof CodeSecretBindingSchema>;
type BindingErrors = Partial<Record<keyof BindingDraft, string>>;
const parseBinding = (draft: BindingDraft) =>
  CodeSecretBindingSchema.safeParse({
    origin: normalizedOrigin(draft.origin),
    pathPrefix: draft.path.trim(),
    headers: draft.header
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  });
const bindingErrors = (draft: BindingDraft, t: CodePageMessages): BindingErrors => {
  const parsed = parseBinding(draft);
  if (parsed.success) return {};
  const fields = new Set(parsed.error.issues.map((issue) => issue.path[0]));
  return {
    origin: fields.has("origin") ? t.secretOriginFormat : undefined,
    path: fields.has("pathPrefix") ? t.secretPathInvalid : undefined,
    header: fields.has("headers") ? t.secretHeaderInvalid : undefined,
  };
};

const writeFailure = (status: number, t: CodePageMessages) =>
  status === 409 ? t.secretNameTaken : status === 403 ? t.secretSetRefused : status >= 500 ? t.secretSetUnknown : t.secretSetFailed;

/** A changed destination reaches a version only by submitting one; the outcome shows on the reloaded page. */
const submitAndShow = async (data: CodePageData, state: CodePageReady, name: string) => {
  const latest = state.secrets?.latest;
  if (!latest) return documentNavigate(pageUrl(data, { secret: name, notice: "saved" }));
  const submitted = await authoring("resubmit", { codeId: state.code.id, baseVersionId: latest.id }, SubmittedSchema);
  documentNavigate(pageUrl(data, { secret: name, notice: submitted.ok ? "submitted" : "submit-failed" }));
};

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
  const create = mutation.create({
    mutation: async (input: { origin: string; sent: string; secretName: string; binding: Binding }) => {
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
        value: input.sent,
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
    void create.mutate({ origin: draft().origin, sent: value(), secretName: name().trim(), binding: binding.data });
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
  const replace = mutation.create({
    mutation: async (sent: string) => {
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
        documentNavigate(pageUrl(props.data, { secret: props.secret.name, notice: status >= 400 && status < 500 ? "refused" : "unknown" }));
        return;
      }
      props.close();
      documentNavigate(pageUrl(props.data, { secret: props.secret.name, notice: "replaced" }));
    },
  });
  const submit = () => {
    if (replace.loading()) return;
    setFailure(null);
    if (!valueAllowed(value())) return setError(t.secretValueInvalid);
    setError(undefined);
    const sent = value();
    setValue("");
    void replace.mutate(sent);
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
  const old = () => `${props.secret.origin}${props.secret.pathPrefix} · ${props.secret.headers.join(", ")}`;
  const changed = () => {
    const binding = parsed();
    return binding.success ? `${binding.data.origin}${binding.data.pathPrefix} · ${binding.data.headers.join(", ")}` : null;
  };
  const next = () => (props.state.secrets?.latest ? props.state.secrets.latest.number + 1 : null);
  // Cancelling during the address check stops the write.
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  const change = mutation.create({
    mutation: async (input: { origin: string; sent: string; binding: Binding }) => {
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
        value: input.sent,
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
    void change.mutate({ origin: draft().origin, sent: value(), binding: binding.data });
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
  const address = () => {
    try {
      const url = new URL(props.secret.origin);
      return `${url.host}${props.secret.pathPrefix === "/" ? "" : props.secret.pathPrefix}`;
    } catch {
      return `${props.secret.origin}${props.secret.pathPrefix}`;
    }
  };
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
      const result = await invokeCapabilityWithDataSchema(
        {
          appId: "core",
          capabilityId: "code.secret.delete",
          kind: "action",
          target: { type: "core.code", id: props.state.code.id },
          input: { name: props.secret.name, binding_revision: props.secret.binding_revision },
          idempotencyKey: crypto.randomUUID(),
        },
        DeletedSchema,
      );
      if (!result.ok) {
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
      const latest = props.state.secrets?.latest;
      if (!latest || !props.secret) return;
      const submitted = await authoring("resubmit", { codeId: props.state.code.id, baseVersionId: latest.id }, SubmittedSchema);
      if (!submitted.ok) {
        toast.error(submitted.status === 409 ? t().secretSubmitConflict : t().secretSubmitFailed, {
          title: t().secretSubmitFailedTitle,
        });
        return;
      }
      documentNavigate(pageUrl(props.data, { secret: props.secret.name, notice: "submitted" }));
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
              onClick={() => documentNavigate(pageUrl(props.data, props.secret ? { secret: props.secret.name } : {}))}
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
                  icon="ti ti-key-off"
                  title={t().secretNone}
                  description={t().secretNoneNext}
                  action={createButton()}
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

/**
 * The secrets as v2 Rights draws them (mockup cloud-dev/code-ueberall v4): one flat row per secret with its name, where
 * it goes and since when, and "Replace"; "None." without one; "Add secret" under the list. Replacing, the URL and
 * deleting keep the dialogs of the list above.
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
  const create = () =>
    void prompts.dialog<void>((close) => <CreateDialog data={props.data} state={props.state} t={t()} close={() => close()} />, {
      title: t().secretNew,
      icon: "ti ti-key",
      size: "large",
    });
  const secrets = () => props.state.secrets;
  const selected = () => secrets()?.items.find((item) => item.name === secrets()?.selected) ?? null;
  return (
    <Show when={secrets()} fallback={<p class="cp-muted">{t().secretLoadFailedTitle}</p>}>
      {(list) => (
        <>
          <SecretNotice data={props.data} state={props.state} t={t()} secret={selected()} />
          <Show when={list().items.length > 0} fallback={<p class="cp-muted">{props.words.none}</p>}>
            <ul class="cp-grants">
              <For each={all() ? list().items : list().items.slice(0, SECRET_ROWS)}>
                {(secret) => (
                  <FlatSecretRow data={props.data} state={props.state} secret={secret} t={t()} date={date} words={props.words} />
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
            <button type="button" class="cp-sbtn" onClick={create}>
              <i class="ti ti-plus" aria-hidden="true" />
              {props.words.add}
            </button>
          </p>
        </>
      )}
    </Show>
  );
}

function FlatSecretRow(props: SecretRowProps & { words: { replace: string; more: string } }) {
  const t = () => props.t;
  const { address, askValue, changeAddress, remove, deleting } = secretActions(props);
  const meta = () =>
    [
      t().secretOnlyTo({ address: address() }),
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
        <button type="button" class="cp-sbtn" onClick={askValue}>
          {props.secret.configured ? props.words.replace : t().secretEnterValue}
        </button>
        <Menu
          label={props.words.more}
          disabled={deleting()}
          items={[
            { label: t().secretChangeAddress, icon: "world", onClick: changeAddress },
            ...(props.secret.configured ? [{ label: t().secretRemove, icon: "trash", danger: true, onClick: () => void remove() }] : []),
          ]}
        />
      </span>
    </li>
  );
}
