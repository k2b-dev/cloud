import type { JSX } from "solid-js";
import type { Calendar } from "./calendar";
import type { Day } from "./days";
import type { ViewName } from "./steps";
import type { WheelUse } from "./wheel";
import type { Point, Stretch } from "./zoom";

/**
 * What the parts of the calendar share. A view draws one picture and offers this small interface; dragging, creating,
 * menus and the keyboard are written once on top of it. `calendar.ts` holds the state, `views/index.ts` lists the views.
 */

/** A place in the picture: a day, and in the hours the minute of that day as well. */
export type Spot = { readonly day: Day; readonly minute?: number };

/** A stretch of the picture: whole days, or minutes of one day. `to` is exclusive. */
export type Extent = { readonly day: Day; readonly days?: number; readonly from?: number; readonly to?: number };

export type ViewHandle = {
  /**
   * Brings `calendar.from()` to its place, which is set already. `glide` only when it is near; a view that cannot glide
   * jumps. In the hours `minute` is the time to scroll to as well, and "now" the place where they open today. A motion
   * under way is taken over from where it is.
   * With `jump` the view also takes the height of its rows or hours anew: a movement that ended just now can have left another.
   */
  show: (how: "glide" | "jump", minute?: number | "now") => void;
  /**
   * The place under a point of the window. Outside of the days this is the closest one, or nothing with `exact`, which a
   * click and the "+" under the pointer need.
   */
  spotAt: (at: Point, exact?: boolean) => Spot | undefined;
  /** Where an extent is drawn, in px of the window: its first piece when it goes over several rows, nothing outside. */
  rectOf: (extent: Extent) => DOMRect | undefined;
  /**
   * The element that a mark on an extent belongs into, so that it goes along with the picture and lies below the entries:
   * the day for a time, and for days the row that `rectOf` answers with. Without it nothing is marked in this view.
   */
  layerOf?: (extent: Extent) => HTMLElement | undefined;
  /**
   * Something is held at this point: rolls on when it is close to an edge (`edge.ts`). Called in every frame; true when
   * the picture moved, so that the target is worked out again. Without a point no edge counts, and the next one begins
   * with its wait: before every drag, and while the pointer is beside the calendar.
   */
  rollAt: (at: Point | undefined, frame: { time: number; ms: number }) => boolean;
  /** Moves as little as possible until a place is in the picture, such as the day the keyboard went to. */
  reveal: (spot: Spot) => void;
  /** The keyboard goes to this time of the chosen day, which was clicked. Only the hours have times. */
  stand?: (minute: number) => void;
  /**
   * Brings a change of height to its end at once, so that a click in the middle of it counts for the final picture. A
   * glide to another page goes on: `show` takes it over from where it is. With `there` it ends as well, and the picture
   * stands where it was going, because zooming and another step begin from there.
   */
  finish: (there?: boolean) => void;
  /** What the wheel does here besides scrolling. */
  readonly wheel?: WheelUse;
  /** Where the height of the rows or the hours can be stretched. */
  readonly stretch?: Stretch;
};

/** A view draws with the calendar's state and hands over its handle once its elements are in the document. */
export type ViewProps = { calendar: Calendar; ready: (handle: ViewHandle) => void };

export type ViewEntry = {
  readonly name: ViewName;
  readonly view: (props: ViewProps) => JSX.Element;
};
