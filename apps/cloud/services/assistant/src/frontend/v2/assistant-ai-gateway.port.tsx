import { accountLastUsed, createAccessEditor } from "@k2b/cloud/access/v2";
import type { AiPeopleModels } from "@k2b/cloud/ai";
import { aiModelClassLabel } from "@k2b/cloud/ai/ui";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Empty, Facts, Failed, Illustration, type Settings } from "@k2b/ui/v2";
import { createMemo, createSignal, onMount, Show, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import { AssistantApiError, assistantApi } from "../../api/client";
import { useAssistantText } from "../ui-copy";
import { Section } from "./assistant-prefs-tabs.port";

/**
 * The tab "AI gateway" of Gustav's settings: where other programs use the person's AI models, and which of the person's
 * service accounts may. The access editor of Cloud holds the list, and its changes wait for the page's Save.
 */

/** Where a program connects, and the models it may name there. Present only while the operator offers the gateway. */
export type AiGatewayAddress = { baseUrl: string } & Pick<AiPeopleModels, "classes" | "options">;
/** One service account in the gateway of the person. */
export type AiGatewayAccount = Awaited<ReturnType<typeof assistantApi.listGatewayAccess>>[number];

/** `null` while the gateway is off. */
export const loadAiGatewayAddress = async (): Promise<AiGatewayAddress | null> => {
  const status = await assistantApi.getAiStatus();
  if (!status) throw new Error("AI gateway unavailable");
  if (!status.openaiApi.enabled) return null;
  return { baseUrl: `${globalThis.location.origin}/api/ai/openai/v1`, classes: status.classes, options: status.options };
};

export function AiGatewayTab(props: {
  address: AiGatewayAddress;
  /** The accounts as the server read them for this page, once; without them the tab reads them. */
  takeAccounts: () => AiGatewayAccount[] | undefined;
  timeZone: string;
  /** When the server rendered the page: the first picture counts "today" from there, in the browser too. */
  renderedAt: string;
  settings: Settings;
}) {
  const text = useAssistantText();
  const locale = useLocale();
  // Somebody can switch the gateway off while the page is open. Each read of the accounts asks for that too.
  const [address, setAddress] = createSignal<AiGatewayAddress | null>(props.address);
  const [now, setNow] = createSignal<Date | undefined>(new Date(props.renderedAt));
  onMount(() => setNow(undefined));

  const lastUsed = new Map<string, string | null | undefined>();
  const known = (accounts: AiGatewayAccount[]) => {
    for (const account of accounts) lastUsed.set(account.id, account.lastUsedAt);
    return accounts;
  };
  /** The server says in the person's language why it refuses. Everything else gets these words. */
  const orSay = async <T,>(answer: Promise<T>, words: string): Promise<T> => {
    try {
      return await answer;
    } catch (error) {
      throw error instanceof AssistantApiError && error.code ? error : new Error(words);
    }
  };
  const rendered = props.takeAccounts();
  let read = rendered !== undefined;
  const [attempt, readAgain] = createSignal(0);
  const check = mutation.create<AiGatewayAddress | null, void>({
    mutation: loadAiGatewayAddress,
    onSuccess: (current) => {
      setAddress(current);
      // An editor that never got its list has no open changes. It starts again with the gateway.
      if (current && !read) readAgain((count) => count + 1);
    },
  });
  const accountsEditor = () =>
    createAccessEditor(
      {
        ownAccounts: "only",
        allowedLevels: [{ level: "read", label: text("Access") }],
        allowAuthenticated: false,
        resourceName: text("your AI models"),
        initialEntries: rendered && known(rendered),
        loadEntries: async (signal) => {
          const [current, accounts] = await orSay(
            Promise.all([loadAiGatewayAddress(), assistantApi.listGatewayAccess(signal)]),
            text("The AI gateway could not be read."),
          );
          if (!signal.aborted) setAddress(current);
          // Save reads the accounts first, so nothing is saved into a gateway that is off.
          if (!current) throw new Error(text("The AI gateway is switched off."));
          read = true;
          return known(accounts);
        },
        entryDetail: (entry) => {
          const when = lastUsed.get(entry.id);
          return when === undefined ? undefined : accountLastUsed(when, { locale: locale(), timeZone: props.timeZone, now: now() });
        },
        grantAccess: async (principal) => {
          if (principal.type !== "service_account") throw new Error(text("The service account could not be added."));
          const added = await orSay(
            assistantApi.grantGatewayAccess(principal.serviceAccountId),
            text("The service account could not be added."),
          );
          return known([added])[0]!;
        },
        // There is one level, so nobody can change it.
        updateAccess: async () => {},
        revokeAccess: (accessId) => orSay(assistantApi.revokeGatewayAccess(accessId), text("The service account could not be removed.")),
      },
      props.settings,
    );
  // Made once, so open changes are still there when the gateway is back.
  const Accounts = createMemo(() => {
    attempt();
    return untrack(accountsEditor);
  });
  const models = (current: AiGatewayAddress) => [
    ...current.classes
      .filter((entry) => entry.unavailable?.code !== "access_revoked")
      .map((entry) => ({ label: aiModelClassLabel(locale(), entry.class), id: `cloud/${entry.class}` })),
    ...current.options,
  ];
  return (
    <div class="gs" data-port="">
      <Show
        when={address()}
        fallback={
          <Show
            when={!check.error()}
            fallback={<Failed text={text("The AI gateway could not be read.")} onRetry={() => void check.mutate()} />}
          >
            <Empty
              illustration={<Illustration name="lock" />}
              text={text("The AI gateway is switched off.")}
              inlineAction={{ label: text("Check again"), busy: check.loading(), onClick: () => void check.mutate() }}
            />
          </Show>
        }
      >
        {(current) => (
          <>
            <Section
              id="gs-connection"
              title={text("Connection")}
              description={text("Other programs use your AI models here, for example a dictation app.")}
              wide
            >
              <Facts
                lines
                items={[
                  { label: text("Address"), value: current().baseUrl, mono: true, copy: current().baseUrl },
                  ...models(current()).map(({ label, id }) => ({ label, value: id, mono: true, copy: id })),
                ]}
              />
              <Show when={models(current()).length === 0}>
                <Empty
                  illustration={<Illustration name="lock" />}
                  text={text("An administrator has to give you access to an AI model first.")}
                />
              </Show>
            </Section>
            <Section
              id="gs-gateway-access"
              title={text("Access")}
              description={text("These service accounts use your models. The costs count toward your limit.")}
              note={text("A key that may do everything you may do can use the address too.")}
              wide
            >
              <Dynamic component={Accounts()} />
            </Section>
          </>
        )}
      </Show>
    </div>
  );
}
