/**
 * Server and tests draw the views beside the chat at once; the browser loads their code through `views-lazy.tsx`. The
 * views draw their mockups' markup, so they are ports, and this file, which only places them, is one too:
 * `AssistantViewsV2.tsx` holds the pane each of them stands in.
 */
import { ServerDrawing } from "@k2b/cloud/browser/on-demand";
import { drawingScript } from "@k2b/cloud/browser/view-handover";
import type { ComponentProps } from "solid-js";
import Apps from "./AssistantAppsV2.port";
import CodeProject from "./AssistantCodeProjectV2.port";
import Prefs from "./AssistantPrefsV2.port";
import Project from "./AssistantProjectV2.port";

const script = drawingScript();

export const AppsContent = (props: ComponentProps<typeof Apps>) => (
  <ServerDrawing script={script} name="assistant-apps">
    <Apps {...props} />
  </ServerDrawing>
);
export const CodeProjectContent = (props: ComponentProps<typeof CodeProject>) => (
  <ServerDrawing script={script} name="assistant-code-project">
    <CodeProject {...props} />
  </ServerDrawing>
);
export const PrefsContent = (props: ComponentProps<typeof Prefs>) => (
  <ServerDrawing script={script} name="assistant-prefs">
    <Prefs {...props} />
  </ServerDrawing>
);
export const ProjectContent = (props: ComponentProps<typeof Project>) => (
  <ServerDrawing script={script} name="assistant-project">
    <Project {...props} />
  </ServerDrawing>
);

/** Nothing to load: the eager entry already holds the views. */
export const pageViewLoads: readonly (() => Promise<void>)[] = [];
export const panelViewLoads: readonly (() => Promise<void>)[] = [];
