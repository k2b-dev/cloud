import { Button, TileButton } from "@k2b/ui/v2";
import { createUniqueId, For, Show } from "solid-js";
import { type Aspect, largestCrop } from "../crop";
import { flip, rotateRight, turnedSize } from "../geometry";
import { type EditState, initialState } from "../state";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { Ruler } from "./Ruler";

const ratios = [
  { width: 1, height: 1 },
  { width: 4, height: 5 },
  { width: 3, height: 2 },
  { width: 16, height: 9 },
] as const;
const turnedRatio = ({ width, height }: { width: number; height: number }) => ({ width: height, height: width });
const same = (a: Aspect, b: Aspect) => JSON.stringify(a) === JSON.stringify(b);

const { crop, aspect, rotation, straighten, flipX, flipY } = initialState();
const uncropped = { crop, aspect, rotation, straighten, flipX, flipY };

/** The shape of a crop as a small drawing. */
const Glyph = (props: { width: number; height: number; free?: boolean }) => {
  const scale = () => 20 / Math.max(props.width, props.height);
  return (
    <span class="luma-glyph">
      <span
        data-free={props.free ? "" : undefined}
        style={{ width: `${props.width * scale()}px`, height: `${props.height * scale()}px` }}
      />
    </span>
  );
};

export const CropPanel = () => {
  const t = useMessages();
  const { photo, session, turned, view } = useModel();
  const name = createUniqueId();
  const aspect = () => session.state().aspect;
  const choose = (aspect: Aspect) =>
    session.edit((state) => ({ ...state, aspect, crop: aspect === "free" ? state.crop : largestCrop(turnedSize(photo, state), aspect) }));
  /** The fixed shapes; the chosen one stands as the person turned it. */
  const shapes = () => ratios.map((ratio) => (same(aspect(), turnedRatio(ratio)) ? turnedRatio(ratio) : ratio));
  const swappable = () => {
    const now = aspect();
    return typeof now === "object" && now.width !== now.height ? turnedRatio(now) : undefined;
  };
  const isUncropped = () => {
    const { crop, aspect, rotation, straighten, flipX, flipY } = session.state();
    return JSON.stringify({ crop, aspect, rotation, straighten, flipX, flipY }) === JSON.stringify(uncropped);
  };
  const rotateLeft = (state: EditState) => rotateRight(rotateRight(rotateRight(state)));
  const swap = () => {
    const next = swappable();
    if (next) choose(next);
  };
  const reset = () => session.edit((state) => ({ ...state, ...uncropped }));
  const turns = () => [
    { icon: "rotate-2", name: t().rotateLeftLabel, text: t().rotateLeft, edit: rotateLeft },
    { icon: "rotate-clockwise-2", name: t().rotateRightLabel, text: t().rotateRight, edit: rotateRight },
    { icon: "flip-horizontal", name: t().mirror, text: t().mirror, edit: (state: EditState) => flip(state, "x") },
    { icon: "flip-vertical", name: t().flip, text: t().flip, edit: (state: EditState) => flip(state, "y") },
  ];
  const Swap = () => <Button icon="arrows-exchange" variant="ghost" label={t().swap} disabled={!swappable()} onClick={swap} />;
  const Shapes = () => (
    <div class="luma-shapes" role="radiogroup" aria-label={t().shape}>
      <TileButton
        type="radio"
        name={name}
        value="free"
        label={t().free}
        visual={<Glyph width={4} height={3} free />}
        checked={aspect() === "free"}
        onChange={() => choose("free")}
      />
      <TileButton
        type="radio"
        name={name}
        value="original"
        label={t().original}
        visual={<Glyph {...turned()} />}
        checked={aspect() === "original"}
        onChange={() => choose("original")}
      />
      <For each={ratios}>
        {(_, index) => {
          const shape = () => shapes()[index()] ?? ratios[0];
          return (
            <TileButton
              type="radio"
              name={name}
              value={String(index())}
              label={`${shape().width}:${shape().height}`}
              visual={<Glyph {...shape()} />}
              checked={same(aspect(), shape())}
              onChange={() => choose(shape())}
            />
          );
        }}
      </For>
    </div>
  );
  return (
    <Show
      when={view.narrow()}
      fallback={
        <>
          <section class="luma-section">
            <div class="luma-head">
              <h3>{t().shape}</h3>
              <Swap />
            </div>
            <Shapes />
          </section>
          <section class="luma-section">
            <h3>{t().turn}</h3>
            <div class="luma-turns" role="group" aria-label={t().turn}>
              <For each={turns()}>
                {({ icon, name, text, edit }) => (
                  <Button icon={icon} label={name} onClick={() => session.edit(edit)}>
                    {text}
                  </Button>
                )}
              </For>
            </div>
          </section>
          <section class="luma-section">
            <Ruler />
          </section>
          <section class="luma-section">
            <Button icon="restore" variant="ghost" disabled={isUncropped()} onClick={reset}>
              {t().resetCrop}
            </Button>
          </section>
        </>
      }
    >
      {/* Under the photo there is little height, so the signs stand in one row, and nothing has to be scrolled to. */}
      <div class="luma-turns" role="group" aria-label={t().turn}>
        <For each={turns()}>{({ icon, name, edit }) => <Button icon={icon} label={name} onClick={() => session.edit(edit)} />}</For>
        <Swap />
        <Button icon="restore" variant="ghost" label={t().resetCrop} disabled={isUncropped()} onClick={reset} />
      </div>
      <Shapes />
      <Ruler />
    </Show>
  );
};
