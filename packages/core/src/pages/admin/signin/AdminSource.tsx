import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Check, Dialog, Notice, Row, Section } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { z } from "zod";
import { PEOPLE_PATH } from "../people/query";
import { signinAreaMessages } from "./messages";

const BASE = "/api/admin/core/settings/account-sources";
/** The names the question shows on each side; the rest is a count. */
const NAMED = 8;

const PreviewSchema = z.object({ granted: z.array(z.string()), revoked: z.array(z.string()) });
const StateSchema = z.object({
  sources: z.array(z.object({ id: z.string(), maySetAdmin: z.boolean() })),
  protectedReports: z.array(z.object({ id: z.string(), source: z.string(), uid: z.string(), displayName: z.string().nullable() })),
  noneLeft: z.boolean(),
  upgradePending: z.boolean(),
});
const RefusalSchema = z.object({ code: z.string().optional(), message: z.string().optional() });
const NamesSchema = z.object({
  items: z.array(
    z.union([
      z.object({ kind: z.literal("user"), user: z.object({ id: z.string(), uid: z.string(), displayName: z.string().nullish() }) }),
      z.object({ kind: z.string() }),
    ]),
  ),
});

export type AdminSourceState = z.infer<typeof StateSchema>;

/** What the server says about the accounts in a preview: their names, or nothing when it cannot say. */
const namesOf = async (ids: string[]): Promise<Map<string, string>> => {
  if (!ids.length) return new Map();
  const params = new URLSearchParams({ kinds: "user", user_ids: ids.join(","), per_page: String(ids.length) });
  const response = await fetch(`/api/accounts/entities?${params}`).catch(() => null);
  if (!response?.ok) return new Map();
  const parsed = NamesSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return new Map();
  return new Map(
    parsed.data.items.flatMap((item) => ("user" in item ? [[item.user.id, item.user.displayName || item.user.uid] as const] : [])),
  );
};

/**
 * Whether FreeIPA decides who is an administrator. Turning it on shows who gains and who loses the right and asks with a
 * red button; the server applies exactly the list that was shown, or says it changed and the question comes again.
 */
export default function AdminSource(props: { initial: AdminSourceState; onChange: (maySetAdmin: boolean) => void }) {
  const locale = useLocale();
  const t = () => signinAreaMessages.resolve([locale()]).t;
  const [state, setState] = createSignal(props.initial);
  const [failure, setFailure] = createSignal<string | null>(null);
  const fail = (text: string): void => {
    setFailure(text);
  };
  const on = () => state().sources.find((source) => source.id === "freeipa")?.maySetAdmin === true;

  const reread = async () => {
    const response = await fetch(BASE, { cache: "no-store" }).catch(() => null);
    const parsed = response?.ok ? StateSchema.safeParse(await response.json().catch(() => null)) : null;
    if (!parsed?.success) return fail(t().adminSourceNotRead);
    setState(parsed.data);
    props.onChange(on());
  };

  const refusal = async (response: Response) => {
    const body = RefusalSchema.safeParse(await response.json().catch(() => null));
    const code = body.success ? body.data.code : undefined;
    if (code === "REAUTHENTICATE" || code === "FORBIDDEN" || response.status === 403) return { code, text: t().adminSourceSignIn };
    return { code, text: (body.success && body.data.message) || t().adminSourceNotDone };
  };

  const words = (ids: string[], names: Map<string, string>) => {
    const named = ids.slice(0, NAMED).map((id) => names.get(id) ?? t().adminSourceUnknown);
    const rest = ids.length - named.length;
    return rest > 0 ? t().adminSourceAndMore({ names: named.join(", "), count: rest }) : named.join(", ");
  };

  /** Asks with the current list; a list that changed before the answer arrived is asked again, fresh. */
  const turnOn = async (changed = false): Promise<void> => {
    const previewed = await fetch(`${BASE}/freeipa/preview`, { cache: "no-store" }).catch(() => null);
    if (!previewed?.ok) return fail(previewed ? (await refusal(previewed)).text : t().adminSourceNotDone);
    const read = PreviewSchema.safeParse(await previewed.json().catch(() => null));
    if (!read.success) return fail(t().adminSourceNotDone);
    const preview = read.data;
    const names = await namesOf([...preview.granted.slice(0, NAMED), ...preview.revoked.slice(0, NAMED)]);
    const description = [
      changed ? t().adminSourceChanged : "",
      preview.granted.length ? t().adminSourceGains({ names: words(preview.granted, names) }) : "",
      preview.revoked.length ? t().adminSourceLoses({ names: words(preview.revoked, names) }) : "",
      !preview.granted.length && !preview.revoked.length ? t().adminSourceNobody : "",
      t().adminSourceAfter,
    ]
      .filter(Boolean)
      .join(" ");
    const agreed = await Dialog.confirm({
      title: t().adminSourceOnQuestion,
      description,
      confirm: t().adminSourceOnConfirm,
      cancel: t().cancel,
      danger: true,
    });
    if (!agreed) return;
    const response = await fetch(`${BASE}/freeipa`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, confirmed: preview }),
    }).catch(() => null);
    if (!response) return fail(t().adminSourceNotDone);
    if (response.ok) return reread();
    const refused = await refusal(response);
    if (refused.code === "ADMIN_PREVIEW_CHANGED") return turnOn(true);
    setFailure(refused.text);
  };

  const turnOff = async () => {
    const agreed = await Dialog.confirm({
      title: t().adminSourceOffQuestion,
      description: t().adminSourceOffText,
      confirm: t().adminSourceOffConfirm,
      cancel: t().cancel,
    });
    if (!agreed) return;
    const response = await fetch(`${BASE}/freeipa`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }).catch(() => null);
    if (!response) return fail(t().adminSourceNotDone);
    if (response.ok) return reread();
    setFailure((await refusal(response)).text);
  };

  // One change at a time: a second click while a question or a request is open is dropped.
  const change = mutation.create({
    mutation: async (next: boolean) => {
      setFailure(null);
      await (next ? turnOn() : turnOff());
    },
    onError: () => setFailure(t().adminSourceNotDone),
  });

  return (
    <Section title={t().adminSourceTitle} summary={t().adminSourceSummary}>
      <Show when={state().noneLeft}>
        <Notice tone="bad" title={t().adminSourceNoneLeft}>
          {t().adminSourceNoneLeftText}
        </Notice>
      </Show>
      <Show when={state().upgradePending}>
        <Notice tone="note" icon="clock" title={t().adminSourceWait}>
          {t().adminSourceWaitText}
        </Notice>
      </Show>
      <Show when={failure()}>
        {(text) => (
          <Notice tone="bad" title={t().adminSourceNotDone}>
            {text()}
          </Notice>
        )}
      </Show>
      <Check
        switch
        label={t().adminSourceSwitch}
        description={on() ? t().adminSourceOnHint : t().adminSourceOffHint}
        checked={on()}
        disabled={change.loading() || state().upgradePending}
        onChange={(next) => void change.mutate(next)}
      />
      <Show when={state().protectedReports.length}>
        <Notice tone="warn" icon="shield-lock" title={t().adminSourceHeld({ count: state().protectedReports.length })}>
          {t().adminSourceHeldText}
        </Notice>
        <For each={state().protectedReports}>
          {(account) => (
            <Row lines={[account.displayName || account.uid, account.uid]} icon="shield-lock" href={`${PEOPLE_PATH}/${account.id}`} />
          )}
        </For>
      </Show>
    </Section>
  );
}
