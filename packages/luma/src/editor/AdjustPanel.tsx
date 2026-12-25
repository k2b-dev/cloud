import { Button, TileButton } from "@k2b/ui/v2";
import { createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { type Adjustments, neutralAdjustments } from "../state";
import { AdjustSlider, StrengthSlider } from "./AdjustSlider";
import { Looks } from "./Looks";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { groups, lookTexts, scales, strengthScale } from "./values";

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

/** Every setting one below the other, for tools beside the photo. */
const All = () => {
  const t = useMessages();
  const { session } = useModel();
  const isNeutral = () =>
    session.state().look === "original" && JSON.stringify(session.state().adjustments) === JSON.stringify(neutralAdjustments);
  return (
    <>
      <div class="luma-auto">
        <Button icon="wand" label={`${t().auto}: ${t().autoHint}`} onClick={session.auto}>
          {t().auto}
        </Button>
        <span class="luma-hint">{t().autoHint}</span>
      </div>
      <section class="luma-section">
        <h3>{t().look}</h3>
        <Looks />
        <Show when={session.state().look !== "original"}>
          <StrengthSlider />
        </Show>
      </section>
      <For each={groups}>
        {({ title, keys }) => (
          <section class="luma-section">
            <h3>{t()[title]}</h3>
            <For each={keys}>{(key) => <AdjustSlider of={key} />}</For>
          </section>
        )}
      </For>
      <section class="luma-section">
        <Button
          icon="restore"
          variant="ghost"
          disabled={isNeutral()}
          onClick={() => session.edit((state) => ({ ...state, adjustments: neutralAdjustments, look: "original", lookStrength: 1 }))}
        >
          {t().resetAdjustments}
        </Button>
      </section>
    </>
  );
};

type Setting = "look" | "strength" | keyof Adjustments;
const settings: readonly Setting[] = ["look", "strength", ...groups.flatMap(({ keys }): readonly (keyof Adjustments)[] => keys)];

/** One setting at a time, chosen in a row above it, for a place where the tools stand under the photo. */
const OneByOne = () => {
  const t = useMessages();
  const { session } = useModel();
  const [setting, setSetting] = createSignal<Setting>("look");
  const name = createUniqueId();
  const value = (of: Setting) => {
    const { look, lookStrength, adjustments } = session.state();
    if (of === "look") return t()[lookTexts[look]];
    if (of === "strength") return `${strengthScale.toSlider(lookStrength)} %`;
    return signed(scales[of].toSlider(adjustments[of]));
  };
  const adjustment = () => {
    const now = setting();
    return now === "look" || now === "strength" ? undefined : now;
  };
  return (
    <>
      <div class="luma-settings" role="radiogroup" aria-label={t().setting}>
        <div>
          <TileButton icon="wand" label={t().auto} onClick={session.auto} />
        </div>
        <For each={settings}>
          {(of) => (
            <div>
              <TileButton
                type="radio"
                name={name}
                value={of}
                label={t()[of]}
                description={value(of)}
                checked={setting() === of}
                disabled={of === "strength" && session.state().look === "original"}
                onChange={setSetting}
              />
            </div>
          )}
        </For>
      </div>
      <Switch>
        <Match when={setting() === "look"}>
          <Looks />
        </Match>
        <Match when={setting() === "strength"}>
          <StrengthSlider />
        </Match>
        <Match when={adjustment()} keyed>
          {(of) => <AdjustSlider of={of} />}
        </Match>
      </Switch>
    </>
  );
};

export const AdjustPanel = () => {
  const { view } = useModel();
  return (
    <Show when={view.narrow()} fallback={<All />}>
      <OneByOne />
    </Show>
  );
};
