import { render } from "solid-js/web";
import { Mark, Preview } from "../src/v2";
import { RecordMark } from "../src/v2/marks";

// Every part that lays a picture over its symbol, once with a picture that is half transparent and once with an
// address that is no picture.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("mark picture: #root is missing");

const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 40 });
const context = canvas.getContext("2d");
if (!context) throw new Error("mark picture: no canvas");
context.fillStyle = "#dc2626";
context.fillRect(20, 0, 20, 40);
const half = canvas.toDataURL("image/png");
const broken = "data:image/png;base64,AAAA";

render(
  () => (
    <>
      {[half, broken].map((image) => (
        <div data-case={image === broken ? "failed" : "shown"}>
          <Mark icon="photo" image={image} kind="PNG" />
          <RecordMark icon="photo" image={image} />
          <Preview icon="photo" label="Logo" image={image} />
        </div>
      ))}
    </>
  ),
  root,
);
window.__k2Mounted = true;
