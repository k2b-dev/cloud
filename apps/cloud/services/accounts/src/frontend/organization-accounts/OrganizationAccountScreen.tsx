import { useLocale } from "@k2b/ui";
import { Avatar, Canvas, Facts, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import AccountsNav from "../AccountsNav";
import { useAccountsMessages } from "../messages";
import ApiKeysSection from "../service-accounts/ApiKeysSection";
import type { KeyPage } from "../service-accounts/account-keys";
import { useAccountSwitch } from "../service-accounts/account-switch";
import DirectoryAccessSection, { type DirectoryPage } from "../service-accounts/DirectoryAccessSection";
import { directoryMessages } from "../service-accounts/directory-messages";
import { useApiKeyMessages } from "../service-accounts/messages";
import { PortState, RecordPortHead } from "../users/detail/record-port";
import { useAccountPictureChange } from "./account-picture";
import { useOrganizationAccountMessages } from "./messages";

export type OrganizationAccountView = {
  id: string;
  name: string;
  active: boolean;
  /** The address of the account's picture, its photo or its robot. */
  image: string | undefined;
  created: string;
  createdBy: { name: string; href: string; image?: string } | null;
};

type Props = {
  account: OrganizationAccountView;
  /** The first page of the account's API keys, as `firstKeyPage` read it; null when it could not be read. */
  keys: KeyPage | null;
  /** The first page of its directory access; undefined when it could not be read, the section then loads it. */
  directory: DirectoryPage | undefined;
  timeZone: string;
  /** What the address opens in the key section (`?key=`): a key's id, or `new` for a new key. */
  openKey?: string;
  pendingRequests: number;
};

/**
 * The record of a service account that the organization owns: its name, picture and state in the head; its key figures;
 * its API keys and its directory access; beside them who created it, the switch for the whole account, and what a key
 * reaches. Keys open, are created and revoked inside their section.
 */
export default function OrganizationAccountScreen(props: Props) {
  const t = useOrganizationAccountMessages();
  const accounts = useAccountsMessages();
  const locale = useLocale();
  const words = useApiKeyMessages();
  const switchDeed = useAccountSwitch();
  const changePicture = useAccountPictureChange(() => props.account);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const status = () => (props.account.active ? t().active : t().disabled);

  return (
    <Workspace sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} />}>
      <Pane label={t().kind} scrollKey="accounts-organization-account">
        {/* the head, ported from the mockup (accounts-v2-mockup v4, screen 1), as on every account record */}
        <Canvas label={props.account.name}>
          <RecordPortHead
            face={<Avatar name={props.account.name} image={props.account.image} decorative />}
            name={props.account.name}
            meta={t().kind}
            facts={[
              { label: t().status, value: <PortState tone={props.account.active ? "ok" : "warn"}>{status()}</PortState> },
              { label: t().created, value: props.account.created },
              { label: t().keys, value: props.keys ? number(props.keys.total) : <small>{t().keysFailed}</small> },
              { label: directoryMessages.resolve([locale()]).t.title, value: props.directory ? number(props.directory.total) : "–" },
              { label: t().createdBy, value: props.account.createdBy?.name ?? "–" },
            ]}
            problem={props.account.active ? undefined : { tone: "warn", text: t().disabledNotice }}
          />
        </Canvas>
        <Pane.Split>
          <Pane label={t().keys}>
            <ApiKeysSection
              account={{ kind: "organization", id: props.account.id, name: props.account.name, active: props.account.active }}
              first={props.keys}
              timeZone={props.timeZone}
              open={props.openKey}
            />
            <DirectoryAccessSection account={{ id: props.account.id, name: props.account.name }} initial={props.directory} />
          </Pane>
          {/* wide enough for the title beside both actions */}
          <Pane side label={t().details} width={{ min: 300, default: 400 }}>
            <Section
              title={t().details}
              actions={[
                { label: accounts().accountChangePicture, icon: "photo", onClick: () => void changePicture() },
                switchDeed({ id: props.account.id, name: props.account.name, status: props.account.active ? "active" : "disabled" }),
              ]}
            >
              <Facts
                items={[
                  { label: words().belongsTo, value: words().organization },
                  { label: t().created, value: props.account.created },
                  {
                    label: t().createdBy,
                    value: props.account.createdBy ? <Text href={props.account.createdBy.href}>{props.account.createdBy.name}</Text> : "–",
                  },
                ]}
              />
            </Section>
            {/* what a key can do; a key lives only as long as its account is active */}
            <Section title={t().reachTitle} summary={t().reachWhileActive}>
              <Text>{t().reach}</Text>
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}
