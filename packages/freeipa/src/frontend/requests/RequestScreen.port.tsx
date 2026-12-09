import { mutation } from "@k2b/stdlib/solid";
import { Button, Check, Dialog, Field, Input, Text, useLocale } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, Match, onCleanup, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import { requestMessages } from "./messages";

/** The frame of a view: the form starts under the frame's top edge, a message stands in the middle under a centred plate. */
export const frameOf = (view: { kind: string }) =>
  view.kind === "form" ? ({ width: "document", align: "start" } as const) : ({ width: "share", align: "middle" } as const);

/** What the page shows first, as the server read it. */
export type RequestView =
  | { kind: "closed" }
  | { kind: "have_account" }
  /** A signed-in person whose sign-in is older than ten minutes: the login page returns here. */
  | { kind: "reauthenticate"; href: string }
  /** The form; a signed-in person's names come from their Cloud account, and their email is the account's. */
  | { kind: "form"; signedIn: boolean; givenName: string; familyName: string; displayName: string; reauthenticateHref: string | null }
  /** A signed-in person's waiting request. */
  | { kind: "waiting"; createdAt: string };

type Shown = RequestView | { kind: "sent"; email: string };

type Body = {
  givenName: string;
  familyName: string;
  displayName?: string;
  phone?: string;
  comment?: string;
  acceptedTerms: true;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A message in the form's place: its sign, title, sentence and what the person can do. */
export function RequestMessage(props: { icon: string; ok?: boolean; title: string; text: string; children?: JSX.Element }) {
  return (
    <section class="fr-msg" role={props.ok ? "status" : undefined} data-port="">
      <span class="fr-big" data-tone={props.ok ? "ok" : undefined} aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <h1>{props.title}</h1>
      <p>{props.text}</p>
      <Show when={props.children}>
        <div class="fr-msg-action">{props.children}</div>
      </Show>
    </section>
  );
}

/**
 * The public request page in the Empfang frame (port of cloud/besucherseiten-verlauf v2): the form on the reception
 * wash, and in its place what happened. A person without a Cloud account confirms the email first; a signed-in
 * person's request waits at once and can be withdrawn.
 */
export default function RequestScreen(props: { view: RequestView }) {
  const locale = useLocale();
  const t = createMemo(() => requestMessages.resolve([locale()]).t);
  const [view, setView] = createSignal<Shown>(props.view);
  const form = () => {
    const current = view();
    return current.kind === "form" ? current : null;
  };
  const initial = form();
  const [givenName, setGivenName] = createSignal(initial?.givenName ?? "");
  const [familyName, setFamilyName] = createSignal(initial?.familyName ?? "");
  const [displayName, setDisplayName] = createSignal(initial?.displayName ?? "");
  const [email, setEmail] = createSignal("");
  const [phone, setPhone] = createSignal("");
  const [comment, setComment] = createSignal("");
  const [accepted, setAccepted] = createSignal(false);
  const [tried, setTried] = createSignal(false);
  const [reauthenticate, setReauthenticate] = createSignal<string | null>(null);
  const missing = (value: string) => (tried() && !value.trim() ? t().required : undefined);
  const emailError = () => {
    if (!tried() || form()?.signedIn) return undefined;
    if (!email().trim()) return t().required;
    return EMAIL.test(email().trim()) ? undefined : t().invalidEmail;
  };
  // the foot sums up what still keeps the request back: missing answers first, then the terms
  const missingCount = () => [missing(givenName()), missing(familyName()), emailError()].filter((error) => error !== undefined).length;
  const formError = () => {
    if (!tried()) return null;
    if (missingCount() > 0) return t().missing({ count: missingCount() });
    return accepted() ? null : t().acceptTerms;
  };

  // The request: a signed-in person's waits at once; anyone else's waits for the email's link.
  const send = mutation.create({
    mutation: async (input: { body: Body; signedIn: boolean; email: string; reauthenticateHref: string | null }, { abortSignal }) => {
      const init = { init: { signal: abortSignal } };
      const unreachable = () => {
        abortSignal.throwIfAborted();
        throw new Error(t().failed);
      };
      if (input.signedIn) {
        const response = await apiClient.requests.mine.$post({ json: input.body }, init).catch(unreachable);
        if (response.ok) return { kind: "waiting", createdAt: new Date().toISOString() } satisfies Shown;
        const refusal = (await response.json().catch(() => null)) as { code?: string; source?: string } | null;
        if (response.status === 401 && input.reauthenticateHref) {
          setReauthenticate(input.reauthenticateHref);
          throw new Error(t().reauthenticate);
        }
        if (refusal?.code === "already_requested") throw new Error(t().alreadyRequested);
        // Core's refusals the person can act on; any other code keeps the generic failure
        if (refusal?.code === "refused" && refusal.source === "local_linux_identity") throw new Error(t().mineLinuxIdentity);
        if (refusal?.code === "refused" && refusal.source === "account_conflict") throw new Error(t().mineAccountConflict);
        throw new Error(t().failed);
      }
      const response = await apiClient.requests.public.$post({ json: { ...input.body, email: input.email } }, init).catch(unreachable);
      if (response.ok) return { kind: "sent", email: input.email } satisfies Shown;
      throw new Error(response.status === 429 ? t().tooMany : t().failed);
    },
  });
  onCleanup(send.abort);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const current = form();
    if (!current) return;
    setTried(true);
    if (formError()) return;
    const outcome = await send.mutate({
      body: {
        givenName: givenName().trim(),
        familyName: familyName().trim(),
        displayName: displayName().trim() || undefined,
        phone: phone().trim() || undefined,
        comment: comment().trim() || undefined,
        acceptedTerms: true,
      },
      signedIn: current.signedIn,
      email: email().trim(),
      reauthenticateHref: current.reauthenticateHref,
    });
    const next = send.data();
    if (outcome === "success" && next) setView(next);
  };

  const withdrawal = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const response = await apiClient.requests.mine.$delete({}, { init: { signal: abortSignal } }).catch(() => {
        abortSignal.throwIfAborted();
        throw new Error(t().withdrawFailed);
      });
      if (!response.ok) throw new Error(t().withdrawFailed);
      // a request an administrator already works on stays
      if (!(await response.json()).withdrawn) throw new Error(t().withdrawRefused);
    },
  });
  onCleanup(withdrawal.abort);
  const withdraw = async () => {
    const agreed = await Dialog.confirm({
      title: t().withdrawTitle,
      description: t().withdrawText,
      confirm: t().withdraw,
      cancel: t().cancel,
    });
    // the page again: the server draws the form with the account's names, or asks to confirm the sign-in first
    if (agreed && (await withdrawal.mutate()) === "success") location.reload();
  };

  const date = (iso: string) => new Intl.DateTimeFormat(locale(), { dateStyle: "long" }).format(new Date(iso));
  const note = () => send.error()?.message ?? formError();

  // The server drew the frame of the first view; a later view moves the frame with it, as Grids' public form does.
  let screen: HTMLDivElement | undefined;
  createEffect(() => {
    const main = screen?.closest<HTMLElement>("main[data-reception]");
    if (!main) return;
    const frame = frameOf(view());
    main.dataset.reception = frame.width;
    main.dataset.align = frame.align;
  });

  return (
    <div class="fr-screen" ref={screen} data-port="">
      <Switch>
        <Match when={view().kind === "closed"}>
          <RequestMessage icon="door-off" title={t().closedTitle} text={t().closed} />
        </Match>
        <Match when={view().kind === "have_account"}>
          <RequestMessage icon="user-check" title={t().haveAccountTitle} text={t().haveAccount} />
        </Match>
        <Match when={(() => (view().kind === "reauthenticate" ? (view() as { href: string }).href : null))()}>
          {(href) => (
            <RequestMessage icon="shield-lock" title={t().confirmIdentityTitle} text={t().confirmIdentityText}>
              <Button variant="primary" icon="shield-lock" href={href()}>
                {t().confirmIdentity}
              </Button>
            </RequestMessage>
          )}
        </Match>
        <Match when={(() => (view().kind === "sent" ? (view() as { email: string }).email : null))()}>
          {(address) => <RequestMessage icon="mail-check" ok title={t().checkEmailTitle} text={t().checkEmail({ email: address() })} />}
        </Match>
        <Match when={(() => (view().kind === "waiting" ? (view() as { createdAt: string }).createdAt : null))()}>
          {(createdAt) => (
            <RequestMessage icon="check" ok title={t().waitingTitle} text={t().waiting({ date: date(createdAt()) })}>
              <Button icon="arrow-back-up" mutation={withdrawal} failed={false} action={() => void withdraw()}>
                {t().withdraw}
              </Button>
              <Show when={withdrawal.error()}>
                {(error) => (
                  <p class="fr-msg-error" role="alert">
                    {error().message}
                  </p>
                )}
              </Show>
            </RequestMessage>
          )}
        </Match>
        <Match when={form()}>
          {(current) => (
            <div class="fr-pub">
              <header class="fr-head">
                <span class="fr-mark" aria-hidden="true">
                  <i class="ti ti-user-plus" />
                </span>
                <div>
                  <h1>{t().title}</h1>
                  <p>{t().lede}</p>
                </div>
              </header>
              <form class="fr-form" noValidate onSubmit={(event) => void submit(event)}>
                <fieldset class="fr-fields" inert={send.loading() || undefined}>
                  <Field.Row>
                    <Field name="givenName" label={t().givenName} required error={missing(givenName())}>
                      <Input value={givenName()} onInput={setGivenName} autocomplete="given-name" />
                    </Field>
                    <Field name="familyName" label={t().familyName} required error={missing(familyName())}>
                      <Input value={familyName()} onInput={setFamilyName} autocomplete="family-name" />
                    </Field>
                  </Field.Row>
                  <Field.Row>
                    <Field name="displayName" label={t().displayName} optional={t().optional}>
                      <Input value={displayName()} onInput={setDisplayName} autocomplete="nickname" />
                    </Field>
                    <Field name="phone" label={t().phone} optional={t().optional}>
                      <Input type="tel" value={phone()} onInput={setPhone} autocomplete="tel" />
                    </Field>
                  </Field.Row>
                  <Show when={!current().signedIn}>
                    <Field name="email" label={t().email} required error={emailError()}>
                      <Input type="email" value={email()} onInput={setEmail} autocomplete="email" />
                    </Field>
                  </Show>
                  <Field name="comment" label={t().comment} optional={t().optional}>
                    <Input multiline value={comment()} onInput={setComment} />
                  </Field>
                  <Check
                    name="acceptedTerms"
                    checked={accepted()}
                    onChange={setAccepted}
                    label={
                      <>
                        {t().termsPrefix} <Text href="/legal/terms">{t().terms}</Text> {t().and}{" "}
                        <Text href="/legal/privacy">{t().privacy}</Text>.
                      </>
                    }
                  />
                </fieldset>
                <div class="fr-foot">
                  <p class="fr-note" data-error={note() ? "" : undefined} role={note() ? "alert" : undefined}>
                    <Show when={note()}>
                      <i class="ti ti-alert-circle" aria-hidden="true" />
                    </Show>
                    <span>{note() ?? ""}</span>
                  </p>
                  <span>
                    <Show
                      when={reauthenticate()}
                      fallback={
                        <Button variant="primary" icon="send" type="submit" mutation={send} failed={false}>
                          {t().send}
                        </Button>
                      }
                    >
                      {(href) => (
                        <Button variant="primary" icon="shield-lock" href={href()}>
                          {t().confirmIdentity}
                        </Button>
                      )}
                    </Show>
                  </span>
                </div>
              </form>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}
