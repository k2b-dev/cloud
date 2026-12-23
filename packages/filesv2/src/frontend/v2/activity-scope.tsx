import { Tabs } from "@k2b/ui/v2";

/** The two halves of Activity (werkstatt-dezember v6): what the person did themselves, or everyone's changes. */
export function ActivityScope(props: {
  label: string;
  mine: boolean;
  labels: { mine: string; all: string };
  onChange: (mine: boolean) => void;
}) {
  return (
    <Tabs
      label={props.label}
      items={[
        { label: props.labels.mine, current: props.mine, onClick: () => props.onChange(true) },
        { label: props.labels.all, current: !props.mine, onClick: () => props.onChange(false) },
      ]}
    />
  );
}
