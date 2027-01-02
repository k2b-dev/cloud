import type { AccountCategory, AccountCategoryPolicy } from "@k2b/cloud/contracts";
import { dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { segmentedGlide, useLocale } from "@k2b/ui";
import { Avatar, Bar, Button, Canvas, Check, Chip, Dialog, Facts, Input, Notice, Pane, Prose, Row, Section, Workspace } from "@k2b/ui/v2";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { type CreateUserResponse, CreateUserResponseSchema, ErrorResponseSchema } from "@/contracts";
import AccountsNav from "../../AccountsNav";
import { usePageSwap } from "../../lib/page-swap";
import { useAccountsMessages } from "../../messages";
import {
  type AccountRequestView,
  allowedCategories,
  type CreateUserForm,
  type CreateUserPayload,
  createUserPayload,
  emailOptional,
  missingFields,
  tooLong,
} from "./create-user";
import DenyRequestDialog from "./DenyRequestDialog";
import { useNewUserMessages } from "./messages";

export type NewUserScreenProps = {
  categoryPolicy: AccountCategoryPolicy;
  freeIpaEnabled: boolean;
  /** Mirrors `user.local_email_optional`; the server enforces it. */
  localEmailOptional: boolean;
  /** The open account request this account completes (`?request=`), or null. */
  request: AccountRequestView | null;
  pendingRequests: number;
};

const USERS_PATH = "/app/accounts/users";
const REQUESTS_PATH = "/app/accounts/requests";

/**
 * A new account on v2, a page of its own: the account type, the person's name and address, administration and the
 * welcome mail, and what creating does. From an open request (`?request=`) the request stands above the form, fills it
 * and can be denied, which leads to the requests list. After creating, the page shows the result with the way to the new account.
 */
export default function NewUserScreen(props: NewUserScreenProps) {
  const locale = useLocale();
  const t = useAccountsMessages();
  const words = useNewUserMessages();
  const { openPage } = usePageSwap();
  const request = props.request;
  const categories = allowedCategories(props.categoryPolicy, props.freeIpaEnabled, request !== null);
  const [form, setForm] = createSignal<CreateUserForm>({
    // with one type to choose (always so for a request) it is chosen
    category: categories.length === 1 ? categories[0] : undefined,
    givenname: request?.firstName ?? "",
    sn: request?.lastName ?? "",
    email: request?.email ?? "",
    displayName: request?.displayName ?? [request?.firstName, request?.lastName].filter(Boolean).join(" "),
    admin: false,
    welcome: true,
  });
  const [displayNameTouched, setDisplayNameTouched] = createSignal(Boolean(request?.displayName));
  const [dirty, setDirty] = createSignal(false);
  const [tried, setTried] = createSignal(false);

  const [created, setCreated] = createSignal<{ payload: CreateUserPayload; data: CreateUserResponse } | null>(null);
  const [denying, setDenying] = createSignal(false);
  const creation = mutation.create({
    mutation: async (payload: CreateUserPayload, { abortSignal }) => {
      const response = await apiClient.users.$post({ json: payload }, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        throw new Error(t().createAccountFailed);
      });
      if (!response.ok) {
        const refused = ErrorResponseSchema.safeParse(await response.json().catch(() => null));
        throw new Error(refused.success ? refused.data.message : t().createAccountFailed);
      }
      const created = CreateUserResponseSchema.safeParse(await response.json().catch(() => null));
      if (!created.success) throw new Error(t().createAccountFailed);
      return { payload, data: created.data };
    },
  });
  const busy = creation.loading;
  const error = () => creation.error()?.message;
  onCleanup(creation.abort);

  const optionalEmail = () => emailOptional(form(), props.localEmailOptional, request !== null);
  const withoutEmail = () => optionalEmail() && !form().email.trim();
  const missing = () => (tried() ? missingFields(form(), optionalEmail()) : null);
  // k2b-ui gap: Input has no maxLength; a name longer than the server takes is an error at its field.
  const long = () => tooLong(form());
  const lengthError = (field: "givenname" | "sn" | "displayName") => {
    const max = long()[field];
    return max ? words().tooLong({ max }) : undefined;
  };
  const update = (patch: Partial<CreateUserForm>) => {
    setDirty(true);
    setForm((before) => {
      const next = { ...before, ...patch };
      // the display name follows first and last name until someone writes it
      if (!displayNameTouched() && ("givenname" in patch || "sn" in patch))
        next.displayName = [next.givenname, next.sn].filter((part) => part.trim()).join(" ");
      // administration exists only for full Login accounts
      if (next.category !== "login") next.admin = false;
      return next;
    });
  };
  const categoryLabel = (category: AccountCategory) =>
    category === "freeipa" ? "FreeIPA" : category === "guest" ? t().guest : props.categoryPolicy.login.label;
  const categoryHint = (category: AccountCategory | undefined) =>
    category === "freeipa"
      ? t().freeIpaTypeDescription
      : category === "guest"
        ? t().guestTypeDescription
        : category === "login"
          ? t().loginTypeDescription
          : t().accountTypeHelp;

  const create = async () => {
    setTried(true);
    const current = form();
    const category = current.category;
    if (
      busy() ||
      !category ||
      Object.values(missingFields(current, optionalEmail())).some(Boolean) ||
      Object.values(tooLong(current)).some(Boolean)
    )
      return;
    const payload = createUserPayload({ ...current, category }, request?.id);
    if ((await creation.mutate(payload)) === "success") {
      setCreated(creation.data());
      setDirty(false);
    }
  };
  const cancel = async () => {
    if (busy()) return;
    if (
      dirty() &&
      !(await Dialog.confirm({
        title: words().discardTitle,
        description: words().discardDescription,
        confirm: words().discard,
        danger: true,
      }))
    )
      return;
    void openPage(USERS_PATH);
  };
  const submitOnEnter = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !isComposingKey(event)) void create();
  };
  // each field's error, else its hint: the field is described by it, and marked invalid while it has an error
  const givenError = () => (missing()?.givenname ? t().firstNameRequired : lengthError("givenname"));
  const snError = () => (missing()?.sn ? t().lastNameRequired : lengthError("sn"));
  const emailError = () => (missing()?.email ? t().emailRequired : undefined);
  const emailHint = () =>
    [request ? words().fromRequest({ date: request.requested }) : "", optionalEmail() ? t().emailOptionalHelp : ""]
      .filter(Boolean)
      .join(" ") || undefined;
  const displayError = () => lengthError("displayName");
  /**
   * The ported rows stand without `Field` (its label stands above), so each input gets what `Field` gave it: marked
   * invalid while its error shows, and described by its error (`<id>-error`), else by its hint (`<id>-hint`).
   */
  const describe = (element: HTMLInputElement | HTMLTextAreaElement, field: () => { id: string; error?: string; hint?: string }) =>
    createEffect(() => {
      const { id, error, hint } = field();
      if (error) element.setAttribute("aria-invalid", "true");
      else element.removeAttribute("aria-invalid");
      const by = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
      if (by) element.setAttribute("aria-describedby", by);
      else element.removeAttribute("aria-describedby");
    });

  /** What creating does for the chosen type, as facts: access, password, welcome mail. */
  const outcome = () => {
    const current = form();
    if (current.category === "freeipa")
      return [
        { label: words().factAccess, value: t().ipaAccessAfterCreation },
        { label: words().factPassword, value: t().ipaPasswordHelp },
        { label: words().factWelcome, value: current.welcome ? t().ipaDeliveryHelp : t().ipaNoDeliveryHelp },
      ];
    if (withoutEmail()) return [{ label: words().factSignIn, value: t().localWithoutEmailHelp }];
    return [
      { label: words().factSignIn, value: t().localLoginHelp({ loginLabel: props.categoryPolicy.login.label }) },
      { label: words().factWelcome, value: current.welcome ? t().localDeliveryHelp : t().localNoDeliveryHelp },
    ];
  };
  const requesterName = (open: AccountRequestView) => open.displayName || `${open.firstName} ${open.lastName}`;

  return (
    <Workspace
      sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} />}
      // no head: it only named the page and held a close, which the form's own buttons at its end already offer
    >
      <Pane label={words().title} scrollKey="accounts-user-new">
        {/* PORT (accounts-v2-mockup v4, "new"): the form is the approved mockup's markup and CSS, nearly 1:1 – sections
            of label-left rows, the account type as a choice of three values, the two buttons always at the pane's foot.
            v2 brings the controls (Input, Check, Button, Notice) and their behaviour. */}
        <Show when={!created()}>
          <Canvas label={words().title} height="fill">
            <div class="nu">
              <div class="nu-scroll">
                <div class="nu-form">
                  <Show when={request}>
                    {(open) => (
                      <section class="nu-sec" aria-labelledby="nu-request">
                        <h3 id="nu-request">
                          {t().freeIpaAccessRequest}
                          <span class="nu-act">
                            <Button variant="ghost" icon="x" disabled={busy()} onClick={() => setDenying(true)}>
                              {t().deny}
                            </Button>
                          </span>
                        </h3>
                        <p class="nu-lead">{t().requestCompletesOnCreate}</p>
                        <div class="nu-row">
                          <span class="nu-label">{words().rowRequester}</span>
                          <span class="nu-value">
                            <Avatar name={requesterName(open())} />
                            {requesterName(open())}
                          </span>
                        </div>
                        <div class="nu-row">
                          <span class="nu-label">{words().rowContact}</span>
                          <span class="nu-value">{[open().email, open().phone].filter(Boolean).join(" · ")}</span>
                        </div>
                        <Show when={open().comment}>
                          {(comment) => (
                            <div class="nu-row">
                              <span class="nu-label">{words().rowNote}</span>
                              <span class="nu-value">{`„${comment()}“`}</span>
                            </div>
                          )}
                        </Show>
                      </section>
                    )}
                  </Show>
                  <Show when={categories.length === 0}>
                    <Notice tone="warn">{t().noAllowedAccountTypes}</Notice>
                  </Show>
                  <Show when={categories.length > 0}>
                    <section class="nu-sec" aria-labelledby="nu-account">
                      <h3 id="nu-account">{words().account}</h3>
                      <div class="nu-row">
                        <span class="nu-label" id="nu-type-label">
                          {t().accountType}
                        </span>
                        <div class="nu-field">
                          <fieldset
                            ref={segmentedGlide}
                            class="nu-seg"
                            role="radiogroup"
                            aria-labelledby="nu-type-label"
                            aria-describedby="nu-type-hint"
                            aria-invalid={missing()?.category ? "true" : undefined}
                          >
                            <For each={categories}>
                              {(category) => (
                                <label>
                                  <input
                                    type="radio"
                                    name="category"
                                    value={category}
                                    checked={form().category === category}
                                    disabled={busy()}
                                    onChange={() => update({ category })}
                                  />
                                  {categoryLabel(category)}
                                </label>
                              )}
                            </For>
                          </fieldset>
                          <Show
                            when={missing()?.category}
                            fallback={
                              <p class="nu-hint" id="nu-type-hint">
                                {categoryHint(form().category)}
                              </p>
                            }
                          >
                            <p class="nu-error" id="nu-type-hint" role="alert">
                              {t().chooseAccountType}
                            </p>
                          </Show>
                        </div>
                      </div>
                    </section>
                  </Show>
                  <section class="nu-sec" aria-labelledby="nu-person">
                    <h3 id="nu-person">{words().person}</h3>
                    <div class="nu-row">
                      <span class="nu-label">{t().firstName}</span>
                      <div class="nu-field">
                        <Input
                          name="givenname"
                          label={t().firstName}
                          autocomplete="given-name"
                          ref={(element) => describe(element, () => ({ id: "nu-givenname", error: givenError() }))}
                          value={form().givenname}
                          disabled={busy()}
                          onInput={(value) => update({ givenname: value })}
                          onKeyDown={submitOnEnter}
                        />
                        <Show when={givenError()}>
                          {(message) => (
                            <p class="nu-error" id="nu-givenname-error" role="alert">
                              {message()}
                            </p>
                          )}
                        </Show>
                      </div>
                    </div>
                    <div class="nu-row">
                      <span class="nu-label">{t().lastName}</span>
                      <div class="nu-field">
                        <Input
                          name="sn"
                          label={t().lastName}
                          autocomplete="family-name"
                          ref={(element) => describe(element, () => ({ id: "nu-sn", error: snError() }))}
                          value={form().sn}
                          disabled={busy()}
                          onInput={(value) => update({ sn: value })}
                          onKeyDown={submitOnEnter}
                        />
                        <Show when={snError()}>
                          {(message) => (
                            <p class="nu-error" id="nu-sn-error" role="alert">
                              {message()}
                            </p>
                          )}
                        </Show>
                      </div>
                    </div>
                    <div class="nu-row">
                      <span class="nu-label">
                        {t().email}
                        <Show when={optionalEmail()}>
                          <em>{words().optional}</em>
                        </Show>
                      </span>
                      <div class="nu-field">
                        <Input
                          type="email"
                          name="email"
                          label={t().email}
                          autocomplete="email"
                          ref={(element) => describe(element, () => ({ id: "nu-email", error: emailError(), hint: emailHint() }))}
                          value={form().email}
                          placeholder="name@example.com"
                          disabled={busy()}
                          onInput={(value) => update({ email: value })}
                          onKeyDown={submitOnEnter}
                        />
                        <Show
                          when={emailError()}
                          fallback={
                            <Show when={emailHint()}>
                              {(hint) => (
                                <p class="nu-hint" id="nu-email-hint">
                                  {hint()}
                                </p>
                              )}
                            </Show>
                          }
                        >
                          {(message) => (
                            <p class="nu-error" id="nu-email-error" role="alert">
                              {message()}
                            </p>
                          )}
                        </Show>
                      </div>
                    </div>
                    <div class="nu-row">
                      <span class="nu-label">
                        {t().displayName}
                        <em>{words().optional}</em>
                      </span>
                      <div class="nu-field">
                        <Input
                          name="displayName"
                          label={t().displayName}
                          ref={(element) =>
                            describe(element, () => ({ id: "nu-displayname", error: displayError(), hint: t().displayNameHelp }))
                          }
                          value={form().displayName}
                          disabled={busy()}
                          onInput={(value) => {
                            setDisplayNameTouched(true);
                            update({ displayName: value });
                          }}
                          onKeyDown={submitOnEnter}
                        />
                        <Show
                          when={displayError()}
                          fallback={
                            <p class="nu-hint" id="nu-displayname-hint">
                              {t().displayNameHelp}
                            </p>
                          }
                        >
                          {(message) => (
                            <p class="nu-error" id="nu-displayname-error" role="alert">
                              {message()}
                            </p>
                          )}
                        </Show>
                      </div>
                    </div>
                  </section>
                  <section class="nu-sec" aria-labelledby="nu-access">
                    <h3 id="nu-access">{words().access}</h3>
                    <Show when={form().category === "login"}>
                      <div class="nu-row">
                        <span class="nu-label">{words().rowAdmin}</span>
                        <div class="nu-field">
                          <Check
                            name="admin"
                            label={t().grantAdminAccess}
                            description={t().adminAccessDescription}
                            checked={form().admin}
                            disabled={busy()}
                            onChange={(value) => update({ admin: value })}
                          />
                        </div>
                      </div>
                    </Show>
                    <div class="nu-row">
                      <span class="nu-label">{words().rowWelcome}</span>
                      <div class="nu-field">
                        <Check
                          name="welcome"
                          label={t().sendWelcomeAutomatically}
                          description={
                            withoutEmail()
                              ? t().localWithoutEmailHelp
                              : form().category === "freeipa"
                                ? t().ipaWelcomeDescription
                                : t().localWelcomeDescription
                          }
                          checked={form().welcome && !withoutEmail()}
                          disabled={busy() || withoutEmail()}
                          onChange={(value) => update({ welcome: value })}
                        />
                      </div>
                    </div>
                  </section>
                  {/* what creating does for the chosen type: access, password, welcome mail */}
                  <Show when={form().category}>
                    <section class="nu-sec" aria-labelledby="nu-outcome">
                      <h3 id="nu-outcome">{t().creationOutcome}</h3>
                      <For each={outcome()}>
                        {(fact) => (
                          <div class="nu-row">
                            <span class="nu-label">{fact.label}</span>
                            <span class="nu-value nu-muted">{fact.value}</span>
                          </div>
                        )}
                      </For>
                    </section>
                  </Show>
                  <Show when={error()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
                </div>
              </div>
              <footer class="nu-foot">
                <Button onClick={() => void cancel()} disabled={busy()}>
                  {t().cancel}
                </Button>
                <Button
                  variant="primary"
                  icon="user-plus"
                  mutation={creation}
                  failed={false}
                  disabled={categories.length === 0}
                  action={() => void create()}
                >
                  {t().createAccount}
                </Button>
              </footer>
            </div>
          </Canvas>
        </Show>
        <Show when={created()}>
          {(result) => {
            const { payload, data } = result();
            const ipa = payload.provider === "ipa";
            const category = ipa ? "freeipa" : payload.profile === "guest" ? "guest" : "login";
            const sentence = data.notificationSent
              ? ipa
                ? t().ipaWelcomeSent
                : t().localWelcomeSent
              : !ipa && !payload.email
                ? t().createdWithoutEmail
                : t().welcomeNotSent;
            return (
              <>
                <Section title={ipa ? t().ipaAccountCreated : t().localAccountCreated} summary={sentence}>
                  <Row
                    avatar={{ name: [payload.givenname, payload.sn].join(" ") }}
                    lines={[payload.displayName ?? [payload.givenname, payload.sn].join(" "), payload.email ?? data.uid]}
                    marks={<Chip status="ok">{t().accountCreated}</Chip>}
                    href={`${USERS_PATH}/${data.id}`}
                  />
                  <Facts
                    items={[
                      { label: "UID", value: data.uid, mono: true, copy: data.uid },
                      { label: t().accountType, value: categoryLabel(category) },
                      ...(data.accountExpires
                        ? [{ label: t().accountExpires, value: dates.formatDate(data.accountExpires, { locale: locale() }) }]
                        : []),
                    ]}
                  />
                </Section>
                <Show when={data.creationNotice?.markdown}>
                  {(markdown) => (
                    <Notice tone="note">
                      <Prose markdown={markdown()} />
                    </Notice>
                  )}
                </Show>
                <Show when={data.creationNotice?.failed}>
                  <Notice tone="warn">{t().creationNoticeFailed}</Notice>
                </Show>
                <Bar
                  end={
                    <>
                      <Button href={USERS_PATH}>{t().close}</Button>
                      <Button variant="primary" icon="user" href={`${USERS_PATH}/${data.id}`}>
                        {t().viewAccount}
                      </Button>
                    </>
                  }
                />
              </>
            );
          }}
        </Show>
      </Pane>
      <Show when={denying() && request}>
        {(open) => (
          <DenyRequestDialog
            request={open()}
            close={(denied) => {
              setDenying(false);
              // a denied request is done: the requests list shows it among the denied ones
              if (denied) void openPage(REQUESTS_PATH);
            }}
          />
        )}
      </Show>
    </Workspace>
  );
}
