import { layerNumber } from "../layers";
import type { EditState, Mark } from "../state";
import type { EditorMessages } from "./messages";

export type MarkTool = Mark["tool"];
type ToolFace = {
  tool: MarkTool;
  icon: string;
  /** The key that chooses the tool. */
  key: string;
  /** How much wider than a line of the same size: text is as high as six lines, and a marker covers a line of writing. */
  times: number;
};
export const markTools: readonly ToolFace[] = [
  { tool: "pen", icon: "pencil", key: "p", times: 1 },
  { tool: "highlighter", icon: "highlight", key: "m", times: 3.2 },
  { tool: "arrow", icon: "arrow-up-right", key: "a", times: 1 },
  { tool: "rect", icon: "square", key: "r", times: 1 },
  { tool: "ellipse", icon: "circle", key: "e", times: 1 },
  { tool: "text", icon: "typography", key: "t", times: 6 },
];
export const faceOf = (tool: MarkTool): ToolFace => markTools.find((face) => face.tool === tool)!;

/** Strong colors that are seen on a photo, and what they are called. */
export const markColors = [
  { color: "#dc2626", name: "red" },
  { color: "#f59e0b", name: "yellow" },
  { color: "#16a34a", name: "green" },
  { color: "#2563eb", name: "blue" },
  { color: "#09090b", name: "black" },
  { color: "#ffffff", name: "white" },
] as const satisfies readonly { color: string; name: keyof EditorMessages }[];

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
  const alone = state.marks.filter(({ tool }) => tool === mark.tool).length < 2;
  return alone ? t[mark.tool] : `${t[mark.tool]} ${layerNumber(state, mark)}`;
};
