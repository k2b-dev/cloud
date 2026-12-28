import { Text } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type { Size } from "../geometry";
import { fitView } from "../viewport";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { SmallPicture } from "./SmallPicture";

/** Without its size, a photo counts as larger than every place that shows it, as nearly all of them are. */
const large = 100_000;

/** Whether a small picture shows the whole photo. Its sides are whole pixels, so their relation is not exactly that of the photo. */
const isWhole = (small: Size, photo: Size) =>
  Math.abs(small.width - (small.height * photo.width) / photo.height) <= 1 ||
  Math.abs(small.height - (small.width * photo.height) / photo.width) <= 1;

/** The place of a photo while it loads: its small picture, at the size and the place that the photo will have. */
export const StandInStage = (props: { thumbnail?: string; hasSize: boolean }) => {
  const t = useMessages();
  const { picture, view } = useModel();
  const [small, setSmall] = createSignal<Size>();
  const [isFailed, setFailed] = createSignal(false);
  const size = (): Size | undefined => {
    if (props.hasSize) return picture();
    const { width, height } = small() ?? {};
    return width && height ? { width: width * large, height: height * large } : undefined;
  };
  const box = (size: Size) => {
    const { zoom, x, y } = fitView(size, view.area(), view.insets());
    return {
      width: `${size.width * zoom}px`,
      height: `${size.height * zoom}px`,
      transform: `translate(${view.onPixel(x)}px, ${view.onPixel(y)}px)`,
    };
  };
  const middle = () => {
    const { width, height } = view.area();
    const { top, right, bottom, left } = view.insets();
    return { left: `${(left + width - right) / 2}px`, top: `${(top + height - bottom) / 2}px` };
  };
  return (
    <div class="luma-stage">
      <Show when={view.measured()}>
        <div
          class="luma-picture luma-small"
          data-arrived={small() ? "" : undefined}
          data-part={small() && size() && !isWhole(small()!, size()!) ? "" : undefined}
          style={size() ? box(size()!) : { visibility: "hidden" }}
        >
          <Show when={!isFailed() && props.thumbnail}>
            {(address) => (
              <SmallPicture
                address={address()}
                onArrived={({ naturalWidth: width, naturalHeight: height }) => setSmall({ width, height })}
                onFailed={() => setFailed(true)}
              />
            )}
          </Show>
        </div>
        <div class="luma-loading luma-late" role="status" style={middle()}>
          <Text>{t().opening}</Text>
        </div>
      </Show>
    </div>
  );
};
