import { Button, tipText, VisuallyHidden } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { SaveButton } from "./SaveButton";
import { formatName } from "./values";

/** What is open: the way out, the name, the size of the result, and in a narrow place the way to save. */
export const TopBar = (props: { name?: string }) => {
  const t = useMessages();
  const { close, session, output, view } = useModel();
  const size = () => `${output.result().width} × ${output.result().height}`;
  return (
    <div class="luma-top">
      <Show when={close}>
        {(close) => (
          <div class="k2b-overlay-surface luma-round">
            <Button icon="x" variant="ghost" label={t().close} onClick={() => close()()} />
          </div>
        )}
      </Show>
      <div class="k2b-overlay-surface luma-facts">
        <Show when={session.unsaved()}>
          <span class="luma-dot" data-k2-tip={tipText(t().unsaved)}>
            <VisuallyHidden>{t().unsaved}</VisuallyHidden>
          </span>
        </Show>
        <Show when={props.name}>
          <span class="luma-name" title={props.name}>
            {props.name}
          </span>
        </Show>
        <span class="luma-size">
          {size()}
          <span class="luma-unit"> px</span>
        </span>
        <Show when={!view.narrow()}>
          <span class="luma-size luma-format">{formatName(output.format())}</span>
        </Show>
      </div>
      <Show when={view.narrow()}>
        <SaveButton />
      </Show>
    </div>
  );
};
