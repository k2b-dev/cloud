import type {
  AppDevicesPageSchema,
  PwaDeviceView,
  ServiceAccountCredential,
  UserProfile,
  UserProvider,
  WebAuthnPasskey,
} from "@k2b/cloud/contracts";
import type { DateContext } from "@k2b/stdlib";
import { Button, Chip, Dialog, Empty, Illustration, Inline, Pane, Row, Section, Text } from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show } from "solid-js";
import type { z } from "zod";
import type { ApprovalAvailability } from "../app-approval/availability";
import DevicesSection from "../app-approval/DevicesSection";
import AccountHistory from "./AccountHistory";
import AccountWorkspace, { sideWidth, useAccountMessages } from "./AccountWorkspace";
import { useApiKeys } from "./ApiKeysSection";
import { useAppDevices } from "./AppDevicesSection";
import { canDeleteAccount, hasFreeIpaSignIn } from "./account-conditions";
import type { ActivityRow } from "./activity-labels";
import { ACCOUNT_KINDS } from "./kinds";
import { usePasskeys } from "./PasskeysSection";
import { ACCOUNT_ACTIVITY_PATH, ACCOUNT_KEYS_PATH } from "./paths";
import { type BrowsersProps, BrowsersSection, DeleteAccountSection, FreeIpaSection } from "./SignInSection";
import { useSignOutOthers } from "./SignOutOthers";
import { useSecurityMessages } from "./security-messages";

export type SecurityScreenProps = {
  view?: "security" | "keys";
  browsers: BrowsersProps;
  sshKeyCount?: number;
  disabledAppSignIn?: { noDevices: boolean };
  userId: string;
  provider: UserProvider;
  profile: UserProfile;
  freeIpaEnabled: boolean;
  passkeys: WebAuthnPasskey[];
  /** The sign-in app's devices; shown to administrators and while the app is configured. */
  devices: {
    initial: z.infer<typeof AppDevicesPageSchema> | null | undefined;
    availability: ApprovalAvailability;
    admin: boolean;
    pairing?: { userId: string; name: string; appOrigin: string };
  } | null;
  /** The phones of the mobile app, while the installation offers it. */
  phones: { devices: PwaDeviceView[]; dateConfig: DateContext; summary: string } | null;
  apiKeys: {
    keys: ServiceAccountCredential[];
    openAiBaseUrl: string | null;
    mcpEndpoint: string;
    cloudUrl: string;
    /** The person's zone: a key expires at the end of the chosen day there. */
    timeZone: string;
  };
  now: string;
  /** The newest few entries of the account's activity, their time formatted relative to the page's time. */
  recent: ActivityRow[];
  /** A FreeIPA password's end, formatted, and whether it is near; null without one. */
  password: { value: string; soon: boolean; expired?: boolean } | null;
};

const signIns = `${ACCOUNT_ACTIVITY_PATH}?kind=sign-ins`;

/** The phones of the mobile app as a section, with its dialog. */
const Phones = (props: { userId: string; phones: NonNullable<SecurityScreenProps["phones"]>; signedOut: number }) => {
  const phones = useAppDevices({
    userId: props.userId,
    initial: props.phones.devices,
    dateConfig: props.phones.dateConfig,
    summary: props.phones.summary,
  });
  // signing out everywhere else unpaired every one of them
  createEffect(on(() => props.signedOut, phones.clear, { defer: true }));
  return (
    <>
      {phones.section()}
      {phones.dialog()}
    </>
  );
};

function DisabledAppSignIn(props: { noDevices: boolean }) {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Section title={words().devices}>
        <Row
          icon="device-mobile"
          lines={[props.noDevices ? words().noDevice : words().appSignIn, words().disabled]}
          end={
            <Button variant="text" onClick={() => setOpen(true)}>
              {words().learnMore}
            </Button>
          }
        />
      </Section>
      <Dialog
        title={words().connectApp}
        open={open()}
        onOpenChange={setOpen}
        foot={<Button onClick={() => setOpen(false)}>{t().close}</Button>}
      >
        <Text>{words().disabledHelp}</Text>
      </Dialog>
    </>
  );
}

type KeyViewProps = Pick<SecurityScreenProps, "apiKeys" | "now"> & { view: "keys" };
type SignInViewProps = Omit<SecurityScreenProps, "apiKeys" | "view"> & {
  view?: "security";
  apiKeys: { keys: Pick<ServiceAccountCredential, "status" | "expiresAt">[]; timeZone: string };
};

