import { apiClient as coreClient } from "@k2b/cloud/clients/core";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { mutation } from "@k2b/stdlib/solid";
import {
  Button,
  Canvas,
  confirm,
  Dialog,
  Field,
  Input,
  Nav,
  type NavGroup,
  Notice,
  Pane,
  Text,
  useLocale,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { Address, OwnAccount, SshKey } from "../../backend/me";
import { AccountDrawing, AccountMessage, type ContactField, dateOf, daysUntil, EXPIRY_WARNING_DAYS, ExtendNote } from "./account.port";
import { type AccountMessages, accountMessages } from "./messages";

/** Why there is no account to show. */
export type AccountProblem = "not_freeipa" | "not_owner" | "unavailable";

export type AccountScreenProps = {
  /** The account as the server read it, or why there is none. */
  initial: { account: OwnAccount } | { problem: AccountProblem };
  /** Today as the server read it (YYYY-MM-DD, UTC), so the days left read the same on the server and in the browser. */
  today: string;
  /** Until when extending makes the account valid; null when the person cannot extend it further now. */
  extendTo: string | null;
};

/** The page's own address; the sections are places on it. */
export const ACCOUNT_PATH = "/app/freeipa/me";
const REQUEST_PATH = "/share/freeipa/request";

/** Opens the add dialog again after the sign-in it asked for, with the key the person had pasted. */
const RETURN = { key: "add-key", value: "1" } as const;
const DRAFT = "k2b:freeipa:add-key";

const SECTIONS = [
  { id: "konto", icon: "id", label: "account" },
  { id: "kontakt", icon: "address-book", label: "contact" },
  { id: "ssh", icon: "key", label: "sshKeys" },
  { id: "passwort", icon: "lock", label: "password" },
  { id: "linux", icon: "terminal-2", label: "linux" },
] as const satisfies readonly { id: string; icon: string; label: keyof AccountMessages }[];

/** The server's code of an answer that is not ok. */
const codeOf = async (response: { json(): Promise<unknown> }) => {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === "object" && body !== null && "code" in body && typeof body.code === "string" ? body.code : "unavailable";
};

/** A code in the person's words; one without words of its own is the generic one. */
const textOf = (t: AccountMessages, code: string) => {
  const known = t[code as keyof AccountMessages];
  return typeof known === "string" ? known : t.unavailable;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * An answer that holds the whole account, as the API answers every change with the account as FreeIPA holds it then;
 * anything else is not taken, so the page never draws half an account.
 */
const isText = (value: unknown) => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";
const isDateOrNull = (value: unknown) => value === null || (typeof value === "string" && !Number.isNaN(Date.parse(value)));
const isNumberOrNull = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
const EXTEND: readonly unknown[] = ["allowed", "never_expires", "off"] satisfies OwnAccount["extend"][];
const isAccount = (body: unknown): body is OwnAccount => {
  if (!isRecord(body) || !isRecord(body.address) || !isRecord(body.linux) || !Array.isArray(body.sshKeys)) return false;
  const { address, linux, sshKeys } = body;
  return (
    ["handle", "displayName", "phone", "mobile", "employeeType"].every((name) => isText(body[name])) &&
    isTextOrNull(body.email) &&
    isDateOrNull(body.expiresAt) &&
    isDateOrNull(body.passwordExpiresAt) &&
    EXTEND.includes(body.extend) &&
    ["street", "postalCode", "city", "state"].every((name) => isText(address[name])) &&
    isNumberOrNull(linux.uidNumber) &&
    isNumberOrNull(linux.gidNumber) &&
    isTextOrNull(linux.home) &&
    isTextOrNull(linux.shell) &&
    sshKeys.every((key) => isRecord(key) && isText(key.key) && isTextOrNull(key.fingerprint))
  );
};

/** The account an ok answer holds. */
const accountIn = async (t: AccountMessages, response: { json(): Promise<unknown> }) => {
  const body = await response.json().catch(() => null);
  if (!isAccount(body)) throw new Refused("unavailable", t.unavailable);
  return body;
};

class Refused extends Error {
  constructor(
    readonly code: string,
    text: string,
  ) {
    super(text);
  }
}

const refused = async (t: AccountMessages, response: { json(): Promise<unknown> }) => {
  const code = await codeOf(response);
  return new Refused(code, textOf(t, code));
};

/** The sign-in that confirms it is the person, back to this page; `back` opens what the person started there again. */
const signInAgain = (back?: { key: string; value: string }) => {
  const target = new URL(window.location.href);
  if (back) target.searchParams.set(back.key, back.value);
  target.searchParams.set("reauthenticate", "1");
  window.location.assign(`/auth/login?${new URLSearchParams({ redirectTo: target.pathname + target.search })}`);
};

const contactOf = (account: OwnAccount) => ({ phone: account.phone, ...account.address });
type ContactDraft = ReturnType<typeof contactOf>;

const LIMITS: Record<ContactField, number> = { phone: 50, street: 200, postalCode: 20, city: 100, state: 100 };
const FIELDS = Object.keys(LIMITS) as ContactField[];
/** The values as typed stand for these, as FreeIPA keeps them (without the spaces at their ends). */
const sameContact = (typed: ContactDraft, kept: ContactDraft) => FIELDS.every((name) => typed[name].trim() === kept[name]);

/** After a password change, the other sign-ins still to end: kept in the address, so a reload or a sign-in keeps it. */
const SIGN_OUT_RETRY = { key: "signOutOthers", value: "retry" } as const;
const withRetry = (on: boolean) => {
  const url = new URL(window.location.href);
  if (on) url.searchParams.set(SIGN_OUT_RETRY.key, SIGN_OUT_RETRY.value);
  else url.searchParams.delete(SIGN_OUT_RETRY.key);
  return url.pathname + url.search + url.hash;
};

/** Adding a key: the pasted key, then a fresh sign-in when the server asks for one. */
function AddKeyDialog(props: { t: AccountMessages; draft: string; close: (account: OwnAccount | null) => void }) {
  const [key, setKey] = createSignal(props.draft);
  const [missing, setMissing] = createSignal(false);
  const [refusal, setRefusal] = createSignal<Refused | null>(null);
  const reauth = () => refusal()?.code === "reauthenticate";
  const adding = mutation.create({
    mutation: async (value: string, { abortSignal }) => {
      const response = await apiClient.me["ssh-keys"].$post({ json: { key: value } }, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        throw new Refused("unavailable", props.t.unavailable);
      });
      if (response.ok) return accountIn(props.t, response);
      throw await refused(props.t, response);
    },
  });
  onCleanup(adding.abort);
  const fieldError = () => {
    if (missing()) return props.t.required;
    const code = refusal()?.code;
    return code === "key_invalid" || code === "key_exists" || code === "too_many_keys" ? refusal()?.message : undefined;
  };
  const other = () => {
    const error = refusal();
    if (!error || reauth() || fieldError()) return null;
    return error.code === "browser_required" ? props.t.browserOnly : error.message;
  };
  const add = async () => {
    const value = key().trim();
    if (!value) return setMissing(true);
    setRefusal(null);
    if ((await adding.mutate(value)) === "success") return props.close(adding.data() ?? null);
    const error = adding.error();
    if (error) setRefusal(error instanceof Refused ? error : new Refused("unavailable", props.t.unavailable));
  };
  const again = () => {
    try {
      window.sessionStorage.setItem(DRAFT, key());
    } catch {}
    signInAgain(RETURN);
  };
  return (
    <Dialog
      title={props.t.addTitle}
      open
      busy={adding.loading()}
      onOpenChange={(open) => {
        if (!open) props.close(null);
      }}
      foot={
        <>
          <Button disabled={adding.loading()} onClick={() => props.close(null)}>
            {props.t.cancel}
          </Button>
          <Show
            when={reauth()}
            fallback={
              <Button variant="primary" mutation={adding} failed={false} action={() => void add()}>
                {props.t.add}
              </Button>
            }
          >
            <Button variant="primary" onClick={again}>
              {props.t.signInAgain}
            </Button>
          </Show>
        </>
      }
    >
      <Show when={other()}>
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
      <Field name="key" label={props.t.publicKey} hint={reauth() ? undefined : props.t.publicKeyHint} error={fieldError()}>
        <Input
          multiline
          rows={4}
          value={key()}
          disabled={adding.loading()}
          placeholder="ssh-ed25519 AAAA… name@host"
          maxLength={8192}
          spellcheck={false}
          autocapitalize="off"
          autocomplete="off"
          onInput={(value) => {
            setKey(value);
            setMissing(false);
            setRefusal(null);
          }}
        />
      </Field>
      <Show when={reauth()}>
        <Text icon="shield-lock">
          <Text weight="strong">{props.t.confirmTitle}.</Text> {props.t.confirmText}
        </Text>
      </Show>
    </Dialog>
  );
}

/** Changing the FreeIPA password: the current one, the new one twice; a refusal stands at its field. */
function PasswordDialog(props: { t: AccountMessages; close: (result: { signInAgain: boolean; othersKept: boolean } | null) => void }) {
  const [current, setCurrent] = createSignal("");
  const [next, setNext] = createSignal("");
  const [repeat, setRepeat] = createSignal("");
  const [checked, setChecked] = createSignal(false);
  const [refusal, setRefusal] = createSignal<Refused | null>(null);
  const changing = mutation.create({
    mutation: async (json: { currentPassword: string; newPassword: string }, { abortSignal }) => {
      const response = await apiClient.me.password.$post({ json }, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        throw new Refused("unavailable", props.t.unavailable);
      });
      if (response.ok) {
        const body: unknown = await response.json();
        const signInAgain = typeof body === "object" && body !== null && "signInAgain" in body && body.signInAgain === true;
        return { signInAgain, othersKept: false };
      }
      const error = await refused(props.t, response);
      // the password changed; only ending the other sign-ins failed
      if (error.code === "sign_out_others_failed") return { signInAgain: false, othersKept: true };
      throw error;
    },
  });
  onCleanup(changing.abort);
  const currentError = () => {
    if (checked() && !current()) return props.t.required;
    const code = refusal()?.code;
    return code === "wrong_password" || code === "password_expired" ? refusal()?.message : undefined;
  };
  const nextError = () => {
    if (checked() && next().length < 8) return props.t.passwordTooShort;
    return refusal()?.code === "password_rejected" ? refusal()?.message : undefined;
  };
  const repeatError = () => (checked() && repeat() !== next() ? props.t.passwordsDiffer : undefined);
  const other = () => {
    const error = refusal();
    if (!error || currentError() || nextError()) return null;
    return error.code === "FORBIDDEN" ? props.t.passwordWebOnly : error.message;
  };
  const change = async () => {
    setRefusal(null);
    setChecked(true);
    if (currentError() || nextError() || repeatError()) return;
    if ((await changing.mutate({ currentPassword: current(), newPassword: next() })) === "success")
      return props.close(changing.data() ?? null);
    const error = changing.error();
    if (error) setRefusal(error instanceof Refused ? error : new Refused("unavailable", props.t.unavailable));
  };
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setChecked(false);
    setRefusal(null);
  };
  return (
    <Dialog
      title={props.t.changePassword}
      open
      busy={changing.loading()}
      onOpenChange={(open) => {
        if (!open) props.close(null);
      }}
      foot={
        <>
          <Button disabled={changing.loading()} onClick={() => props.close(null)}>
            {props.t.cancel}
          </Button>
          <Button variant="primary" mutation={changing} failed={false} action={() => void change()}>
            {props.t.changePassword}
          </Button>
        </>
      }
    >
      <Show when={other()}>
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
      <Field name="current-password" label={props.t.currentPassword} error={currentError()}>
        <Input
          type="password"
          reveal
          autocomplete="current-password"
          value={current()}
          disabled={changing.loading()}
          onInput={edit(setCurrent)}
        />
      </Field>
      <Field name="new-password" label={props.t.newPassword} error={nextError()}>
        <Input type="password" reveal autocomplete="new-password" value={next()} disabled={changing.loading()} onInput={edit(setNext)} />
      </Field>
      <Field name="repeat-password" label={props.t.repeatPassword} hint={props.t.keepsThisBrowser} error={repeatError()}>
        <Input
          type="password"
          reveal
          autocomplete="new-password"
          value={repeat()}
          disabled={changing.loading()}
          onInput={edit(setRepeat)}
        />
      </Field>
    </Dialog>
  );
}

