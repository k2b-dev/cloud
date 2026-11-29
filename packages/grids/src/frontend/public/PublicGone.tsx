import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { type PublicOrg, PublicTop } from "./PublicTop";

/**
 * A visitor's link that no longer opens what it shared (mockup `p-pubdoc`, `p-pubform`): who shared it at the top,
 * then one sentence of what happened and what the person can do; no button into nothing.
 */
export function PublicGone(props: { org: PublicOrg; icon: string; title: string; text: string }) {
  return (
    <Workspace head={<PublicTop org={props.org} />}>
      <Pane label={props.title}>
        <Canvas label={props.title}>
          <div class="gp-pub">
            <div class="gp-pub-gone">
              <span class="gp-pub-mark" aria-hidden="true">
                <i class={`ti ti-${props.icon}`} />
              </span>
              <h1>{props.title}</h1>
              <p>{props.text}</p>
            </div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}
