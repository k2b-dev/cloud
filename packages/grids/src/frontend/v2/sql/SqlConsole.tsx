import { openPanel } from "@k2b/cloud/browser/panel";
import { Canvas, type MenuEntry, Pane, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import GridsV2Frame, { SQL } from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import type { BaseCode } from "../model";
import { sqlMessages } from "./messages";
import type { SqlConsoleData } from "./model";
import SqlWorkspace, { type Side } from "./SqlConsole.port";

export type SqlConsoleProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  data: SqlConsoleData;
  /** The base's Code for the sidebar (`startBaseCode`); absent when the person does not see it. */
  code?: BaseCode;
};

/**
 * A base's SQL console: the base's frame with the console's drawing in its Canvas (`SqlConsole.port.tsx`). On the
 * phone the bar's one "…" opens the tables, the saved queries and the runs; the assistant waits in the menu beside
 * "Ausführen", as on a desktop.
 */
export default function SqlConsole(props: SqlConsoleProps) {
  const locale = useLocale();
  const t = () => sqlMessages.resolve([locale()]).t;
  const [sidebar, setSidebar] = createSignal(280);
  const [phoneSide, setPhoneSide] = createSignal<Side | null>(null);
  const ask = () => {
    const assistant = props.data.assistant;
    if (assistant) openPanel(assistant.provider);
  };
  const phoneMenu = (): MenuEntry[] => [
    { label: t().tables, icon: "table", onClick: () => setPhoneSide("tables") },
    { label: t().saved, icon: "star", onClick: () => setPhoneSide("saved") },
    { label: t().history, icon: "history", onClick: () => setPhoneSide("history") },
  ];
  return (
    <GridsV2Frame
      base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables, props.code)}
      bases={props.bases}
      current={SQL}
      menu={{ label: t().title, items: phoneMenu() }}
    >
      <Pane label={t().title} scrollKey={`grids-v2-sql-${props.data.baseId}`}>
        <Canvas label={t().title} height="fill">
          <div class="sq" data-port="" style={{ "--sq-sidebar": `${sidebar()}px` }}>
            <SqlWorkspace
              data={props.data}
              sidebar={sidebar()}
              onSidebarChange={setSidebar}
              phoneSide={phoneSide()}
              onPhoneSide={setPhoneSide}
              onAsk={ask}
            />
          </div>
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
