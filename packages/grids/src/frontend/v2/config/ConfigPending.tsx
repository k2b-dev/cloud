import { Canvas, Empty, Pane, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import DesktopOnly from "../_frame/DesktopOnly.port";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { basesApi } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { v2Messages } from "../messages";
import type { Base, TableConfig } from "../model";
import { type ConfigTab, v2Paths } from "../paths";
import { recordsMessages } from "../records-messages";
import ConfigHead from "./ConfigHead";
import { apiFieldsStore } from "./fields-store";

/**
 * A tab of the configuration whose screen has not landed yet (Regeln in slice 7, Darstellung in slice
 * 8): the same head and tabs, and in place of the body one sentence. Only behind the `grids.v2_preview` switch.
 */
export default function ConfigPending(props: { base: Base; config: TableConfig; tab: ConfigTab; liveCursor?: string }) {
  const [base, setBase] = createSignal(props.base);
  const [config, setConfig] = createSignal(props.config);
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  return (
    <GridsV2Frame
      base={base()}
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
                    location.assign(v2Paths.base(base().id));
                    return;
                  }
                  throw new Error(read.reason);
                }
                setConfig(read.config);
                setBase(frameBase(storedBase, basesMessages.resolve([locale()]).t.tables));
              },
            }
      }
    >
      <Pane label={t().configTitle({ table: config().name })}>
        <Canvas label={t().configTitle({ table: config().name })}>
          {/* a table is set up on a computer: on the phone one sentence stands in place of the editor */}
          <DesktopOnly hint={recordsMessages.resolve([locale()]).t.configOnDesktop}>
            <div class="gv-cfg">
              <ConfigHead locale={locale()} base={base()} table={{ ...config(), fields: config().fields.length }} tab={props.tab} />
            </div>
            <Empty icon="hammer" text={t().pendingTab} />
          </DesktopOnly>
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
