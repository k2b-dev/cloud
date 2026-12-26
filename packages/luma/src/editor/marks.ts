import { layerKind, layerNumber } from "../layers";
import type { EditState, Mark, Shape, ShapeColors, TextFont } from "../state";
import type { EditorMessages } from "./messages";

/** The hand moves the photo and selects marks. All others make one. */
export type MarkTool = "hand" | Mark["tool"];
type ToolFace = {
  tool: MarkTool;
  icon: string;
  /** The key that chooses the tool. */
  key: string;
  /** How much wider than a line of the same size: text is as high as six lines, and a marker covers a line of writing. */
  times: number;
};
export const markTools: readonly ToolFace[] = [
  { tool: "hand", icon: "hand-stop", key: "h", times: 1 },
  { tool: "pen", icon: "pencil", key: "p", times: 1 },
  { tool: "highlighter", icon: "highlight", key: "m", times: 3.2 },
  { tool: "arrow", icon: "arrow-up-right", key: "a", times: 1 },
  { tool: "shape", icon: "square", key: "s", times: 1 },
  { tool: "text", icon: "typography", key: "t", times: 6 },
];
export const faceOf = (tool: MarkTool): ToolFace => markTools.find((face) => face.tool === tool)!;
export const shapeIcons: Record<Shape, string> = {
  rectangle: "square",
  ellipse: "circle",
  triangle: "triangle",
  star: "star",
  heart: "heart",
};
/** The sign of a mark in the list. */
export const iconOf = (mark: Mark): string => (mark.tool === "shape" ? shapeIcons[mark.shape] : faceOf(mark.tool).icon);
export const fontNames = {
  plain: "fontPlain",
  serif: "fontSerif",
  mono: "fontMono",
  handwriting: "fontHandwriting",
  marker: "fontMarker",
  headline: "fontHeadline",
} as const satisfies Record<TextFont, keyof EditorMessages>;

/** Strong colors that are seen on a photo, and what they are called. */
export const markColors = [
  { color: "#dc2626", name: "red" },
  { color: "#f59e0b", name: "yellow" },
  { color: "#16a34a", name: "green" },
  { color: "#2563eb", name: "blue" },
  { color: "#09090b", name: "black" },
  { color: "#ffffff", name: "white" },
] as const satisfies readonly { color: string; name: keyof EditorMessages }[];

export const colorName = (t: EditorMessages, color: string | null): string => {
  const known = markColors.find((other) => other.color === color);
  return known ? t[known.name] : t.none;
};
/**
 * Another color for the line or for the fill of a shape. A shape always has one of the two: when a person takes away the
 * last one, its color goes over to the other.
 */
export const withColor = (colors: ShapeColors, part: keyof ShapeColors, next: string | null): ShapeColors => {
  const other = part === "color" ? "fill" : "color";
  return { ...colors, [part]: next, [other]: colors[other] ?? (next === null ? colors[part] : null) };
};

/** Width of a line in thousandths of the photo's long edge, and the dot that stands for it, in pixels. */
export const markSizes = [
  { width: 3, dot: 4, name: "fine" },
  { width: 6, dot: 7, name: "medium" },
  { width: 11, dot: 11, name: "bold" },
  { width: 18, dot: 15, name: "extraBold" },
] as const satisfies readonly { width: number; dot: number; name: keyof EditorMessages }[];
export const widthOf = (tool: MarkTool, size: number): number => (markSizes[size] ?? markSizes[1]).width * faceOf(tool).times;
/** Width of a field without words, for letters of this size, so that a person sees it and its placeholder fits. */
export const emptyField = (font: number): number => Math.max(44, 2.5 * font);
/** Which of the sizes a mark has, or -1 after a person drew text larger or smaller. */
export const sizeOf = (mark: Mark): number => markSizes.findIndex((_, size) => Math.abs(widthOf(mark.tool, size) - mark.width) < 0.01);

/** Text is called by its words. Everything else has a number once there are several of its kind. */
export const markName = (t: EditorMessages, state: EditState, mark: Mark): string => {
  if (mark.tool === "text") return t.textNamed({ text: mark.text });
  const kind = mark.tool === "shape" ? mark.shape : mark.tool;
  const alone = state.marks.filter((other) => layerKind(other) === kind).length < 2;
  return alone ? t[kind] : `${t[kind]} ${layerNumber(state, mark)}`;
};
