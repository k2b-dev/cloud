import { drag } from "./drag";
import { ownDrag } from "./gestures";
import { useMessages } from "./messages";
import { useModel } from "./model";

const clamp = (share: number) => Math.max(0, Math.min(1, share));

/** The line between before and after. No part of `@k2b/ui/v2` stands on a picture and moves with it. */
export const Divider = () => {
  const t = useMessages();
  const { split, setSplit, view, picture } = useModel();
  const share = () => split() ?? 0.5;
  const length = () => picture().width * view.view().zoom;
  const move = drag(() => {
    const start = share();
    return {
      move: (dx) => setSplit(clamp(start + dx / length())),
      end: () => {},
      cancel: () => setSplit(start),
    };
  });
  const keys = (event: KeyboardEvent) => {
    const by = event.shiftKey ? 0.1 : 0.02;
    const next = { ArrowLeft: share() - by, ArrowRight: share() + by, Home: 0, End: 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setSplit(clamp(next));
  };
  return (
    <div
      class="luma-divider"
      style={{
        transform: `translate(${view.view().x + share() * length()}px, ${view.view().y}px)`,
        height: `${picture().height * view.view().zoom}px`,
      }}
    >
      <span class="luma-tag" data-side="before">
        {t().before}
      </span>
      <span class="luma-tag" data-side="after">
        {t().after}
      </span>
      <div
        class="luma-divider-grip"
        role="slider"
        tabindex="0"
        aria-label={t().divider}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share() * 100)}
        {...{ [ownDrag]: "" }}
        onPointerDown={move}
        onKeyDown={keys}
      />
    </div>
  );
};
