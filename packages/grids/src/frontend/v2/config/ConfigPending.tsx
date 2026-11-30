import { Canvas, Empty, Pane, useLocale } from "@k2b/ui/v2";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { v2Messages } from "../messages";
import type { Base, TableConfig } from "../model";
import type { ConfigTab } from "../paths";
import ConfigHead from "./ConfigHead";

/**
 * A tab of the configuration whose screen has not landed yet (Regeln in slice 7, Darstellung and Formular in slice
 * 8): the same head and tabs, and in place of the body one sentence. Only behind the `grids.v2_preview` switch.
 */
export default function ConfigPending(props: { base: Base; config: TableConfig; tab: ConfigTab }) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  return (
    <GridsV2Frame base={props.base} current={props.config.id}>
      <Pane label={t().configTitle({ table: props.config.name })}>
        <Canvas label={t().configTitle({ table: props.config.name })}>
          <div class="gv-cfg">
            <ConfigHead
              locale={locale()}
              base={props.base}
              table={{ ...props.config, fields: props.config.fields.length }}
              tab={props.tab}
            />
          </div>
        </Canvas>
        <Empty icon="hammer" text={t().pendingTab} />
      </Pane>
    </GridsV2Frame>
  );
}
