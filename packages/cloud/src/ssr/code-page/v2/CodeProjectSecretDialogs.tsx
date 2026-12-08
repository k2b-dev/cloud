import { documentNavigate } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, type ButtonMutation, Dialog, Field, Input, Notice } from "@k2b/ui/v2";
import { createMemo, createSignal, createUniqueId, type JSX, onCleanup, Show } from "solid-js";
import { secretCheck as checkDestination, valueAllowed, writeSecret } from "../../../browser/code-secrets";
import { CodeSecretNameSchema } from "../../../contracts/code-secrets";
import type { CodePageData, CodePageReady, CodePageSecret } from "../data";
import type { CodePageMessages } from "../messages";
import {
  type Binding,
  type BindingDraft,
  type BindingErrors,
  bindingErrors,
  bindingLine,
  parseBinding,
  secretPageUrl,
  secretValueSlot,
  submitAndShow,
  writeFailure,
} from "../secret-writes";

/**
 * The secret dialogs of the v2 Rights tab: create, enter or replace a value, change the URL. They write as the v1
 * secrets tab does (`CodeSecrets`): a destination is checked before the value leaves the form, the value never stays in
 * client state after it was sent, and the outcome shows on the reloaded page so a reload keeps it.
 */

type DialogProps = { data: CodePageData; state: CodePageReady; t: CodePageMessages; close: () => void };

/** The version a changed destination would submit; `null` while the Code has none. */
const nextVersion = (state: CodePageReady) => (state.secrets?.latest ? state.secrets.latest.number + 1 : null);

function ValueField(props: { t: CodePageMessages; value: string; onInput: (value: string) => void; error?: string; hint?: string }) {
  return (
    <Field label={props.t.secretValue} hint={props.hint ?? props.t.secretValueHint} error={props.error} required>
      <Input type="password" reveal mono autocomplete="new-password" value={props.value} onInput={props.onInput} />
    </Field>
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
      {/* the URL takes the whole line, so a typical API address stays visible; path and header are short */}
      <Field label={props.t.secretOrigin} error={props.errors.origin} required>
        <Input
          type="url"
          mono
          autocomplete="off"
          placeholder="https://api.example.com"
          value={props.draft.origin}
          onInput={(value) => props.onInput("origin", value)}
        />
      </Field>
      <Field.Row>
        <Field label={props.t.secretPath} error={props.errors.path} required>
          <Input mono autocomplete="off" value={props.draft.path} onInput={(value) => props.onInput("path", value)} />
        </Field>
        <Field label={props.t.secretHeader} error={props.errors.header} required>
          <Input mono autocomplete="off" value={props.draft.header} onInput={(value) => props.onInput("header", value)} />
        </Field>
      </Field.Row>
    </>
  );
}

/**
 * What a new destination brings that the dialog does not show otherwise: the version may wait for an approval while
 * the running one goes on without it. Nothing while the Code has no version yet.
 */
function NewBindingNote(props: { t: CodePageMessages; state: CodePageReady }) {
  return (
    <Show when={nextVersion(props.state) !== null}>
      <Notice tone="warn" icon="user-shield">
        {props.t.secretNewBindingDetail({ running: props.state.active?.number ?? null })}
      </Notice>
    </Show>
  );
}

/** The two buttons of every secret dialog: Cancel, and the main one that sends the form and shows its mutation. */
function Foot(props: {
  t: CodePageMessages;
  form: string;
  close: () => void;
  run: ButtonMutation;
  disabled?: boolean;
  children: JSX.Element;
}) {
  return (
    <>
      <Button onClick={() => props.close()}>{props.t.cancel}</Button>
      <Button variant="primary" type="submit" form={props.form} mutation={props.run} failed={false} disabled={props.disabled}>
        {props.children}
      </Button>
    </>
  );
}

/** Closing the dialog (Cancel, Escape) while the destination is checked stops the write. */
const closedFlag = () => {
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  return () => closed;
};

