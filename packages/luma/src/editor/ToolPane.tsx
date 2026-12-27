import { Tabs } from "@k2b/ui/v2";
import { Match, Switch } from "solid-js";
import { AdjustPanel } from "./AdjustPanel";
import { CropPanel } from "./CropPanel";
import { ExportPanel } from "./ExportPanel";
import { MarkPanel } from "./MarkPanel";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** The tools of one area. They stand beside the photo, or under it in a narrow place. */
export const ToolPane = () => {
  const t = useMessages();
  const { area, setArea } = useModel();
  return (
    <div class="k2b-overlay-surface luma-pane">
      <div class="luma-tabs">
        <Tabs
          label={t().areas}
          // Without symbols, the four names have room side by side in German as well.
          items={[
            { label: t().crop, current: area() === "crop", onClick: () => setArea("crop") },
            { label: t().adjust, current: area() === "adjust", onClick: () => setArea("adjust") },
            { label: t().mark, current: area() === "mark", onClick: () => setArea("mark") },
            { label: t().export, current: area() === "export", onClick: () => setArea("export") },
          ]}
        />
      </div>
      <div class="luma-tools" data-area={area()}>
        <Switch fallback={<AdjustPanel />}>
          <Match when={area() === "crop"}>
            <CropPanel />
          </Match>
          <Match when={area() === "mark"}>
            <MarkPanel />
          </Match>
          <Match when={area() === "export"}>
            <ExportPanel />
          </Match>
        </Switch>
      </div>
    </div>
  );
};
