import { Bar, Canvas, Mark, Pane, Text, Workspace } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

/** The installation that shares the link: its configured name from the request's settings snapshot, "Cloud" without one. */
export const installationName = (settings: unknown): string => {
  const app = settings && typeof settings === "object" && "app" in settings ? settings.app : undefined;
  const name = app && typeof app === "object" && "name" in app && typeof app.name === "string" ? app.name.trim() : "";
  return name || "Cloud";
};

/**
 * The frame of a share's visitor page (ported from the visitor frame of cloud-dev/w4-grids-home v3, `p-pubdoc`): the
 * installation's sign and name at the top, no app bar and no navigation, then the page's one column in a `Canvas`,
 * which holds the ported markup of `public.port.tsx`: a white page with the mockup's reading column of 680 px.
 */
export function PublicFrame(props: { org: string; via: string; label: string; children: JSX.Element }) {
  return (
    <Workspace
      head={
        <Bar
          start={
            <>
              <Mark icon="cloud" image="/branding/logo" />
              <Text weight="medium">{props.org}</Text>
              <Text muted>{props.via}</Text>
            </>
          }
        />
      }
    >
      <Pane label={props.label}>
        <Canvas label={props.label}>
          <div class="fp-pub">
            <div class="fp-pub-col">{props.children}</div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}