export function CreateSecretDialog(props: DialogProps) {
  const t = props.t;
  const form = createUniqueId();
  const [name, setName] = createSignal("");
  const [draft, setDraft] = createSignal<BindingDraft>({ origin: "", path: "/", header: "Authorization" });
  const [value, setValue] = createSignal("");
  const [errors, setErrors] = createSignal<BindingErrors & { name?: string; value?: string }>({});
  const [refused, setRefused] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const closed = closedFlag();
  // the value goes to the running call only, never as a mutation argument (see secretValueSlot)
  const slot = secretValueSlot();
  onCleanup(slot.clear);
  const create = mutation.create({
    mutation: async (input: { origin: string; secretName: string; binding: Binding }) => {
      const sent = slot.take();
      if (sent === null) return;
      const allowed = await checkDestination(props.state.code.id, input.binding);
      if (allowed === null) return setFailure(t.secretCheckFailed);
      if (!allowed) return setRefused(input.origin);
      if (closed()) return;
      // From here the value has left the form: it does not stay in client state, whatever Core answers.
      setValue("");
      const written = await writeSecret(props.state.code.id, {
        name: input.secretName,
        value: sent,
        binding_revision: null,
        binding: input.binding,
      });
      if (!written.ok) return setFailure(writeFailure(written.error.status, t));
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
  return (
    <Dialog
      title={t.secretNew}
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <Foot t={t} form={form} close={props.close} run={create} disabled={refused() === draft().origin}>
          {props.state.secrets?.latest ? t.secretCreateAndSubmit : t.secretCreate}
        </Foot>
      }
    >
      <form
        id={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t.secretName} hint={t.secretNameHint} error={errors().name} required>
          <Input mono autocomplete="off" autofocus value={name()} onInput={setName} />
        </Field>
        <BindingFields
          t={t}
          draft={draft()}
          onInput={(field, text) => setDraft({ ...draft(), [field]: text })}
          errors={{ ...errors(), origin: refused() === draft().origin ? t.secretOriginInvalid : errors().origin }}
        />
        <ValueField t={t} value={value()} onInput={setValue} error={errors().value} />
      </form>
      <NewBindingNote t={t} state={props.state} />
      <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
    </Dialog>
  );
}

/** Entering or replacing a value keeps the destination, so the next run uses it at once: no version, no approval. */
export function SecretValueDialog(props: DialogProps & { secret: CodePageSecret }) {
  const t = props.t;
  const form = createUniqueId();
  const [value, setValue] = createSignal("");
  const [error, setError] = createSignal<string | undefined>();
  const [failure, setFailure] = createSignal<string | null>(null);
  const show = (notice: string) => {
    documentNavigate(secretPageUrl(props.data, { secret: props.secret.name, notice }));
    props.close();
  };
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
      if (written.ok) return show("replaced");
      const status = written.error.status;
      // A conflict stays here; a refusal or a lost answer is the page's state, so a reload keeps it.
      if (status === 409) return setFailure(writeFailure(status, t));
      show(status >= 400 && status < 500 ? "refused" : "unknown");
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
    <Dialog
      title={props.secret.configured ? t.secretReplaceTitle({ name: props.secret.name }) : t.secretSetTitle({ name: props.secret.name })}
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <Foot t={t} form={form} close={props.close} run={replace}>
          {t.secretSave}
        </Foot>
      }
    >
      <form
        id={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ValueField t={t} value={value()} onInput={setValue} error={error()} />
      </form>
      <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
    </Dialog>
  );
}

/** A new destination: Core only accepts it together with a value it receives now, and it reaches a version. */
export function SecretBindingDialog(props: DialogProps & { secret: CodePageSecret }) {
  const t = props.t;
  const form = createUniqueId();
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
  const next = () => nextVersion(props.state);
  const closed = closedFlag();
  // the value goes to the running call only, never as a mutation argument (see secretValueSlot)
  const slot = secretValueSlot();
  onCleanup(slot.clear);
  const change = mutation.create({
    mutation: async (input: { origin: string; binding: Binding }) => {
      const sent = slot.take();
      if (sent === null) return;
      const allowed = await checkDestination(props.state.code.id, input.binding);
      if (allowed === null) return setFailure(t.secretCheckFailed);
      if (!allowed) return setRefused(input.origin);
      if (closed()) return;
      setValue("");
      const written = await writeSecret(props.state.code.id, {
        name: props.secret.name,
        value: sent,
        binding_revision: props.secret.binding_revision,
        binding: input.binding,
      });
      if (!written.ok) return setFailure(writeFailure(written.error.status, t));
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
    <Dialog
      title={t.secretChangeBinding}
      meta={props.secret.name}
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <Foot t={t} form={form} close={props.close} run={change} disabled={refused() === draft().origin}>
          {next() === null ? t.secretSave : t.secretSubmitVersion({ version: next() ?? 0 })}
        </Foot>
      }
    >
      <form
        id={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <BindingFields
          t={t}
          draft={draft()}
          onInput={(field, text) => setDraft({ ...draft(), [field]: text })}
          errors={{ ...errors(), origin: refused() === draft().origin ? t.secretOriginInvalid : errors().origin }}
        />
        <ValueField t={t} value={value()} onInput={setValue} error={errors().value} hint={t.secretValueAgain} />
      </form>
      <Show when={changed() !== null && changed() !== old()}>
        <ul class="cp-diff" aria-label={t.secretChangeBinding}>
          <li>
            <span class="cp-pm" data-kind="remove" aria-hidden="true">
              −
            </span>
            <span class="cp-sp">{old()}</span>
          </li>
          <li>
            <span class="cp-pm" data-kind="add" aria-hidden="true">
              +
            </span>
            <span class="cp-sp">{changed()}</span>
          </li>
        </ul>
      </Show>
      <NewBindingNote t={t} state={props.state} />
      <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
    </Dialog>
  );
}
