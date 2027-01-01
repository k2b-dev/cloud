import { render } from "solid-js/web";
import { takeOverDrawing } from "./view-handover";
import { type Known, known, Scene, type scenes } from "./view-handover.fixtures";

declare global {
  interface Window {
    /** Brings the view in place of the drawing; done in the step in which it stands, before a frame or a press. */
    viewComes: (name: keyof typeof scenes) => Promise<void>;
    viewKnows: () => Known;
  }
}
const drawing = document.querySelector<HTMLElement>("cloud-chart-drawing")!;
const { swap } = takeOverDrawing(drawing, () => {});
window.viewComes = (name) =>
  new Promise((resolve) =>
    swap(() => {
      const main = drawing.parentElement!;
      drawing.remove();
      render(() => <Scene name={name} side="later" />, main);
      queueMicrotask(resolve);
    }),
  );
window.viewKnows = () => JSON.parse(JSON.stringify(known));
