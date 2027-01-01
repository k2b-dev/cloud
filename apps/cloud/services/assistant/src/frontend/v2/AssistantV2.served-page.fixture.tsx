import { codeProjectPane } from "@k2b/cloud/ssr/code-project";
import { LocaleProvider } from "@k2b/ui";
import type { ComponentProps } from "solid-js";
import AssistantPanel from "../AssistantPanel.island";
import AssistantWorkspace from "../AssistantWorkspace.island";

/** The page's and the panel's islands in the place Cloud's Layout gives them, as the server draws them. */
export const servedPage = (props: ComponentProps<typeof AssistantWorkspace>, panel: boolean) => {
  const detail = props.code?.detail;
  const code = props.code &&
    detail && { ...props.code, detailPane: codeProjectPane(detail, { label: "Code", href: "/app/assistant?code=1" }, "de") };
  const shown = () => (code ? { ...props, code } : props);
  return (
    <LocaleProvider locale="de">
      {panel ? (
        <div class="cloud-panel-page k2-ui" data-cloud-panel-page="" data-ui="v2">
          <AssistantPanel {...shown()} />
        </div>
      ) : (
        <div class="cloud-app-canvas relative flex h-dvh w-full overflow-hidden" data-app-id="assistant" data-layout-full-page="true">
          <div class="layout-shell-content flex min-h-0 min-w-0 flex-1 flex-col" data-cloud-app-area="">
            <main class="layout-content-main min-h-0 min-w-0 flex-1 flex flex-col k2-ui">
              <AssistantWorkspace {...shown()} />
            </main>
          </div>
        </div>
      )}
    </LocaleProvider>
  );
};
