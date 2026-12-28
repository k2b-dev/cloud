import type { ServiceAccountStatus } from "@k2b/cloud/contracts";
import { Canvas, Facts, Mark, Pane, Section, Workspace } from "@k2b/ui/v2";
import AccountsNav from "../../AccountsNav";
import { useAccountsMessages } from "../../messages";
import ApiKeysSection from "../../service-accounts/ApiKeysSection";
import type { KeyPage } from "../../service-accounts/account-keys";
import { useUserRecordMessages } from "./messages";
import { PortState, RecordPortHead } from "./record-port";

/**
 * Where an app's own account (`cloud.app`) has its rotating keys managed: the app's keys in Verwaltung › Apps. Revoking
 * one switches the whole app off, so the record shows them read-only and leads there.
 */
const appKeysHref = (account: ResourceAccountView): string | undefined =>
  account.resourceType === "cloud.app" && account.appId
    ? `/admin/apps?${new URLSearchParams({ app: account.appId, view: "keys" })}`
    : undefined;

/** An API key account of an app's resource (a `resource_bound` service account), as the record shows it. */
export type ResourceAccountView = {
  id: string;
  name: string;
  status: ServiceAccountStatus;
  appId: string | null;
  resourceType: string | null;
  resourceId: string | null;
};

type Props = {
  account: ResourceAccountView;
  /** The first page of the account's API keys, as `firstKeyPage` read it; null when it could not be read. */
  keys: KeyPage | null;
  modelsAvailable: boolean;
  timeZone: string;
  pendingRequests: number;
};

/**
 * The API key kind of the account record: an app's resource holds keys under its own account. The head names the
 * account with its app and resource; the record shows only its keys, the one thing an administrator does here.
 */
export default function ResourceScreen(props: Props) {
  const r = useUserRecordMessages();
  const t = useAccountsMessages();
  const active = () => props.account.status === "active";
  const status = () => ({ active: t().active, disabled: t().agentDisabled, waiting: r().waiting })[props.account.status];
  return (
    <Workspace sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} />}>
      <Pane label={r().resourceKind} scrollKey="accounts-resource-record">
        {/* the head, ported from the mockup (accounts-v2-mockup v4, screen 1), as on every account record */}
        <Canvas label={props.account.name}>
          <RecordPortHead
            face={<Mark icon="key" color="#0d9488" />}
            name={props.account.name}
            meta={r().resourceKind}
            facts={[
              { label: t().status, value: <PortState tone={active() ? "ok" : "warn"}>{status()}</PortState> },
              { label: r().app, value: props.account.appId ?? "–" },
              { label: r().resourceType, value: props.account.resourceType ?? "–" },
            ]}
          />
        </Canvas>
        <Pane.Split>
          <Pane label={r().resourceKind} scrollKey="accounts-resource-record">
            <ApiKeysSection
              account={{
                kind: "resource",
                id: props.account.id,
                name: props.account.name,
                active: active(),
                waiting: props.account.status === "waiting",
                managedAt: appKeysHref(props.account),
              }}
              first={props.keys}
              modelsAvailable={props.modelsAvailable}
              timeZone={props.timeZone}
            />
          </Pane>
          <Pane side label={r().details} width={{ min: 280, default: 340 }}>
            <Section icon="apps" title={r().resourceOf}>
              <Facts
                items={[
                  { label: r().app, value: props.account.appId ?? "–", mono: Boolean(props.account.appId) },
                  { label: r().resourceType, value: props.account.resourceType ?? "–" },
                  {
                    label: r().resource,
                    value: props.account.resourceId ?? "–",
                    mono: Boolean(props.account.resourceId),
                    copy: props.account.resourceId ?? undefined,
                  },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}
