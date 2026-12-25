import { Field, Slider } from "@k2b/ui/v2";
import type { Adjustments } from "../state";
import { neutralAdjustments } from "../state";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { numberFormat, scales, strengthScale } from "./values";

// k2b-ui gap: a `Slider` fills its track from the left end, also where 0 stands in the middle.
export const AdjustSlider = (props: { of: keyof Adjustments }) => {
  const t = useMessages();
  const { session } = useModel();
  const scale = () => scales[props.of];
  const set = (value: number) => (state: ReturnType<typeof session.state>) => ({
    ...state,
    adjustments: { ...state.adjustments, [props.of]: scale().toState(value) },
  });
  return (
    <Field label={t()[props.of]} optional={session.isAuto(props.of) ? t().auto : undefined}>
      <Slider
        min={scale().min}
        max={100}
        value={scale().toSlider(session.state().adjustments[props.of])}
        resetValue={scale().toSlider(neutralAdjustments[props.of])}
        format={numberFormat(scale())}
        onChange={(value) => session.follow(set(value))}
        onCommit={session.settle}
      />
    </Field>
  );
};

export const StrengthSlider = () => {
  const t = useMessages();
  const { session } = useModel();
  return (
    <Field label={t().strength}>
      <Slider
        value={strengthScale.toSlider(session.state().lookStrength)}
        resetValue={100}
        unit="%"
        disabled={session.state().look === "original"}
        onChange={(value) => session.follow((state) => ({ ...state, lookStrength: strengthScale.toState(value) }))}
        onCommit={session.settle}
      />
    </Field>
  );
};
