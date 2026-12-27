import { announce } from "@k2b/ui/v2";
import { batch, createMemo, createSignal } from "solid-js";
import { isFontReady } from "../fonts";
import type { Size } from "../geometry";
import { boxEnd, fitText, layerAt, moveLayer, nextLayerId, placeLayer, putLayer, raiseLayer, removeLayer, shapeTop } from "../layers";
import type { EditState, Mark, Point, Shape, ShapeColors, TextFont, TextMark } from "../state";
import { type ChosenFonts, chooseFont, chosenFont, withArrived } from "./chosenFonts";
import { createFonts } from "./fonts";
import { emptyField, type MarkTool, markColors, markName, markSizes, sizeOf, widthOf } from "./marks";
import { useMessages } from "./messages";
import type { Place } from "./place";
import type { Change, Session } from "./session";
import type { EditorView } from "./view";

/** The tool, its color and size, the mark that is selected, and everything a person does with marks. */
export const createMarking = (
  photo: Size,
  { session, fonts: chosenFonts }: { session: Session; fonts: ChosenFonts },
  place: Place,
  view: EditorView,
) => {
  const t = useMessages();
  const { state, committed } = session;
  const [tool, setTool] = createSignal<MarkTool>("hand");
  const [shape, setShape] = createSignal<Shape>("rectangle");
  const [color, setColor] = createSignal<string>(markColors[0].color);
  /** The colors of the next shape. The color of its line is that of every other mark, unless it has none. */
  const [colors, setColors] = createSignal<ShapeColors>({ color: color(), fill: null });
  const [font, setFont] = createSignal<TextFont>("plain");
  const fonts = createFonts();
  const [size, setSize] = createSignal(1);
  const [chosen, setChosen] = createSignal<number>();
  /** The text in the field on the photo, as it was when the field opened. It counts as selected. */
  const [writing, setWriting] = createSignal<TextMark>();
  const selected = createMemo(() => state().marks.find(({ id }) => id === chosen()));
  /** What color, size and font belong to: the selected mark, or the next one. */
  const kind = () => selected()?.tool ?? tool();
  const shownColors = (): ShapeColors => {
    const mark = selected();
    return mark?.tool === "shape" ? mark : colors();
  };
  const hasSize = () => kind() !== "shape" || shownColors().color !== null;
  let frame: HTMLElement | undefined;

  const nameOf = (mark: Mark) => markName(t(), state(), mark);
  const find = (id: number) => state().marks.find((mark) => mark.id === id);
  const put = (mark: Mark) => (state: EditState) => putLayer(state, mark);
  /** A mark as the last edit left it. A drag and a text start from there with each step, because a font may arrive meanwhile. */
  const last = (mark: Mark): Mark => committed().marks.find(({ id }) => id === mark.id) ?? withArrived(mark);
  /** Shows a change of a mark that the pointer still makes. */
  const follow = (mark: Mark, change: (mark: Mark, state: EditState) => Mark) =>
    session.follow((state) => putLayer(state, change(last(mark), state)));
  const selectedNow = (change: (mark: Mark, state: EditState) => Mark) => (state: EditState) => {
    const mark = state.marks.find(({ id }) => id === chosen());
    return mark ? putLayer(state, change(mark, state)) : state;
  };
  /** A new mark on top of all others. */
  const fresh = (tool: Mark["tool"], points: readonly Point[]): Mark => {
    const base = { id: nextLayerId(committed()), points, color: color(), width: widthOf(tool, size()) };
    // In "Plain" until its font is there, if that one is.
    if (tool === "text") return chooseFont({ ...base, tool, text: "", font: "plain" }, font());
    return tool === "shape" ? { ...base, ...colors(), tool, shape: shape(), top: shapeTop(state(), photo) } : { ...base, tool };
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
      setChosen(mark.id);
      setWriting(mark);
    });
  /**
   * Opens the field for a new text, in the picture as a whole. It never waits for the font: the next key is a letter already, and
   * a phone opens its keyboard only within the tap itself.
   */
  const writeNew = (mark: TextMark) => {
    const letters = (mark.width * Math.max(photo.width, photo.height)) / 1000;
    write(fitText(state(), mark, photo, emptyField(letters * place.scale()) / place.scale()));
    // A file that failed before gets another try.
    fonts.need(font());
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
    if (!find(mark.id)) setChosen(undefined);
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
      fonts.stop();
      // While the person looks for a place to write, its file is on the way.
      if (next === "text") fonts.need(font());
    },
    /** Takes the hand, as when a person comes to this area. What is selected stays so. */
    rest: () => {
      setTool("hand");
      fonts.stop();
    },
    kind,
    /** What a person can do now, in a sentence. */
    hint: () => {
      if (selected() && !writing()) return t().selectedHint;
      if (tool() === "hand") return t().handHint;
      return tool() === "text" ? t().textHint : t().drawHint;
    },
    /** The shape that was chosen last. */
    shape,
    setShape: (next: Shape) => {
      finish();
      setChosen(undefined);
      setShape(next);
      setTool("shape");
    },
    color: () => selected()?.color ?? color(),
    /** Color and size are those of the next mark, and of the selected one. A text in the field is finished first. */
    setColor: (next: string) => {
      finish();
      setColor(next);
      setColors((colors) => ({ ...colors, color: colors.color && next }));
      session.edit(selectedNow((mark) => ({ ...mark, color: next })));
    },
    /** Line and fill of the next shape, and of the selected one. */
    colors: shownColors,
    setColors: ({ color, fill }: ShapeColors) => {
      finish();
      setColors({ color, fill });
      if (color) setColor(color);
      session.edit(selectedNow((mark) => (mark.tool === "shape" ? { ...mark, color, fill } : mark)));
    },
    fonts,
    font: () => {
      const mark = selected();
      return mark?.tool === "text" ? chosenFont(mark) : font();
    },
    /** The font of the next text, and of the selected one. It may arrive later, see `createChosenFonts`. */
    setFont: (next: TextFont) => {
      finish();
      setFont(next);
      // A font that failed before gets another try when the person chooses it again.
      chosenFonts.retry();
      fonts.stop();
      if (selected()?.tool === "text") session.edit(selectedNow((mark) => (mark.tool === "text" ? chooseFont(mark, next) : mark)));
      else fonts.need(next);
    },
    /** After a font could not be loaded: the texts that wait for it keep theirs, and the next text gets one that works. */
    keepFonts: () => {
      chosenFonts.giveUp();
      fonts.stop();
      setFont((font) => (isFontReady(font) ? font : "plain"));
    },
    /** Whether there is a line or a text that the size could change. */
    hasSize,
    size: () => {
      const mark = selected();
      return mark ? sizeOf(mark) : size();
    },
    setSize: (next: number) => {
      if (!markSizes[next] || !hasSize()) return;
      finish();
      setSize(next);
      session.edit(selectedNow((mark) => ({ ...mark, width: widthOf(mark.tool, next) })));
    },
    selected,
    /** The mark with a frame around it: selected, visible, and not being written. */
    held: () => {
      const mark = selected();
      return mark?.hidden || writing() ? undefined : mark;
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
    draw: (tool: Mark["tool"], from: Point) => {
      let mark = fresh(tool, [from]);
      const isFree = mark.tool === "pen" || mark.tool === "highlighter";
      return (to: readonly Point[]) => {
        setChosen(undefined);
        const ends = mark.tool === "shape" ? to.slice(-1).map((end) => boxEnd(from, end, photo)) : to.slice(-1);
        mark = { ...mark, points: isFree ? [...mark.points, ...to] : [from, ...ends] };
        session.follow(put(mark));
      };
    },
    /** Moves a mark along with the pointer, from where it was. */
    move: (mark: Mark) => (dx: number, dy: number) => {
      const way = place.way(dx, dy);
      setChosen(mark.id);
      follow(mark, (mark) => moveLayer(mark, way.x, way.y));
    },
    follow,
    /** Changes the selected mark by an arrow key. */
    nudge: (change: (mark: Mark, state: EditState) => Mark) => session.followKeys(selectedNow(change)),
    /** Puts a mark into the middle of what the person sees of the picture, for the keyboard. */
    place: () => {
      const now = tool();
      if (now === "hand") return;
      const { zoom, x, y } = view.view();
      const { top, right, bottom, left } = view.insets();
      const { width, height } = view.area();
      const picture = place.picture();
      const from = { x: Math.max(left, x), y: Math.max(top, y) };
      const to = { x: Math.min(width - right, x + picture.width * zoom), y: Math.min(height - bottom, y + picture.height * zoom) };
      const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const half = Math.max(24, Math.min(to.x - from.x, to.y - from.y) / 6);
      // An arrow points up and to the right, as its sign does. A line is level, and everything else has a box.
      const rise = { arrow: 1, shape: -1, pen: 0, highlighter: 0, text: 0 }[now] * half;
      const ends = [
        { x: middle.x - 1.5 * half, y: middle.y + rise },
        { x: middle.x + 1.5 * half, y: middle.y - rise },
      ];
      const mark = fresh(now, (now === "text" ? ends.slice(0, 1) : ends).map(place.share));
      if (mark.tool === "text") return writeNew(mark);
      session.edit(put(mark));
      hold(mark.id);
    },

    writing,
    write,
    /** Opens the field for a new text whose corner is at this place of the photo, or as close as it fits. A text before it is finished. */
    writeAt: (point: Point) => {
      session.settle();
      const mark = fresh("text", [point]);
      if (mark.tool === "text") writeNew(mark);
    },
    /** The text in the field as it is now. Without its words it is no mark of the photo, but the field keeps its look. */
    written: (): TextMark | undefined => {
      const mark = writing();
      const now = mark && (find(mark.id) ?? last(mark));
      return now?.tool === "text" ? now : mark;
    },
    /** What stands in the field. */
    type: (text: string) => {
      const mark = writing();
      if (!mark) return;
      if (text.trim()) follow(mark, (mark) => (mark.tool === "text" ? { ...mark, text } : mark));
      else session.follow((state) => removeLayer(state, mark.id));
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
