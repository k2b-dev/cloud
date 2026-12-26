import { Tabs } from "@k2b/ui/v2";
import { Match, Show, Switch } from "solid-js";
import { AdjustPanel } from "./AdjustPanel";
import { CropPanel } from "./CropPanel";
import { MarkPanel } from "./MarkPanel";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { Output } from "./Output";
import { SaveButton } from "./SaveButton";

/** The tools of one area, and at the end the way to save. It stands beside the photo, or under it in a narrow place. */
export const ToolPane = () => {
  const t = useMessages();
  const { area, setArea, view } = useModel();
  return (
    <div class="k2b-overlay-surface luma-pane">
      <div class="luma-tabs">
        <Tabs
          label={t().areas}
          // Without symbols, the three names have room side by side in German as well.
          items={[
            { label: t().crop, current: area() === "crop", onClick: () => setArea("crop") },
            { label: t().adjust, current: area() === "adjust", onClick: () => setArea("adjust") },
            { label: t().mark, current: area() === "mark", onClick: () => setArea("mark") },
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
        </Switch>
      </div>
      <div class="luma-foot">
        <Output />
        <Show when={!view.narrow()}>
          <SaveButton />
          <Show when={!view.low()}>
            <span class="luma-hint">{t().metadata}</span>
          </Show>
        </Show>
      </div>
    </div>
  );
};
