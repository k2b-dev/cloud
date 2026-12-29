import { apiClient } from "@k2b/cloud/clients/core";
import { type ApiKeyState, isModelsOnlyApiKey, type ServiceAccountCredential } from "@k2b/cloud/contracts";
import { apiKeyStateMark } from "@k2b/cloud/shared/api-key-state";
import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import {
  Button,
  Chip,
  Choice,
  confirm,
  createTypedFields,
  DateInput,
  Dialog,
  Empty,
  Facts,
  Field,
  Illustration,
  Input,
  Notice,
  Picture,
  Row,
  Section,
  Select,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, type JSX, onMount, Show } from "solid-js";
import { z } from "zod";
import { useAccountMessages } from "./AccountWorkspace";
import { confirmIdentity, SignInNeededError, takeReturnIntent, throwIfSignInNeeded } from "./confirm-identity";
import { useConnectSetup } from "./connect-setup";
import { useSecurityMessages } from "./security-messages";

const CREATE_INTENT = { key: "create", value: "api-key" };

const EXPIRY_CHOICES = ["15m", "1h", "30", "90", "365", "date", "never"] as const;
/** The longest name the server takes (`CreateUserApiKeySchema`). */
const NAME_MAX = 120;
type Expiry = (typeof EXPIRY_CHOICES)[number];
const ApiKeyDraft = z.object({
  name: z.string().max(NAME_MAX),
  access: z.enum(["full", "models"]).optional(),
  expiresAt: z.iso.datetime().nullable(),
  // Older drafts kept only the instant. A relative lifetime starts when the key is actually created.
  expiry: z.enum(EXPIRY_CHOICES).optional(),
});
type ApiKeyDraft = z.infer<typeof ApiKeyDraft>;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A key that stops working within this time is marked at its row. */
const SOON_MS = 30 * DAY_MS;

/** The last moment of a day (a date key) in a zone: a key chosen "until 15 December" works through that day. */
const endOfDay = (day: string, timeZone: string): string =>
  new Date(Date.parse(dates.zonedDateTimeToInstant(`${day}T23:59`, timeZone, { disambiguation: "compatible" })) + 59_999).toISOString();

/** The instant a choice expires at; undefined for a chosen day that is missing or not in the future. */
const expiryInstant = (choice: Expiry, day: string, timeZone: string, now = Date.now()): string | null | undefined => {
  if (choice === "never") return null;
  if (choice === "15m" || choice === "1h") return new Date(now + (choice === "15m" ? 15 : 60) * 60_000).toISOString();
  if (choice !== "date") return new Date(now + Number(choice) * DAY_MS).toISOString();
  if (!day) return undefined;
  const end = endOfDay(day, timeZone);
  return Date.parse(end) > now ? end : undefined;
};

