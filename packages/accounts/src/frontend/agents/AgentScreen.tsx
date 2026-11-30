import { useLocale } from "@k2b/ui";
import { Avatar, Canvas, Facts, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import AccountsNav from "../AccountsNav";
import { useAccountsMessages } from "../messages";
import ApiKeysSection from "../service-accounts/ApiKeysSection";
import type { KeyPage } from "../service-accounts/account-keys";
import DirectoryAccessSection, { type DirectoryPage } from "../service-accounts/DirectoryAccessSection";
import { directoryMessages } from "../service-accounts/directory-messages";
import { PortState, RecordPortHead } from "../users/detail/record-port";
import { useAgentPictureChange } from "./agent-picture";
import { useAgentMessages } from "./messages";

export type AgentView = {
  id: string;
  name: string;
  active: boolean;
  /** The address of the agent's picture, its photo or its robot. */
  image: string | undefined;
  created: string;
  createdBy: { name: string; href: string; image?: string } | null;
};

type Props = {
  agent: AgentView;
  /** The first page of the agent's API keys, as `firstKeyPage` read it; null when it could not be read. */
  keys: KeyPage | null;
  /** The first page of its directory access; undefined when it could not be read, the section then loads it. */
  directory: DirectoryPage | undefined;
  modelsAvailable: boolean;
  timeZone: string;
  /** What the address opens in the key section (`?key=`): a key's id, or `new` for a new key. */
  openKey?: string;
  pendingRequests: number;
};

/**
 * The agent kind of the account record: the agent's name, picture and state in the head; its key figures; its API
 * keys and its directory access as the sections every service account shows (lane C); beside them who created it and
 * what a key reaches. Keys open, are created and revoked inside their section.
 */
export default function AgentScreen(props: Props) {
  const t = useAgentMessages();
  const accounts = useAccountsMessages();
  const locale = useLocale();
  const changePicture = useAgentPictureChange(() => props.agent);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const status = () => (props.agent.active ? t().active : t().disabled);

  return (
    <Workspace sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} />}>
      <Pane label={t().agent} scrollKey="accounts-agent-record">
        {/* the head, ported from the mockup (accounts-v2-mockup v4, screen 1), as on every account record */}
        <Canvas label={props.agent.name}>
          <RecordPortHead
            face={<Avatar name={props.agent.name} image={props.agent.image} decorative />}
            name={props.agent.name}
            meta={t().agent}
            facts={[
              { label: t().status, value: <PortState tone={props.agent.active ? "ok" : "warn"}>{status()}</PortState> },
              { label: t().created, value: props.agent.created },
              { label: t().keys, value: props.keys ? number(props.keys.total) : <small>{t().keysFailed}</small> },
              { label: directoryMessages.resolve([locale()]).t.title, value: props.directory ? number(props.directory.total) : "–" },
              { label: t().createdBy, value: props.agent.createdBy?.name ?? "–" },
            ]}
            problem={props.agent.active ? undefined : { tone: "warn", text: t().agentDisabledNotice }}
          />
        </Canvas>
        <Pane.Split>
          <Pane label={t().keys}>
            <ApiKeysSection
              account={{ kind: "agent", id: props.agent.id, name: props.agent.name, active: props.agent.active }}
              first={props.keys}
              modelsAvailable={props.modelsAvailable}
              timeZone={props.timeZone}
              open={props.openKey}
            />
            <DirectoryAccessSection account={{ id: props.agent.id, name: props.agent.name }} initial={props.directory} />
          </Pane>
          <Pane side label={t().details} width={{ min: 300, default: 380 }}>
            <Section
              title={t().agent}
              actions={[{ label: accounts().agentChangePicture, icon: "photo", onClick: () => void changePicture() }]}
            >
              <Facts
                items={[
                  { label: t().created, value: props.agent.created },
                  {
                    label: t().createdBy,
                    value: props.agent.createdBy ? <Text href={props.agent.createdBy.href}>{props.agent.createdBy.name}</Text> : "–",
                  },
                ]}
              />
            </Section>
            {/* what a key can do, in the words of its access; a key lives only as long as its agent is active */}
            <Section title={t().reachTitle} summary={t().reachWhileActive}>
              <Facts
                items={[
                  { label: t().fullAccess, value: t().reachFull },
                  ...(props.modelsAvailable ? [{ label: t().modelsOnly, value: t().reachModels }] : []),
                  { label: t().legacyLimited, value: t().reachLegacy },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}
