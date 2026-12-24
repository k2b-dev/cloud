import { type JSX, Show } from "solid-js";

/**
 * One setting of a configuration tab: its words (and a quiet hint) on the left, the control at a fixed width beside
 * them (mockup `cloud-dev/grids-v2-neu` v19, `.setrow`). A drawing for the tab's Canvas
 * (`styles/grids-settings-b.port.css`); it imports nothing of v2.
 */
export default function SetRow(props: { label: string; hint?: string; children: JSX.Element }) {
  return (
    <div class="gs-row">
      <div class="gs-l">
        <b>{props.label}</b>
        <Show when={props.hint}>
          <span>{props.hint}</span>
        </Show>
      </div>
      <div class="gs-ctl">{props.children}</div>
    </div>
  );
}
