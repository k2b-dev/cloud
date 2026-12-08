import { LocaleProvider } from "../src/intl/locale";
import { Case } from "./v2-space-head.fixture";

/** The widths a page probes: the open tab's words and the list panes beside the item, each in a box of its own. */
export type Widths = { open: string; panes: readonly number[] };

// The Space head beside its item (test/v2-space-head.fixture.tsx), once for each pane width: the list pane beside the
// item is half of its box without 252 px.
export function Fixture(props: Widths) {
  return (
    <LocaleProvider locale="de">
      {props.panes.map((pane) => (
        <div class="case" data-case={String(pane)} style={{ width: `${2 * pane + 252}px` }}>
          <Case item open={props.open} />
        </div>
      ))}
    </LocaleProvider>
  );
}
