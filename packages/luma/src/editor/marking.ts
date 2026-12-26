import { announce } from "@k2b/ui/v2";
import { batch, createMemo, createSignal } from "solid-js";
import type { Size } from "../geometry";
import { fitText, layerAt, moveLayer, nextLayerId, placeLayer, putLayer, raiseLayer, removeLayer } from "../layers";
import type { EditState, Mark, Point, TextMark } from "../state";
import { emptyField, type MarkTool, markColors, markName, markSizes, sizeOf, widthOf } from "./marks";
import { useMessages } from "./messages";
import type { Place } from "./place";
import type { Change, Session } from "./session";
import type { EditorView } from "./view";

/** The tool, its color and size, the mark that is selected, and everything a person does with marks. */
export const createMarking = (photo: Size, session: Session, place: Place, view: EditorView) => {
  const t = useMessages();
  const { state, committed } = session;
  const [tool, setTool] = createSignal<MarkTool>("arrow");
  const [color, setColor] = createSignal<string>(markColors[0].color);
  const [size, setSize] = createSignal(1);
  const [chosen, setChosen] = createSignal<number>();
  /** The text in the field on the photo, as it was when the field opened. */
  const [writing, setWriting] = createSignal<TextMark>();
  const selected = createMemo(() => state().marks.find(({ id }) => id === chosen()));
  let frame: HTMLElement | undefined;

  const nameOf = (mark: Mark) => markName(t(), state(), mark);
  const find = (id: number) => state().marks.find((mark) => mark.id === id);
  const put = (mark: Mark) => (state: EditState) => putLayer(state, mark);
  const selectedNow = (change: (mark: Mark, state: EditState) => Mark) => (state: EditState) => {
    const mark = state.marks.find(({ id }) => id === chosen());
    return mark ? putLayer(state, change(mark, state)) : state;
  };
  /** A new mark on top of all others. */
  const fresh = (points: readonly Point[]): Mark => {
    const base = { id: nextLayerId(committed()), points, color: color(), width: widthOf(tool(), size()) };
    const now = tool();
    return now === "text" ? { ...base, tool: now, text: "" } : { ...base, tool: now };
  };
  /** Selects a mark, and lets the arrow keys move it at once. */
  const hold = (id: number) => {
    session.settle();
    setChosen(id);
    frame?.focus({ preventScroll: true });
  };
  const write = (mark: TextMark) =>
    batch(() => {
      session.settle();
      setChosen(undefined);
      setWriting(mark);
    });
  /** Opens the field for a new text, in the picture as a whole. */
  const writeNew = (mark: TextMark) => {
    const font = (mark.width * Math.max(photo.width, photo.height)) / 1000;
    write(fitText(state(), mark, photo, emptyField(font * place.scale()) / place.scale()));
  };
  /** Closes the field for text and keeps what stands in it, or what stood there before. */
  const finish = (kept = true) => {
    const mark = writing();
    if (!mark) return;
    batch(() => {
      if (kept) session.settle();
      else session.cancel();
      setWriting(undefined);
    });
    if (find(mark.id)) setChosen(mark.id);
  };
  const sort = (id: number, change: Change) => {
    session.edit(change);
    const { marks } = state();
    const mark = find(id);
    if (mark) announce(t().isAt({ name: nameOf(mark), place: marks.length - marks.indexOf(mark), total: marks.length }));
  };

  return {
    tool,
    setTool: (next: MarkTool) => {
      finish();
      setChosen(undefined);
      setTool(next);
    },
    color: () => selected()?.color ?? color(),
    /** Color and size are those of the next mark, and of the selected one. */
    setColor: (next: string) => {
      setColor(next);
      session.edit(selectedNow((mark) => ({ ...mark, color: next })));
    },
    size: () => {
      const mark = selected();
      return mark ? sizeOf(mark) : size();
    },
    setSize: (next: number) => {
      if (!markSizes[next]) return;
      setSize(next);
      session.edit(selectedNow((mark) => ({ ...mark, width: widthOf(mark.tool, next) })));
    },
    selected,
    /** The mark with a frame around it: selected, visible, and not being written. */
    held: () => {
      const mark = selected();
      return mark?.hidden ? undefined : mark;
    },
    setFrame: (element: HTMLElement | undefined) => {
      frame = element;
    },
    hold,
    release: () => setChosen(undefined),
    nameOf,

    /** The visible mark at a point of the photo. The reach around it is in pixels of the page. */
    at: (point: Point, reach: number): Mark | undefined => {
      const hit = layerAt(state(), point, reach / place.scale(), photo);
      return hit?.tool === "redact" ? undefined : hit;
    },
    /** Starts a mark that follows the pointer. The pen and the marker keep every point, the others end at the last one. */
    draw: (from: Point) => {
      let mark = fresh([from]);
      const isFree = mark.tool === "pen" || mark.tool === "highlighter";
      return (to: readonly Point[]) => {
        setChosen(undefined);
        mark = { ...mark, points: isFree ? [...mark.points, ...to] : [from, ...to.slice(-1)] };
        session.follow(put(mark));
      };
    },
    /** Moves a mark along with the pointer, from where it was. */
    move: (mark: Mark) => (dx: number, dy: number) => {
      const way = place.way(dx, dy);
      setChosen(mark.id);
      session.follow(put(moveLayer(mark, way.x, way.y)));
    },
    /** Shows a change of a mark that the pointer still makes. */
    follow: (mark: Mark) => session.follow(put(mark)),
    /** Changes the selected mark by an arrow key. */
    nudge: (change: (mark: Mark, state: EditState) => Mark) => session.followKeys(selectedNow(change)),
    /** Puts a mark into the middle of what the person sees of the picture, for the keyboard. */
    place: () => {
      const { zoom, x, y } = view.view();
      const { top, right, bottom, left } = view.insets();
      const { width, height } = view.area();
      const picture = place.picture();
      const from = { x: Math.max(left, x), y: Math.max(top, y) };
      const to = { x: Math.min(width - right, x + picture.width * zoom), y: Math.min(height - bottom, y + picture.height * zoom) };
      const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const half = Math.max(24, Math.min(to.x - from.x, to.y - from.y) / 6);
      // An arrow points up and to the right, as its sign does. A line is level, and everything else has a box.
      const rise = { arrow: 1, rect: -1, ellipse: -1, pen: 0, highlighter: 0, text: 0 }[tool()] * half;
      const ends = [
        { x: middle.x - 1.5 * half, y: middle.y + rise },
        { x: middle.x + 1.5 * half, y: middle.y - rise },
      ];
      const mark = fresh((tool() === "text" ? ends.slice(0, 1) : ends).map(place.share));
      if (mark.tool === "text") return writeNew(mark);
      session.edit(put(mark));
      hold(mark.id);
    },

    writing,
    write,
    /** Opens the field for a new text whose corner is at this place of the photo, or as close as it fits. A text before it is finished. */
    writeAt: (point: Point) => {
      session.settle();
      const mark = fresh([point]);
      if (mark.tool === "text") writeNew(mark);
    },
    /** What stands in the field. The text moves back from the edge of the picture as it grows, and stays there. */
    type: (text: string) => {
      const mark = writing();
      if (mark)
        session.follow((state) => (text.trim() ? putLayer(state, fitText(state, { ...mark, text }, photo)) : removeLayer(state, mark.id)));
    },
    finish,
    /** As `finish`, by a key or a press on the photo: the arrow keys then move the text. */
    close: (kept = true) => {
      finish(kept);
      const mark = selected();
      if (mark) hold(mark.id);
    },

    toggleHidden: (id: number) => {
      const mark = find(id);
      if (!mark) return;
      const { hidden, ...shown } = mark;
      session.edit(put(hidden ? shown : { ...mark, hidden: true }));
      announce(hidden ? t().isShown({ name: nameOf(mark) }) : t().isHidden({ name: nameOf(mark) }));
    },
    remove: (id: number) => {
      const mark = find(id);
      if (!mark) return;
      const name = nameOf(mark);
      session.edit((state) => removeLayer(state, id));
      if (chosen() === id) setChosen(undefined);
      announce(t().isRemoved({ name }));
    },
    raise: (id: number, by: 1 | -1) => sort(id, (state) => raiseLayer(state, id, by)),
    /** Puts a mark at a place in the list, counted from the top. */
    drop: (id: number, fromTop: number) => sort(id, (state) => placeLayer(state, id, fromTop)),
    clear: () => {
      setChosen(undefined);
      session.edit((state) => ({ ...state, marks: [] }));
      announce(t().allRemoved);
    },
  };
};
export type Marking = ReturnType<typeof createMarking>;
