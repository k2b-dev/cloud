import type { PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { AccessEntry } from "@k2b/cloud/contracts";
import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import CodeProject from "@k2b/cloud/ssr/code-project";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Canvas, Pane, useLocale } from "@k2b/ui/v2";
import GridsV2Frame, { AUTOMATIONS } from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { editBaseAccess } from "../bases/base-access";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import type { BaseCode } from "../model";
import { v2Paths } from "../paths";
import { codeMessages } from "./messages";

export type AutomationsProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  /** The base's Code as `loadCodePage` read it. */
  code: CodePageData;
  /** The sidebar's Code of the base (`startBaseCode`); absent when the person does not see it. */
  nav?: BaseCode;
  /** Who manages the base, while the Code's account has no Edit on it: the stored grants and the proposal. */
  grant: { entries: AccessEntry[]; pending: PendingAccessEntry[] } | null;
};

/**
 * A base's Code in Grids v2, "Automationen" in the sidebar (mockup cloud-dev/code-ueberall v4, Grids): the shared Code
 * page of `@k2b/cloud` in the base's frame. Before the base has Code it says what Code brings a base and offers
 * three requests for Gustav. While the Code's account lacks Edit on the base, the head says so and "Zugriff geben"
 * opens the base's access dialog with that grant proposed; Save writes it, and the page reads its state again.
 */
export default function Automations(props: AutomationsProps) {
  const locale = useLocale();
  const t = () => codeMessages.resolve([locale()]).t;
  const label = () => t().codeOf({ base: props.base.name });
  const giveAccess = async (grant: NonNullable<AutomationsProps["grant"]>) => {
    const wrote = await editBaseAccess({
      base: { id: props.base.id, name: props.base.name },
      entries: grant.entries,
      pending: grant.pending,
      words: { failed: t().accessFailed, needsManage: t().needsManage },
    });
    if (wrote) await refreshCurrentPath();
  };
  const notice = () => {
    const grant = props.grant;
    const account = grant?.pending[0];
    if (!grant || !account) return undefined;
    return {
      tone: "bad" as const,
      icon: "alert-triangle",
      text: t().noGrant({ account: account.display.displayName, base: props.base.name }),
      action: { label: t().giveAccess, onClick: () => void giveAccess(grant) },
    };
  };
  return (
    <GridsV2Frame
      base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables, props.nav)}
      bases={props.bases}
      current={AUTOMATIONS}
    >
      {/* On the phone the sidebar is out of sight: the way back to the base stands above the Code's own head. */}
      <Pane label={label()} back={{ label: props.base.name, href: v2Paths.base(props.base.id) }} ownHead>
        <Canvas label={label()} height="fill">
          <CodeProject
            data={props.code}
            notice={notice()}
            empty={{ text: t().emptyText, suggestions: [t().suggestion1, t().suggestion2, t().suggestion3] }}
          />
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
