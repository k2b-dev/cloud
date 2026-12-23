import { Button, Menu, type MenuEntry } from "@k2b/ui/v2";
import { Index, Show } from "solid-js";

/** What an entry's details do beside its name: the file large, the star and everything done less often. */
export function DetailsTools(props: {
  /** Only for a file that can be shown. */
  expand?: { label: string; onExpand: () => void };
  favorite: { label: string; on: boolean; disabled: boolean; onToggle: () => void };
  menu: { label: string; items: readonly MenuEntry[] };
}) {
  return (
    <>
      <Show when={props.expand}>
        {(expand) => <Button variant="ghost" icon="arrows-maximize" label={expand().label} onClick={() => expand().onExpand()} />}
      </Show>
      <Button
        variant="ghost"
        icon="star"
        label={props.favorite.label}
        pressed={props.favorite.on}
        disabled={props.favorite.disabled}
        onClick={() => props.favorite.onToggle()}
      />
      <Menu label={props.menu.label} items={props.menu.items} />
    </>
  );
}

export function DetailsClose(props: { label: string; onClose: () => void }) {
  return <Button variant="ghost" icon="x" label={props.label} onClick={() => props.onClose()} />;
}

export type Deed = { label: string; icon: string; disabled?: boolean; run: () => void };

/** The deeds under the name, the first one in the app's colour. */
export function DetailsDeeds(props: { deeds: readonly Deed[] }) {
  return (
    // by place, not by value: a deed that turns busy keeps its button, and the focus on it
    <Index each={props.deeds}>
      {(deed, index) => (
        <Button variant={index === 0 ? "primary" : "secondary"} icon={deed().icon} disabled={deed().disabled} onClick={() => deed().run()}>
          {deed().label}
        </Button>
      )}
    </Index>
  );
}
