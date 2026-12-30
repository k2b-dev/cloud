import { onDemandView } from "@k2b/cloud/browser/on-demand";
import { takeOverDrawing } from "@k2b/cloud/browser/view-handover";
import { useLocale } from "@k2b/ui";
import { Failed, Loading } from "@k2b/ui/v2";
import { type ComponentProps, Show } from "solid-js";
import { assistantMessages } from "../messages";

const apps = onDemandView(() => import("./AssistantAppsV2.port"), takeOverDrawing);
const codeProject = onDemandView(() => import("./AssistantCodeProjectV2.port"), takeOverDrawing);
const prefs = onDemandView(() => import("./AssistantPrefsV2.port"), takeOverDrawing);
const project = onDemandView(() => import("./AssistantProjectV2.port"), takeOverDrawing);

/** What the page and the panel load ahead once the chat works, in this order (`loadViewsAhead`). */
export const pageViewLoads: readonly (() => Promise<void>)[] = [codeProject.preload, prefs.preload, apps.preload, project.preload];
export const panelViewLoads: readonly (() => Promise<void>)[] = [apps.preload];

/** A view opened before its code is there: placeholder rows, or what failed with its retry. */
const pending = (failed: () => boolean, retry: () => void) => {
  const locale = useLocale();
  return (
    <Show when={failed()} fallback={<Loading rows={4} lines={2} />}>
      <Failed text={assistantMessages.resolve([locale()]).t.partLoadFailed} onRetry={retry} />
    </Show>
  );
};

export const AppsContent = (props: ComponentProps<typeof import("./AssistantAppsV2.port")["default"]>) => (
  <apps.View name="assistant-apps" pending={pending}>
    {(loaded) => <loaded.default {...props} />}
  </apps.View>
);
export const CodeProjectContent = (props: ComponentProps<typeof import("./AssistantCodeProjectV2.port")["default"]>) => (
  <codeProject.View name="assistant-code-project" pending={pending}>
    {(loaded) => <loaded.default {...props} />}
  </codeProject.View>
);
export const PrefsContent = (props: ComponentProps<typeof import("./AssistantPrefsV2.port")["default"]>) => (
  <prefs.View name="assistant-prefs" pending={pending}>
    {(loaded) => <loaded.default {...props} />}
  </prefs.View>
);
export const ProjectContent = (props: ComponentProps<typeof import("./AssistantProjectV2.port")["default"]>) => (
  <project.View name="assistant-project" pending={pending}>
    {(loaded) => <loaded.default {...props} />}
  </project.View>
);