/**
 * The person's own FreeIPA account on one page. Contact fields save when the person leaves them; SSH keys and the
 * password change in dialogs; the sidebar's entries under "My account" jump to the page's sections.
 */
export default function AccountScreen(props: AccountScreenProps) {
  const locale = useLocale();
  const t = createMemo(() => accountMessages.resolve([locale()]).t);
  const toast = useToast();
  const [account, setAccount] = createSignal<OwnAccount | null>("account" in props.initial ? props.initial.account : null);
  const problem = () => ("problem" in props.initial ? props.initial.problem : null);

  const groups = (): NavGroup[] => [
    {
      items: [
        { label: t().myAccount, icon: "user-circle", href: ACCOUNT_PATH, current: true },
        ...(account()
          ? SECTIONS.map((section) => ({ label: t()[section.label], icon: section.icon, href: `#${section.id}`, nested: true }))
          : []),
      ],
    },
  ];

  // ── contact: every field saves when the person leaves it; one save at a time, the last values win
  const [draft, setDraft] = createSignal<ContactDraft | null>(account() && contactOf(account()!));
  const [confirmed, setConfirmed] = createSignal<ContactDraft | null>(null);
  const saved = () => {
    const kept = confirmed();
    const typed = draft();
    return kept !== null && typed !== null && sameContact(typed, kept);
  };
  let saving: Promise<void> = Promise.resolve();
  const save = () => {
    saving = saving.then(async () => {
      const now = account();
      const values = draft();
      if (!now || !values) return;
      if (sameContact(values, contactOf(now))) return;
      const { phone, ...address } = values;
      const response = await apiClient.me.contact.$patch({ json: { phone, address: address satisfies Address } }).catch(() => null);
      if (response?.ok) {
        const changed = await accountIn(t(), response).catch(() => null);
        if (!changed) return void toast(t().notSaved, { status: "bad", retry: save });
        setAccount(changed);
        // what the person typed since stays; what was sent takes FreeIPA's form
        const after = draft();
        if (after && FIELDS.every((name) => after[name] === values[name])) setDraft(contactOf(changed));
        setConfirmed(contactOf(changed));
        return;
      }
      toast(t().notSaved, { status: "bad", retry: save });
    });
  };
  const field = (name: ContactField) => (
    <Input
      label={name === "postalCode" ? t().postalCode : name === "city" ? t().city : t()[name]}
      value={draft()?.[name] ?? ""}
      maxLength={LIMITS[name]}
      autocomplete={
        { phone: "tel", street: "street-address", postalCode: "postal-code", city: "address-level2", state: "address-level1" }[name]
      }
      onInput={(value) => {
        setDraft((now) => now && { ...now, [name]: value });
      }}
      ref={(element) => element.addEventListener("change", save)}
    />
  );

  // ── extending
  const [extended, setExtended] = createSignal(false);
  const extending = mutation.create({
    mutation: async (_: undefined, { abortSignal }) => {
      const response = await apiClient.me.extend.$post({}, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        throw new Refused("unavailable", t().unavailable);
      });
      if (!response.ok) throw await refused(t(), response);
      return accountIn(t(), response);
    },
    onSuccess: (changed) => {
      setAccount(changed);
      setExtended(true);
      if (changed.expiresAt) toast(t().extendedUntil({ date: dateOf(changed.expiresAt, locale()) }), { status: "ok" });
    },
  });
  const extendSlot = () => {
    const now = account();
    if (!now) return null;
    if (extended()) return <ExtendNote text={t().extended} done />;
    if (now.extend === "off" && now.expiresAt) return <ExtendNote text={t().extendOff} />;
    if (now.extend !== "allowed" || !props.extendTo) return null;
    const soon = now.expiresAt !== null && daysUntil(now.expiresAt, props.today) <= EXPIRY_WARNING_DAYS;
    const label = t().extendUntil({ date: dateOf(props.extendTo, locale()) });
    // the page's one filled action while the account ends soon
    return soon ? (
      <Button variant="primary" mutation={extending} failed={t().notExtended} action={() => void extending.mutate(undefined)}>
        {label}
      </Button>
    ) : (
      <Button mutation={extending} failed={t().notExtended} action={() => void extending.mutate(undefined)}>
        {label}
      </Button>
    );
  };

  // ── SSH keys
  const [adding, setAdding] = createSignal<string | null>(null);
  onMount(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(RETURN.key) !== RETURN.value) return;
    url.searchParams.delete(RETURN.key);
    url.searchParams.delete("reauthenticate");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    let stored = "";
    try {
      stored = window.sessionStorage.getItem(DRAFT) ?? "";
      window.sessionStorage.removeItem(DRAFT);
    } catch {}
    if (account()) setAdding(stored);
  });
  const removing = mutation.create({
    mutation: async (key: SshKey, { abortSignal }) => {
      const response = await apiClient.me["ssh-keys"].remove
        .$post({ json: { key: key.key } }, { init: { signal: abortSignal } })
        .catch(() => {
          abortSignal.throwIfAborted();
          throw new Refused("unavailable", t().unavailable);
        });
      if (!response.ok) throw await refused(t(), response);
      return accountIn(t(), response);
    },
  });
  onCleanup(() => {
    extending.abort();
    removing.abort();
  });
  const remove = async (key: SshKey, name: string) => {
    const agreed = await confirm({
      title: t().removeTitle,
      description: t().removeText({ name }),
      confirm: t().remove,
      cancel: t().cancel,
      danger: true,
    });
    if (!agreed) return;
    if ((await removing.mutate(key)) === "success") {
      const changed = removing.data();
      if (changed) setAccount(changed);
      toast(t().removed({ name }), { status: "ok" });
      return;
    }
    const error = removing.error();
    if (error instanceof Refused && error.code === "reauthenticate") {
      if (await confirm({ title: t().confirmTitle, description: t().confirmText, confirm: t().signInAgain, cancel: t().cancel }))
        signInAgain();
      return;
    }
    if (error instanceof Refused && error.code === "browser_required") return void toast(t().browserOnly, { status: "bad" });
    toast(t().notRemoved, { status: "bad", retry: () => void remove(key, name) });
  };

  // ── password, and the other sign-ins it could not end: a notice that stays until they end, also after a reload
  const [changingPassword, setChangingPassword] = createSignal(false);
  const [othersLeft, setOthersLeft] = createSignal(false);
  onMount(() => {
    if (new URL(window.location.href).searchParams.get(SIGN_OUT_RETRY.key) === SIGN_OUT_RETRY.value) setOthersLeft(true);
  });
  const endingOthers = mutation.create({
    mutation: async (_: undefined, { abortSignal }) => {
      const response = await coreClient.me["sign-ins"]["sign-out-others"].$post({}, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        return null;
      });
      // this browser's own sign-in ended or is no browser sign-in: only signing in again helps, then back to here
      const status: number | undefined = response?.status;
      if (status === 401 || status === 403) return "sign-in-again" as const;
      const body: unknown = response?.ok ? await response.json().catch(() => null) : null;
      if (!isRecord(body)) throw new Error(t().notEnded);
      return body.signInAgain === true ? ("sign-in-again" as const) : ("signed-out" as const);
    },
  });
  onCleanup(endingOthers.abort);
  const endOthers = async () => {
    const outcome = await endingOthers.mutate(undefined);
    // a page left meanwhile has nothing to report
    if (outcome === "aborted") return;
    if (outcome !== "success") return void toast(t().notEnded, { status: "bad" });
    if (endingOthers.data() === "sign-in-again")
      return window.location.assign(`/auth/login?${new URLSearchParams({ redirectTo: withRetry(true) })}`);
    setOthersLeft(false);
    window.history.replaceState(window.history.state, "", withRetry(false));
    toast(t().othersEnded, { status: "ok" });
  };

  return (
    <>
      <V2WorkspaceNavigation label={t().title} groups={groups()} />
      <Workspace sidebar={<Nav title="FreeIPA" icon="server" groups={groups()} />} sidebarLabel={t().sections}>
        <Pane label={t().title} scrollKey="freeipa-me">
          <Show when={othersLeft()}>
            <Notice
              tone="bad"
              title={t().signOutOthersFailed}
              primary={{ label: t().endOtherSignIns, icon: "logout", busy: endingOthers.loading(), onClick: () => void endOthers() }}
            >
              {t().signOutOthersHint}
            </Notice>
          </Show>
          <Canvas label={t().title}>
            <Show
              when={account()}
              fallback={
                <Show
                  when={problem() === "not_freeipa"}
                  fallback={
                    <Show
                      when={problem() === "not_owner"}
                      fallback={
                        <AccountMessage icon="plug-connected-x" title={t().unavailableTitle} text={t().unavailableText}>
                          <Button icon="refresh" onClick={() => window.location.reload()}>
                            {t().reload}
                          </Button>
                        </AccountMessage>
                      }
                    >
                      <AccountMessage icon="server" title={t().notOwnedTitle} text={t().notOwnedText} />
                    </Show>
                  }
                >
                  <AccountMessage icon="server" title={t().notFreeIpaTitle} text={t().notFreeIpaText}>
                    <Button variant="primary" href={REQUEST_PATH}>
                      {t().requestAccount}
                    </Button>
                  </AccountMessage>
                </Show>
              }
            >
              {(now) => (
                <AccountDrawing
                  t={t()}
                  locale={locale()}
                  account={now()}
                  today={props.today}
                  extend={extendSlot()}
                  saved={saved()}
                  field={field}
                  addKey={
                    <Button variant="text" icon="plus" onClick={() => setAdding("")}>
                      {t().addKey}
                    </Button>
                  }
                  removeKey={(key, name) => (
                    <Button
                      variant="text"
                      label={t().removeNamed({ name })}
                      mutation={removing}
                      failed={false}
                      action={() => void remove(key, name)}
                    >
                      {t().remove}
                    </Button>
                  )}
                  changePassword={<Button onClick={() => setChangingPassword(true)}>{t().changePassword}</Button>}
                />
              )}
            </Show>
          </Canvas>
        </Pane>
      </Workspace>
      <Show when={adding() !== null}>
        <AddKeyDialog
          t={t()}
          draft={adding() ?? ""}
          close={(changed) => {
            setAdding(null);
            if (!changed) return;
            setAccount(changed);
            toast(t().added, { status: "ok" });
          }}
        />
      </Show>
      <Show when={changingPassword()}>
        <PasswordDialog
          t={t()}
          close={(result) => {
            setChangingPassword(false);
            if (!result) return;
            if (result.othersKept) {
              setOthersLeft(true);
              return window.history.replaceState(window.history.state, "", withRetry(true));
            }
            if (result.signInAgain) {
              toast(t().passwordChangedSignInAgain, { status: "ok" });
              return window.location.assign(`/auth/login?${new URLSearchParams({ redirectTo: ACCOUNT_PATH })}`);
            }
            toast(t().passwordChanged, { status: "ok" });
          }}
        />
      </Show>
    </>
  );
}
