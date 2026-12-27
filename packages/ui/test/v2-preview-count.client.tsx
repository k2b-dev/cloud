import { render } from "solid-js/web";
import { Preview, type PreviewProps } from "../src/v2";

// `Preview` with a number of photos, in every state and at the widths of a detail column. The pictures are drawn here:
// a white one, a black one and a busy one like a photo, from a fixed seed.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The column's width in pixels, and which cases to show. */
    __k2PreviewCount?: { width: number; cases: string[] };
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("preview count: #root is missing");

const draw = (paint: (context: CanvasRenderingContext2D) => void) => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 480 });
  const context = canvas.getContext("2d")!;
  paint(context);
  return canvas.toDataURL("image/png");
};
const fill = (color: string) =>
  draw((context) => {
    context.fillStyle = color;
    context.fillRect(0, 0, 640, 480);
  });
const busy = draw((context) => {
  let seed = 7;
  const next = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const sky = context.createLinearGradient(0, 0, 0, 300);
  sky.addColorStop(0, "#4f86c6");
  sky.addColorStop(1, "#f4e3c1");
  context.fillStyle = sky;
  context.fillRect(0, 0, 640, 480);
  context.fillStyle = "#54705a";
  context.beginPath();
  context.moveTo(0, 310);
  for (let x = 0; x <= 640; x += 80) context.lineTo(x, 190 + next() * 120);
  context.lineTo(640, 480);
  context.lineTo(0, 480);
  context.fill();
  // leaves, gravel and glints: small light and dark spots, also where the labels stand
  for (let i = 0; i < 4200; i++) {
    context.fillStyle = `hsl(${20 + next() * 110} ${25 + next() * 55}% ${8 + next() * 88}%)`;
    context.beginPath();
    context.ellipse(next() * 640, 300 + next() * 180, 2 + next() * 9, 1 + next() * 5, next() * 3, 0, 7);
    context.fill();
  }
});

// the test answers these addresses, so it decides whether a picture arrives
const slow = "https://preview-count.test/slow.png";
const broken = "https://preview-count.test/broken.png";
const label = "Oak table";
const photo = { label, icon: "photo", color: "#be185d", count: "6 photos" };
const cases: Record<string, PreviewProps> = {
  white: { ...photo, image: fill("#ffffff") },
  "white-kind": { ...photo, image: fill("#ffffff"), kind: "JPG" },
  black: { ...photo, image: fill("#000000") },
  "black-kind": { ...photo, image: fill("#000000"), kind: "JPG" },
  busy: { ...photo, image: busy },
  "busy-kind": { ...photo, image: busy, kind: "JPG" },
  plus: { ...photo, image: busy, count: "+12" },
  "plus-kind": { ...photo, image: busy, kind: "+12" },
  "plus-alone": { ...photo, count: undefined, image: busy, kind: "+12" },
  "kind-only": { ...photo, count: undefined, image: busy, kind: "JPG" },
  "no-colour": { ...photo, color: undefined, image: busy, kind: "JPG" },
  "long-count": {
    ...photo,
    image: busy,
    kind: "JPG",
    count: "1,284 photos of the whole workshop, its garden and the street in front of it",
  },
  "long-kind": { ...photo, image: busy, kind: "Panorama of the whole workshop, its garden and the street in front of it" },
  "long-both": { ...photo, image: busy, kind: "Panorama of the whole workshop", count: "1,284 photos of the whole workshop" },
  none: { ...photo, kind: "JPG" },
  loading: { ...photo, image: slow, kind: "JPG" },
  failed: { ...photo, image: broken, kind: "JPG" },
  empty: { ...photo, emptyText: "No photo yet" },
};

const { width, cases: shown } = window.__k2PreviewCount ?? { width: 320, cases: Object.keys(cases) };

render(
  () => (
    <div style={{ display: "flex", "flex-wrap": "wrap", "align-items": "flex-start" }}>
      {shown.map((name) => (
        <div data-case={name} style={{ width: `${width}px` }}>
          <Preview {...cases[name]!} />
        </div>
      ))}
    </div>
  ),
  root,
);
window.__k2Mounted = true;
