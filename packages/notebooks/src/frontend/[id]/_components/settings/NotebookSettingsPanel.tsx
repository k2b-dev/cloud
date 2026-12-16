import { createSettings, openDialog, SettingsDialog, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { ApiKeysSection, NoteDeleteAndLockSection, PermissionsSection } from "./AccessSection";
import { DangerZone } from "./DangerZone";
import { ExportSection } from "./ExportSection";
import { FeaturesSection } from "./FeaturesSection";
import { GeneralSection } from "./GeneralSection";
import { notebookSettingsMessages } from "./messages";
import { TemplatesSection } from "./TemplatesSection";
import type { NotebookSettingsProps } from "./types";

export const openNotebookSettingsDialog = (props: NotebookSettingsProps): Promise<void> =>
  openDialog<void>((close) => <NotebookSettingsBody {...props} close={close} />);

export function NotebookSettingsBody(props: NotebookSettingsProps & { close: () => void }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const [notebook, setNotebook] = createSignal(props.notebook);
  const settings = createSettings();
  return (
    <SettingsDialog
      settings={settings}
      title={t().settings}
      icon="notebook"
      meta={notebook().name}
      initialTab={props.initialTab}
      onClose={props.close}
      tabs={[
        {
          id: "general",
          icon: "id",
          group: t().notebook,
          label: t().general,
          content: () => (
            <GeneralSection
              notebook={notebook()}
              canWrite={props.canWrite}
              dateConfig={props.dateConfig}
              onNotebookChange={setNotebook}
              settings={settings}
            />
          ),
        },
        {
          id: "features",
          icon: "toggle-right",
          group: t().notebook,
          label: t().viewBehavior,
          content: () => (
            <FeaturesSection
              settings={settings}
              notebook={notebook()}
              isAdmin={props.isAdmin}
              onNotebookChange={setNotebook}
              host={props.host}
            />
          ),
        },
        {
          id: "templates",
          icon: "template",
          group: t().notebook,
          label: t().templates,
          content: () => <TemplatesSection settings={settings} notebook={notebook()} canWrite={props.canWrite} />,
        },
        ...(props.isAdmin
          ? [
              {
                id: "access",
                icon: "shield",
                group: t().sharing,
                label: t().access,
                content: () => (
                  <>
                    <PermissionsSection settings={settings} notebook={notebook()} />
                    <NoteDeleteAndLockSection settings={settings} notebook={notebook()} onNotebookChange={setNotebook} />
                  </>
                ),
              },
              {
                id: "api-keys",
                icon: "key",
                group: t().sharing,
                label: t().apiKeys,
                content: () => <ApiKeysSection settings={settings} notebook={notebook()} />,
              },
              {
                id: "export",
                icon: "download",
                group: t().data,
                label: t().exportSnapshots,
                content: () => <ExportSection settings={settings} notebook={notebook()} />,
              },
              {
                id: "danger",
                icon: "trash",
                group: t().lifecycle,
                label: t().dangerZone,
                content: () => <DangerZone notebook={notebook()} settings={settings} />,
              },
            ]
          : []),
      ]}
    />
  );
}
