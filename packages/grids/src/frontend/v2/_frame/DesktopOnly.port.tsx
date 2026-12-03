import { Empty } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

/**
 * A desktop task, such as a table's configuration (decided 03.12.: "Grids-Einstellungen am Telefon ganz sperren"): on
 * a wide screen its page, on the phone one sentence in its place. Server and phone draw the same; the stylesheet
 * chooses (styles/grids-v2-frame.port.css), so nothing moves when the page comes alive. Placed inside a screen's
 * `Canvas`.
 *
 * k2b-ui gap: no v2 part says "not on the phone" for a page or a deed; this port and `.gv-desk-deed` stand in.
 */
export default function DesktopOnly(props: { hint: string; children: JSX.Element }) {
  return (
    <div data-port class="gv-desk-only">
      <div class="gv-desk">{props.children}</div>
      <div class="gv-phone">
        <Empty icon="device-desktop" text={props.hint} />
      </div>
    </div>
  );
}
