import { createSignal, onCleanup, onMount } from "solid-js";
import { suppressTextSelection } from "../internal/text-selection";
import { drawingToSvg, type SignatureDrawing, type SignaturePoint, type SignatureValue, strokeOutline, svgToDrawing } from "./signature";

/** Points closer than this add only path length. */
const MIN_POINT_DISTANCE = 1.2;
const EMPTY_SPACE = { x: 0, y: 0, width: 600, height: 200 };

const drawingOf = (value: SignatureValue | null): SignatureDrawing =>
  (value?.kind === "drawn" ? svgToDrawing(value.svg) : null) ?? { ...EMPTY_SPACE, strokes: [] };

type DrawingSpace = Omit<SignatureDrawing, "strokes">;
export function createSignaturePad(options: {
  initial: SignatureValue | null;
  element: () => SVGSVGElement | undefined;
  editable: () => boolean;
  size: number;
  allowDot: boolean;
  onStroke?: () => void;
  onTap?: () => void;
  onInterrupt?: () => void;
}) {
  const [drawing, setDrawing] = createSignal(drawingOf(options.initial));
  const [live, setLive] = createSignal("");
  const [active, setActive] = createSignal(false);
  // Store one rectangle per added stroke. Undo can then restore the scale
  // used before a rotation without duplicating any path.
  const history: DrawingSpace[] = [];
  const drawnValue = (): SignatureValue | null => {
    const markup = drawingToSvg(drawing());
    return markup ? { kind: "drawn", svg: markup } : null;
  };
  let stroke: {
    pointerId: number;
    pointerType: string;
    points: SignaturePoint[];
    time: number;
    releaseTextSelection: () => void;
  } | null = null;
  /** Drops the stroke in progress without keeping its ink. */
  const abortStroke = () => {
    if (!stroke) return;
    const { pointerId, releaseTextSelection } = stroke;
    stroke = null;
    setActive(false);
    releaseTextSelection();
    setLive("");
    const svg = options.element();
    if (svg?.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId);
  };
  const toPoint = (event: PointerEvent): { x: number; y: number } | null => {
    const svg = options.element();
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    if (!options.allowDot) {
      const area = svg.getBoundingClientRect();
      if (event.clientX < area.left || event.clientX > area.right || event.clientY < area.top || event.clientY > area.bottom) return null;
    }
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return Number.isFinite(point.x + point.y) ? { x: point.x, y: point.y } : null;
  };
  const addPoint = (event: PointerEvent, force = false) => {
    if (!stroke) return;
    const position = toPoint(event);
    if (!position) return;
    const previous = stroke.points[stroke.points.length - 1];
    const distance = previous ? Math.hypot(position.x - previous.x, position.y - previous.y) : 0;
    if (previous && distance < MIN_POINT_DISTANCE && !force) return;
    let pressure: number;
    if (event.pointerType === "pen" && event.pressure > 0) {
      pressure = event.pressure;
    } else {
      // Without real pressure, faster movement draws a thinner line, as ink does.
      const elapsed = Math.max(1, event.timeStamp - stroke.time);
      const target = Math.min(1, Math.max(0.3, 1.1 - (distance / elapsed) * 0.3));
      pressure = previous ? previous.pressure * 0.6 + target * 0.4 : 0.6;
    }
    stroke.time = event.timeStamp;
    stroke.points.push({ ...position, pressure });
  };
  /**
   * The drawing space after a stroke. It stays as it is while the ink lies inside it. Ink beyond it, drawn after the
   * pad changed its shape (a rotated phone, a resized window, a drawing from another device), grows the space to the
   * whole visible pad: the stored SVG then holds everything the signer saw, and the ink on the pad does not move.
   */
  const spaceAfter = (points: readonly SignaturePoint[]): Omit<SignatureDrawing, "strokes"> => {
    const { strokes: _, ...space } = drawing();
    const svg = options.element();
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return space;
    const box = svg.getBoundingClientRect();
    const inverse = matrix.inverse();
    const start = new DOMPoint(box.left, box.top).matrixTransform(inverse);
    const end = new DOMPoint(box.right, box.bottom).matrixTransform(inverse);
    // Ink reaches half the widest stroke past its points; what lies outside the pad was never visible and does not count.
    const reach = options.size / 2;
    let left = end.x;
    let top = end.y;
    let right = start.x;
    let bottom = start.y;
    for (const point of points) {
      left = Math.min(left, Math.max(start.x, point.x - reach));
      top = Math.min(top, Math.max(start.y, point.y - reach));
      right = Math.max(right, Math.min(end.x, point.x + reach));
      bottom = Math.max(bottom, Math.min(end.y, point.y + reach));
    }
    if (left >= space.x && top >= space.y && right <= space.x + space.width && bottom <= space.y + space.height) return space;
    const x = Math.min(space.x, start.x);
    const y = Math.min(space.y, start.y);
    return {
      x,
      y,
      width: Math.max(space.x + space.width, end.x) - x,
      height: Math.max(space.y + space.height, end.y) - y,
    };
  };
  const startStroke = (event: PointerEvent) => {
    // Only the primary contact draws: not a mouse's other buttons, a pen's barrel button, or its eraser.
    const svg = options.element();
    if (!options.editable() || !svg || (event.button !== 0 && !(event.button === -1 && event.pointerType !== "mouse"))) return;
    // A pen takes over from a touch that is still down, such as a palm resting on a tablet.
    if (stroke?.pointerType === "touch" && event.pointerType === "pen") abortStroke();
    if (stroke) return;
    event.preventDefault();
    try {
      // Capture keeps the stroke when the pointer leaves the pad; a pointer that already ended cannot be captured.
      svg.setPointerCapture(event.pointerId);
    } catch {}
    if (drawing().strokes.length === 0) {
      // An empty pad adopts its current size, so one drawing unit is one CSS pixel while drawing.
      const box = svg.getBoundingClientRect();
      setDrawing({ x: 0, y: 0, width: Math.max(1, box.width), height: Math.max(1, box.height), strokes: [] });
    }
    stroke = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      points: [],
      time: event.timeStamp,
      releaseTextSelection: suppressTextSelection(event.pointerId),
    };
    setActive(true);
    addPoint(event, true);
    if (options.allowDot) setLive(strokeOutline(stroke.points, options.size));
  };
  const moveStroke = (event: PointerEvent) => {
    if (stroke?.pointerId !== event.pointerId) return;
    event.preventDefault();
    const events = event.getCoalescedEvents?.() ?? [];
    for (const sample of events.length > 0 ? events : [event]) addPoint(sample);
    if (stroke.points.length > 1) setLive(strokeOutline(stroke.points, options.size));
  };
  const endStroke = (event: PointerEvent) => {
    if (!stroke || stroke.pointerId !== event.pointerId) return;
    addPoint(event, false);
    const { points, releaseTextSelection } = stroke;
    const outline = strokeOutline(points, options.size);
    stroke = null;
    setActive(false);
    releaseTextSelection();
    setLive("");
    if (!options.allowDot && points.length < 2) return options.onTap?.();
    if (!outline) return;
    const { strokes: _, ...before } = drawing();
    history.push(before);
    const space = spaceAfter(points);
    setDrawing((current) => ({ ...space, strokes: [...current.strokes, outline] }));
    options.onStroke?.();
  };
  // A cancelled pointer (an OS gesture, palm rejection) or lost capture is not a finished stroke.
  const cancelStroke = (event: PointerEvent) => {
    if (stroke?.pointerId !== event.pointerId) return;
    abortStroke();
    options.onInterrupt?.();
  };

  onMount(() => {
    const interrupt = () => {
      if (!stroke) return;
      abortStroke();
      options.onInterrupt?.();
    };
    window.addEventListener("blur", interrupt);
    onCleanup(() => window.removeEventListener("blur", interrupt));
  });
  onCleanup(abortStroke);
  const undo = () => {
    const earlier = history.pop();
    setDrawing((current) => ({ ...(earlier ?? current), strokes: current.strokes.slice(0, -1) }));
  };
  const reset = (value: SignatureValue | null) => {
    abortStroke();
    history.length = 0;
    setDrawing(drawingOf(value));
  };
  return { drawing, live, active, drawnValue, reset, undo, startStroke, moveStroke, endStroke, cancelStroke, abortStroke };
}
