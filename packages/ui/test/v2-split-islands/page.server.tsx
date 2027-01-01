import { type JSX, Show } from "solid-js";
import { renderToString } from "solid-js/web";
import { LocaleProvider } from "../../src/intl/locale";
import { Nav, Pane, type WidthPersistence, Workspace } from "../../src/v2";
import ColumnClient from "./Column.client";
import ColumnIsland from "./Column.island";
import { Column, type ColumnProps } from "./column";
import WholeIsland from "./Whole.island";

/** Where a column stands: in the server's page itself, in a `<solid-island>` or in a `<solid-client>`. */
export type Place = ColumnProps & { as: "plain" | "island" | "client" };
export type PageProps = { persist?: WidthPersistence; columns: readonly Place[]; whole?: boolean; sidebar?: boolean };

const placed = ({ as, ...column }: Place): JSX.Element =>
  as === "plain" ? <Column {...column} /> : as === "island" ? <ColumnIsland {...column} /> : <ColumnClient {...column} />;

/** A page whose frame the server draws: a split with each column as `as` says, or the whole split in one island. */
export const render = (props: PageProps) =>
  renderToString(() => (
    <LocaleProvider locale="en">
      <Workspace
        sidebar={
          props.sidebar ? (
            <Nav title="Orders" icon="package" groups={[{ items: [{ icon: "inbox", label: "Open", href: "#", current: true }] }]} />
          ) : undefined
        }
      >
        <Show when={props.whole} fallback={<Pane.Split persist={props.persist}>{props.columns.map(placed)}</Pane.Split>}>
          <WholeIsland persist={props.persist} columns={props.columns.map(({ as: _, ...column }) => column)} />
        </Show>
      </Workspace>
    </LocaleProvider>
  ));
