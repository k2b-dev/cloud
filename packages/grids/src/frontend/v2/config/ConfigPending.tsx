import { Empty, useLocale } from "@k2b/ui/v2";
import { v2Messages } from "../messages";
import type { Base, TableConfig } from "../model";
import type { ConfigTab } from "../paths";
import ConfigFrame from "./ConfigFrame";

/**
 * A tab of the configuration whose screen has not landed yet (Regeln in slice 7, Darstellung and Formular in slice
 * 8): the same head and tabs, and in place of the body one sentence. Only behind the `grids.v2_preview` switch.
 */
export default function ConfigPending(props: { base: Base; config: TableConfig; tab: ConfigTab }) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  return (
    <ConfigFrame
      base={props.base}
      table={{ ...props.config, fields: props.config.fields.length }}
      tab={props.tab}
      after={<Empty icon="hammer" text={t().pendingTab} />}
    >
      {null}
    </ConfigFrame>
  );
}