/** Personal API keys, the one-time token and the CLI and MCP setup. */
export const useApiKeys = (props: {
  initialKeys: ServiceAccountCredential[];
  openAiBaseUrl: string | null;
  now: string;
  /** The person's zone: a key chosen until a day expires at the end of that day there. */
  timeZone: string;
  /** Where the CLI and agents connect, for the set-up behind the section deed. */
  connect: { mcpEndpoint: string; cloudUrl: string };
}) => {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const locale = useLocale();
  const toast = useToast();
  const base = new Date(props.now);
  const modelsAvailable = props.openAiBaseUrl !== null;
  const connect = useConnectSetup(props.connect);
  const [keys, setKeys] = createSignal<ServiceAccountCredential[]>(props.initialKeys);
  const [open, setOpen] = createSignal(false);
  const [name, setName] = createSignal("");
  const [access, setAccess] = createSignal<NonNullable<ApiKeyDraft["access"]>>("full");
  const [expiry, setExpiry] = createSignal<Expiry>("15m");
  // the day a key chosen "until a day" works through, as a date key
  const [expiryDay, setExpiryDay] = createSignal("");
  const typed = createTypedFields();
  const [tried, setTried] = createSignal(false);
  const busy = () => createMutation.loading();
  const [error, setError] = createSignal<string | null>(null);
  const [created, setCreated] = createSignal<{ token: string; baseUrl: string | null } | null>(null);
  /** A name that is missing, or longer than the server takes; nothing of a pasted one is cut. */
  const nameProblem = () => {
    const length = name().trim().length;
    return length > NAME_MAX ? words().nameTooLong({ max: NAME_MAX }) : length ? undefined : t().passkeyNameRequired;
  };
  const unavailable = () => !modelsAvailable && access() === "models";

  const openCreate = (draft?: ApiKeyDraft) => {
    setName(draft?.name ?? words().testName);
    setAccess(draft?.access ?? "full");
    const expiresAt = draft?.expiresAt;
    setExpiry(draft?.expiry ?? (expiresAt === null ? "never" : expiresAt ? "date" : "15m"));
    setExpiryDay(expiresAt ? dates.instantToZonedInput(new Date(expiresAt), props.timeZone).slice(0, 10) : "");
    setTried(false);
    setError(null);
    setCreated(null);
    setOpen(true);
  };

  // The token is shown once: closing the dialog forgets it, so it does not stay in the page's memory.
  const close = () => {
    setOpen(false);
    setCreated(null);
  };

  const createMutation = mutation.create({
    onBefore: () => ({ intent: { name: name(), expiry: expiry(), expiryDay: expiryDay(), access: access() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const trimmed = intent.name.trim();
      const expiresAt = expiryInstant(intent.expiry, intent.expiryDay, props.timeZone);
      if (!trimmed || expiresAt === undefined || (intent.access === "models" && !modelsAvailable)) return;
      const draft: ApiKeyDraft = { name: trimmed, expiresAt, ...(modelsAvailable ? { access: intent.access } : {}) };

      setError(null);
      try {
        const res = await apiClient.me["api-keys"].$post({ json: draft }, { init: { signal: abortSignal } });
        await throwIfSignInNeeded(res.clone());
        if (!res.ok) throw new Error(t().apiKeyCreateFailed);
        const result = await res.json();
        setKeys((list) => [result.credential, ...list]);
        setCreated({ token: result.token, baseUrl: isModelsOnlyApiKey(result.credential) ? props.openAiBaseUrl : null });
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        if (cause instanceof SignInNeededError && cause.code === "REAUTHENTICATE") {
          setOpen(false);
          return confirmIdentity(
            t().apiKeyReauthenticate,
            CREATE_INTENT,
            { title: t().confirmIdentity, confirm: t().confirmIdentity },
            { ...draft, expiry: intent.expiry },
          );
        }
        setError(cause instanceof SignInNeededError ? t().browserSignInRequired : t().apiKeyCreateFailed);
        throw cause;
      }
    },
  });
  const create = async () => {
    setTried(true);
    // text in the field of a day of one's own counts only while that is chosen
    if (!nameProblem() && (expiry() !== "date" || typed.check())) await createMutation.mutate();
  };

  // Back from "Confirm identity": continue where the person started, with what they entered.
  onMount(() => {
    const returned = takeReturnIntent(CREATE_INTENT);
    if (returned) openCreate(ApiKeyDraft.safeParse(returned.draft).data);
  });

  const revokeMutation = mutation.keyed((id: string) => ({
    mutation: async (_: void, { abortSignal }) => {
      const res = await apiClient.me["api-keys"][":id"].$delete({ param: { id } }, { init: { signal: abortSignal } });
      if (!res.ok) throw new Error(t().apiKeyRevokeFailed);
      setKeys((list) => list.filter((entry) => entry.id !== id));
    },
  }));
  const revoke = async (key: ServiceAccountCredential) => {
    const agreed = await confirm({
      title: t().revokeApiKey,
      description: t().revokeApiKeyConfirm({ name: key.name }),
      confirm: t().revoke,
      danger: true,
      cancel: t().cancel,
    });
    if (agreed && (await revokeMutation(key.id).mutate()) === "error") toast(t().apiKeyRevokeFailed, { status: "bad" });
  };

  const line = (key: ServiceAccountCredential) =>
    [
      isModelsOnlyApiKey(key) ? t().modelsOnly : words().full,
      key.expiresAt
        ? t().expiresOn({ date: dates.formatDateTime(key.expiresAt, { locale: locale(), timeZone: props.timeZone }) })
        : t().neverExpires,
      `${key.tokenPrefix}…`,
      key.lastUsedAt
        ? t().used({ date: dates.formatDateTimeRelative(key.lastUsedAt, { locale: locale(), timeZone: props.timeZone, base }) })
        : t().neverUsed,
    ].join(" · ");

  /** What stops the key; a key that still works says only that it soon ends. */
  const mark = (key: ServiceAccountCredential): ReturnType<typeof apiKeyStateMark> | null => {
    const state: ApiKeyState = key.state ?? "active";
    if (state === "expired") return { label: t().expired, status: "bad" };
    if (state !== "active") return apiKeyStateMark(state, locale());
    return key.expiresAt && Date.parse(key.expiresAt) - base.getTime() < SOON_MS ? { label: t().expiresSoon, status: "warn" } : null;
  };

  const section = (): JSX.Element => (
    <Section title={words().personal}>
      <Show
        when={keys().length > 0}
        fallback={
          <Empty
            illustration={<Illustration name="welcome" />}
            text={t().noApiKeys}
            inlineAction={{ label: t().noApiKeysAction, onClick: () => openCreate() }}
          />
        }
      >
        <For each={keys()}>
          {(key) => (
            <Row
              icon={isModelsOnlyApiKey(key) ? "sparkles" : "key"}
              lines={[key.name, line(key)]}
              states={<Show when={mark(key)}>{(shown) => <Chip status={shown().status}>{shown().label}</Chip>}</Show>}
              end={
                <Button
                  variant="ghost"
                  danger
                  icon="trash"
                  label={t().revokeNamedApiKey({ name: key.name })}
                  mutation={revokeMutation(key.id)}
                  failed={false}
                  action={() => void revoke(key)}
                >
                  {t().revoke}
                </Button>
              }
            />
          )}
        </For>
      </Show>
    </Section>
  );

  const hint = () => {
    switch (expiry()) {
      case "15m":
        return words().testHint;
      case "never":
        return words().unlimitedHint;
      default:
        return words().expiryHint;
    }
  };

  let nameInput: HTMLInputElement | HTMLTextAreaElement | undefined;
  const dialogs = (): JSX.Element => (
    <>
      {connect.dialog()}
      <Dialog
        wide
        firstFocus={() => nameInput}
        status={
          <Show when={error()}>
            {(message) => (
              <Text tone="bad" icon="alert-circle">
                {message()}
              </Text>
            )}
          </Show>
        }
        title={created() ? t().apiKeyCreated : words().create}
        open={open()}
        busy={busy()}
        // While the token shows, a stray press outside would lose the one copy: only Done, × and Escape close.
        dismissible={created() === null}
        onOpenChange={(next) => {
          if (busy()) return;
          if (next) setOpen(true);
          else close();
        }}
        foot={
          <Show
            when={created()}
            fallback={
              <>
                <Button disabled={busy()} onClick={() => setOpen(false)}>
                  {t().cancel}
                </Button>
                <Button
                  variant="primary"
                  icon="key"
                  disabled={unavailable()}
                  mutation={createMutation}
                  failed={false}
                  action={() => void create()}
                >
                  {t().createKey}
                </Button>
              </>
            }
          >
            <Button variant="primary" onClick={close}>
              {t().done}
            </Button>
          </Show>
        }
      >
        <Show
          when={created()}
          fallback={
            <>
              <Show
                when={modelsAvailable}
                fallback={
                  <Show when={!unavailable()}>
                    <Text icon="key">{words().onlyFull}</Text>
                  </Show>
                }
              >
                <Field>
                  <Choice
                    cards
                    name="access"
                    label={words().access}
                    value={access()}
                    onChange={(value) => {
                      setAccess(value === "models" ? "models" : "full");
                      setError(null);
                    }}
                    options={[
                      {
                        value: "full",
                        label: words().full,
                        meta: words().fullDescription,
                        picture: (
                          <>
                            <Picture.Sign icon="key" />
                            <Picture.Gap dotted />
                            <Picture.Row>
                              <Picture.Sign icon="mail" color="var(--k2-data-cyan)" />
                              <Picture.Sign icon="folders" color="var(--k2-data-blue)" />
                              <Picture.Sign icon="table" color="var(--k2-data-emerald)" />
                            </Picture.Row>
                          </>
                        ),
                      },
                      {
                        value: "models",
                        label: t().modelsOnly,
                        meta: words().modelsDescription,
                        picture: (
                          <>
                            <Picture.Sign icon="key" />
                            <Picture.Gap dotted />
                            <Picture.Sign icon="sparkles" color="var(--k2-data-violet)" />
                          </>
                        ),
                      },
                    ]}
                  />
                </Field>
              </Show>
              <Show when={unavailable()}>
                <Notice tone="warn">{words().modelsUnavailable}</Notice>
              </Show>
              <Field.Row pair>
                <Field name="name" label={t().name} hint={words().nameHint} error={tried() ? nameProblem() : undefined} required>
                  <Input
                    value={name()}
                    onInput={setName}
                    autocomplete="off"
                    placeholder={t().apiKeyNamePlaceholder}
                    ref={(input) => {
                      nameInput = input;
                      input.addEventListener("focus", () => input.select(), { once: true });
                    }}
                  />
                </Field>
                <Field name="expires" label={words().lifetime} hint={hint()}>
                  <Select
                    value={expiry()}
                    onChange={(value) => setExpiry(EXPIRY_CHOICES.find((choice) => choice === value) ?? "15m")}
                    options={[
                      { value: "15m", label: words().minutes15 },
                      { value: "1h", label: words().hour1 },
                      { value: "30", label: t().days30 },
                      { value: "90", label: t().days90 },
                      { value: "365", label: words().days365 },
                      { value: "date", label: words().otherDay },
                      { value: "never", label: words().unlimited },
                    ]}
                  />
                </Field>
              </Field.Row>
              <typed.Fields>
                <Field.Swap
                  shown={expiry() === "date" ? "date" : "none"}
                  versions={{
                    none: null,
                    date: (
                      <Field
                        name="expiresOn"
                        label={t().expiryDate}
                        hint={words().dateHint({ zone: props.timeZone })}
                        error={
                          tried() && expiryInstant("date", expiryDay(), props.timeZone) === undefined ? t().expiryDateRequired : undefined
                        }
                        required
                      >
                        <DateInput value={expiryDay()} onInput={setExpiryDay} timeZone={props.timeZone} />
                      </Field>
                    ),
                  }}
                />
              </typed.Fields>
            </>
          }
        >
          {(value) => (
            <>
              <Notice tone="warn" icon="key">
                {t().apiKeyOneTime}
              </Notice>
              <Facts
                items={[
                  { label: t().apiKey, value: value().token, copy: value().token, mono: true },
                  ...(value().baseUrl
                    ? [
                        {
                          label: t().openAiBaseUrl,
                          value: value().baseUrl ?? "",
                          copy: value().baseUrl ?? "",
                          mono: true,
                          hint: t().openAiBaseUrlDescription,
                        },
                      ]
                    : []),
                ]}
              />
            </>
          )}
        </Show>
      </Dialog>
    </>
  );

  return { section, dialogs, create: () => openCreate(), list: keys, connect: connect.open };
};
