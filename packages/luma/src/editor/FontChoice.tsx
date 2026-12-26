import { Popover, TileButton } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { fontFamily, loadFont } from "../fonts";
import { textFonts } from "../state";
import { fontNames } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** The font of the next text and of the selected one. The files that only show the names are loaded when a person opens it. */
export const FontChoice = () => {
  const t = useMessages();
  const { marking } = useModel();
  const [open, setOpen] = createSignal(false);
  const [incomplete, setIncomplete] = createSignal(false);
  const turn = async (open: boolean) => {
    setOpen(open);
    if (!open) return;
    setIncomplete(false);
    // A name appears in its font as soon as its file is there.
    const loads = await Promise.allSettled(textFonts.map(loadFont));
    setIncomplete(loads.some(({ status }) => status === "rejected"));
  };
  return (
    <Popover
      title={t().font}
      open={open()}
      onOpenChange={(open) => void turn(open)}
      content={
        <>
          <div class="luma-choices luma-fonts">
            <For each={textFonts}>
              {(font) => (
                <div style={{ "font-family": fontFamily(font) }}>
                  <TileButton
                    label={t()[fontNames[font]]}
                    pressed={marking.font() === font}
                    onClick={() => {
                      setOpen(false);
                      marking.setFont(font);
                    }}
                  />
                </div>
              )}
            </For>
          </div>
          <Show when={incomplete()}>
            <p class="luma-hint" role="status">
              {t().fontsIncomplete}
            </p>
          </Show>
        </>
      }
    >
      <span class="luma-unseen">{t().font}: </span>
      <span class="luma-font" style={{ "font-family": fontFamily(marking.font()) }}>
        {t()[fontNames[marking.font()]]}
      </span>
    </Popover>
  );
};
