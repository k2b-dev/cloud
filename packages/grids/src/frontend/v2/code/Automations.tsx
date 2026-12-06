import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import CodeProject, { type CodeProjectAccess } from "@k2b/cloud/ssr/code-project";
import { Canvas, Notice, Pane, useLocale } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import GridsV2Frame, { AUTOMATIONS } from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { basesApi } from "../bases/api";
import { editBaseAccess } from "../bases/base-access";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import type { BaseCode } from "../model";
import { v2Paths } from "../paths";
import { baseLevelFor } from "./access";
import { codeMessages } from "./messages";

export type AutomationsProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  /** The base's Code as `loadCodePage` read it. */
  code: CodePageData;
  /** The sidebar's Code of the base (`startBaseCode`); absent when the person does not see it. */
  nav?: BaseCode;
  templateCode?: boolean;
};

/**
 * A base's Code in Grids v2, "Automationen" in the sidebar (mockup cloud-dev/code-ueberall v4, Grids): the shared Code
 * page of `@k2b/cloud` in the base's frame. Before the base has Code it says what Code brings a base and offers three
 * requests for Gustav. When a run was refused at a base, Rights offers "Zugriff geben": the base's access dialog with
 * the Code's account proposed at the level the refused operation needs; only Save writes.
 */
export default function Automations(props: AutomationsProps) {
  const locale = useLocale();
  const t = () => codeMessages.resolve([locale()]).t;
  const label = () => t().codeOf({ base: props.base.name });
  const ownerReference = () => {
    const duplicate = props.bases.some((base) => base.id !== props.base.id && base.name.toLowerCase() === props.base.name.toLowerCase());
    // Keep Unicode spelling: JavaScript and database case mappings can differ.
    return `grids/${duplicate ? props.base.id : props.base.name.replace(/[A-Z]/g, (letter) => letter.toLowerCase())}`;
  };
  const [installing, setInstalling] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const install = async () => {
    if (installing()) return;
    setInstalling(true);
    setFailed(false);
    try {
      await basesApi.installTemplateCode(props.base.id);
      location.reload();
    } catch {
      setFailed(true);
    } finally {
      setInstalling(false);
    }
  };
  const access: CodeProjectAccess = {
    types: ["grids.v2_base"],
    open: ({ target, operation, account }) =>
      editBaseAccess({
        // the refused base is this one or another the Code calls; the switcher names every base the person sees
        base: { id: target.id, name: props.bases.find((base) => base.id === target.id)?.name ?? target.id },
        pending: [{ ...account, permission: baseLevelFor(operation) }],
        words: { failed: t().accessFailed, needsManage: t().needsManage },
      }),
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
            access={access}
            empty={{
              text: t().emptyText,
              suggestions: [t().suggestion1, t().suggestion2, t().suggestion3],
              ownerReference: ownerReference(),
            }}
            footer={
              <Show when={props.templateCode}>
                <Notice
                  inset
                  tone={failed() ? "bad" : "warn"}
                  title={t().templatePending}
                  primary={{ label: t().installTemplate, busy: installing(), onClick: () => void install() }}
                >
                  {failed() ? t().templateFailed : t().templateHint}
                </Notice>
              </Show>
            }
          />
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
