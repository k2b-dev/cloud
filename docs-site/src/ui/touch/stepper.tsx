import { Button, Inline } from "@k2b/ui/v2";

export function Stepper(props: { label: string; value: number; change: (value: number) => void }) {
  return (
    <Inline>
      <Button
        danger={false /* one less loses nothing */}
        label={"Remove one " + props.label}
        icon="minus"
        disabled={!props.value}
        onClick={() => props.change(Math.max(0, props.value - 1))}
      />
      <span aria-live="polite">{props.value}</span>
      <Button label={"Add one " + props.label} icon="plus" onClick={() => props.change(props.value + 1)} />
    </Inline>
  );
}
