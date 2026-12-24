import { swapPage } from "@k2b/ssr/nav";
import { Canvas, Empty, Illustration, Pane, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { type BaseLink, basesApi } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { v2Messages } from "../messages";
import type { Base, TableConfig } from "../model";
import { type ConfigTab, v2Paths } from "../paths";
import ConfigHead from "./ConfigHead";
import { apiFieldsStore } from "./fields-store";
import { configOnPhone } from "./wide-note";

/**
 * A tab of the configuration whose screen has not landed yet (Darstellung, slice 8): the same head and tabs, and in
 * place of the body one sentence.
 */
export default function ConfigPending(props: {
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  config: TableConfig;
  tab: ConfigTab;
  liveCursor?: string;
}) {
  const [base, setBase] = createSignal(props.base);
  const [config, setConfig] = createSignal(props.config);
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  return (
    <GridsV2Frame
      base={base()}
      bases={props.bases}
      current={config().id}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              schemaChanges: true,
              refresh: async (signal) => {
                const [read, storedBase] = await Promise.all([
                  apiFieldsStore(base().id, config().id, t, locale).read(signal),
                  basesApi.read(base().id, { failed: t().changeFailed, needsManage: t().fieldsNeedManage }, { signal }),
                ]);
                if (!read.ok) {
                  if (read.missing) {
                    void swapPage(v2Paths.base(base().id));
                    return;
                  }
                  throw new Error(read.reason);
                }
                setConfig(read.config);
                setBase(frameBase(storedBase, basesMessages.resolve([locale()]).t.tables, base().code));
              },
            }
      }
    >
      {/* a table is set up on a computer: on the phone one sentence stands in place of the editor */}
      <Pane label={t().configTitle({ table: config().name })} wideOnly={configOnPhone(locale(), base().id, config().id)}>
        <Canvas label={t().configTitle({ table: config().name })}>
          <div class="gv-cfg">
            <ConfigHead locale={locale()} base={base()} table={{ ...config(), fields: config().fields.length }} tab={props.tab} />
          </div>
          <Empty illustration={<Illustration name="welcome" />} text={t().pendingTab} />
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
