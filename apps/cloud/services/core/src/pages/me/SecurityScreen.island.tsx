import type { AppDevicesPageSchema, PwaDeviceView, UserProfile, UserProvider, WebAuthnPasskey } from "@k2b/cloud/contracts";
import { PERSON_SERVICE_ACCOUNTS_PAGE } from "@k2b/cloud/contracts";
import type { DateContext } from "@k2b/stdlib";
import { Button, Chip, Dialog, Empty, Illustration, Inline, Pane, Row, Section, Text } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type { z } from "zod";
import type { ApprovalAvailability } from "../app-approval/availability";
import DevicesSection from "../app-approval/DevicesSection";
import AccountHistory from "./AccountHistory";
import AccountWorkspace, { sideWidth, useAccountMessages } from "./AccountWorkspace";
import { useAppDevices } from "./AppDevicesSection";
import type { AccountUserView } from "./account-view";
import type { ActivityRow } from "./activity-labels";
import { useConnectSetup } from "./connect-setup";
import { ACCOUNT_KINDS } from "./kinds";
import { usePasskeys } from "./PasskeysSection";
import { ACCOUNT_ACTIVITY_PATH } from "./paths";
import SignInSection, { type CurrentBrowser, FreeIpaSection } from "./SignInSection";
import { useSecurityMessages } from "./security-messages";

export type SecurityScreenProps = {
  user: AccountUserView;
  browser?: CurrentBrowser;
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
  /** The person's service accounts: how many, and whether a key of one ends soon. */
  serviceAccounts: { count: number; expiring: boolean };
  /** Where the command line and agents reach this Cloud. */
  connect: { mcpEndpoint: string; cloudUrl: string };
  timeZone: string;
  now: string;
  /** The newest few entries of the account's activity, their time formatted relative to the page's time. */
  recent: ActivityRow[];
  /** A FreeIPA password's end, formatted, and whether it is near; null without one. */
  password: { value: string; soon: boolean; expired?: boolean } | null;
};

const signIns = `${ACCOUNT_ACTIVITY_PATH}?kind=sign-ins`;

/** The phones of the mobile app as a section, with its dialog. */
const Phones = (props: { userId: string; phones: NonNullable<SecurityScreenProps["phones"]> }) => {
  const phones = useAppDevices({
    userId: props.userId,
    initial: props.phones.devices,
    dateConfig: props.phones.dateConfig,
    summary: props.phones.summary,
  });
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

export default function SecurityScreen(props: SecurityScreenProps) {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const passkeys = usePasskeys({ initialPasskeys: props.passkeys, now: props.now, timeZone: props.timeZone });
  const connect = useConnectSetup(props.connect);
  return (
    <AccountWorkspace
      user={props.user}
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
          {passkeys.section()}
          <Show when={props.devices}>{(devices) => <DevicesSection {...devices()} />}</Show>
          <Show when={props.disabledAppSignIn}>{(disabled) => <DisabledAppSignIn noDevices={disabled().noDevices} />}</Show>
          <Show when={props.phones}>{(phones) => <Phones userId={props.userId} phones={phones()} />}</Show>
          <FreeIpaSection
            enabled={props.provider === "ipa" && props.freeIpaEnabled}
            password={props.password}
            sshKeyCount={props.sshKeyCount ?? 0}
          />
          <Section title={words().tools} actions={[{ label: t().connectTool, onClick: connect.open }]}>
            <Row
              mark={ACCOUNT_KINDS.serviceAccount}
              lines={[
                t().serviceAccounts,
                props.serviceAccounts.count ? words().accountCount({ count: props.serviceAccounts.count }) : words().scripts,
              ]}
              href={PERSON_SERVICE_ACCOUNTS_PAGE}
              end={props.serviceAccounts.expiring ? <Chip status="warn">{words().keyExpiresSoon}</Chip> : undefined}
            />
          </Section>
        </Pane>
        <Pane side label={words().session} width={sideWidth}>
          <SignInSection userId={props.userId} profile={props.profile} browser={props.browser} />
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
      {connect.dialog()}
    </AccountWorkspace>
  );
}