/** The URL selects the screen on the server. Only the visible screen handles its return from sign-in. */
export default function SecurityScreen(props: SecurityScreenProps | SignInViewProps | KeyViewProps) {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  if (props.view === "keys") {
    const keys = useApiKeys({
      initialKeys: props.apiKeys.keys,
      openAiBaseUrl: props.apiKeys.openAiBaseUrl,
      now: props.now,
      timeZone: props.apiKeys.timeZone,
      connect: { mcpEndpoint: props.apiKeys.mcpEndpoint, cloudUrl: props.apiKeys.cloudUrl },
    });
    const create = () => (keys.list().length ? { label: t().createKey, icon: "plus", onClick: keys.create } : undefined);
    return (
      <AccountWorkspace
        place="keys"
        primary={create()}
        actions={
          <Show when={create()}>
            {(action) => (
              <Button variant="primary" icon="plus" floats onClick={keys.create}>
                {action().label}
              </Button>
            )}
          </Show>
        }
      >
        <Pane.Split>
          <Pane label={t().apiKeys}>{keys.section()}</Pane>
          <Pane side label={words().keyUse} width={sideWidth}>
            <Section title={words().keyUse}>
              <Text>
                {words().apiDocs}
                {props.apiKeys.openAiBaseUrl ? ` ${words().modelsHint}` : ""}
              </Text>
              <Inline>
                <Button variant="text" icon="plug-connected" onClick={keys.connect}>
                  {t().connectTool}
                </Button>
              </Inline>
            </Section>
            <Section title={words().keepSafe}>
              <Text>{words().storageHint}</Text>
            </Section>
          </Pane>
        </Pane.Split>
        {keys.dialogs()}
      </AccountWorkspace>
    );
  }
  const passkeys = usePasskeys({ initialPasskeys: props.passkeys, now: props.now, timeZone: props.apiKeys.timeZone });
  /** How often the other sign-ins ended while this page was open. */
  const [signedOut, setSignedOut] = createSignal(0);
  const signOutOthers = useSignOutOthers({ onSignedOut: () => setSignedOut((times) => times + 1) });
  const now = Date.parse(props.now);
  const active = props.apiKeys.keys.filter((key) => key.status === "active" && (!key.expiresAt || Date.parse(key.expiresAt) > now));
  const expiring = active.some((key) => key.expiresAt && Date.parse(key.expiresAt) - now < 30 * 86_400_000);
  return (
    <AccountWorkspace
      place="security"
      primary={{ label: t().addPasskey, icon: "plus", onClick: passkeys.add }}
      actions={
        <Button variant="primary" icon="plus" floats onClick={passkeys.add}>
          {t().addPasskey}
        </Button>
      }
    >
      <Pane.Split>
        <Pane label={t().securityAndDevices}>
          <BrowsersSection userId={props.userId} browsers={props.browsers} signOutOthers={signOutOthers} />
          {passkeys.section()}
          <Show when={props.devices}>{(devices) => <DevicesSection {...devices()} />}</Show>
          <Show when={props.disabledAppSignIn}>{(disabled) => <DisabledAppSignIn noDevices={disabled().noDevices} />}</Show>
          <Show when={props.phones}>{(phones) => <Phones userId={props.userId} phones={phones()} signedOut={signedOut()} />}</Show>
          <Show when={hasFreeIpaSignIn(props, props.freeIpaEnabled)}>
            <FreeIpaSection password={props.password} sshKeyCount={props.sshKeyCount ?? 0} signOutOthers={signOutOthers} />
          </Show>
          <Section title={words().tools}>
            <Row
              mark={ACCOUNT_KINDS.apiKey}
              lines={[t().apiKeys, active.length ? words().activeCount({ count: active.length }) : words().scripts]}
              href={ACCOUNT_KEYS_PATH}
              end={expiring ? <Chip status="warn">{t().expiresSoon}</Chip> : undefined}
            />
          </Section>
        </Pane>
        <Pane side label={words().recent} width={sideWidth}>
          <Show when={canDeleteAccount(props)}>
            <DeleteAccountSection />
          </Show>
          <Section title={words().recent} actions={[{ label: words().all, href: signIns }]}>
            <Show when={props.recent.length > 0} fallback={<Empty illustration={<Illustration name="done" />} text={words().noSignIns} />}>
              <AccountHistory rows={props.recent} label={words().recent} href={(id) => `${signIns}&entry=${encodeURIComponent(id)}`} />
            </Show>
          </Section>
          <Section title={words().unknown}>
            <Text>{words().reviewHint}</Text>
            <Inline>
              <Button icon="history" variant="text" href={signIns}>
                {words().review}
              </Button>
            </Inline>
          </Section>
        </Pane>
      </Pane.Split>
      {passkeys.dialog()}
      {signOutOthers.dialog()}
    </AccountWorkspace>
  );
}
