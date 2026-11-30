import { Canvas, Icon, Menu, Pane, useLocale } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { v2Paths } from "../paths";
import type { BaseLink, BaseView } from "./api";
import { frameBase } from "./frame-base";
import { basesMessages } from "./messages";

export type BaseHomeProps = { base: BaseView; bases: readonly BaseLink[] };

/**
 * A base's home in Grids v2: the head and the table of places of the approved home (cloud-dev/w4-grids-home v3,
 * p-home; the markup of `styles/base-home.port.css`, as the v1 home since #4196) on the stored base of slice 4. The
 * base's directory knows its tables by name and label only: the columns of entries, new records and the last change,
 * the line of what is stuck and the last changes come with the table pages (6b) and the runs (slice 10).
 */
export default function BaseHome(props: BaseHomeProps) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const number = (value: number) => value.toLocaleString(locale());
  return (
    <GridsV2Frame base={frameBase(props.base, t().tables)} bases={props.bases}>
      <Pane label={props.base.name}>
        <Canvas label={props.base.name} height="fill">
          <div class="gp-home">
            <div class="gp-ohead">
              <div class="gp-orow">
                <span class="gp-mark gp-m40">
                  <Icon name="database" />
                </span>
                <div class="gp-oname">
                  <h1>{props.base.name}</h1>
                  <p class="gp-ometa">{t().baseMeta({ tables: props.base.tables.length })}</p>
                </div>
                <div class="gp-acts2">
                  <Menu
                    label={t().moreActions}
                    items={[
                      { label: t().settings, icon: "settings", href: v2Paths.settings(props.base.id) },
                      { label: t().access, icon: "lock-access", href: v2Paths.settings(props.base.id, "zugriff") },
                    ]}
                  />
                </div>
              </div>
            </div>
            <div class="gp-body gp-solo">
              <div class="gp-main">
                <Show
                  when={props.base.tables.length > 0}
                  fallback={
                    // a new base: what a table is for; making one comes with the table pages (slice 5)
                    <div class="gp-empty">
                      <span class="gp-mark gp-m40">
                        <Icon name="table-plus" />
                      </span>
                      <h2>{t().noTableYet}</h2>
                      <p>{t().noTableText}</p>
                    </div>
                  }
                >
                  <table class="gp-tbl" aria-label={t().tables}>
                    <thead>
                      <tr>
                        <th scope="col">{t().table}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr class="gp-grp">
                        <th scope="rowgroup">
                          <b>{t().tables}</b>
                          {number(props.base.tables.length)}
                        </th>
                      </tr>
                      <For each={props.base.tables}>
                        {(table) => (
                          <tr>
                            <td class="gp-place">
                              <span class="gp-mark">
                                <Icon name="table" />
                              </span>
                              <a class="gp-open" href={v2Paths.table(props.base.id, table.name)}>
                                {table.label}
                              </a>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </Show>
              </div>
            </div>
          </div>
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
