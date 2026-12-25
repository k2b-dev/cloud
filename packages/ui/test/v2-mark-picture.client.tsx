import { render } from "solid-js/web";
import { Mark, Preview } from "../src/v2";
import { RecordMark } from "../src/v2/marks";

// Every part that lays a picture over its symbol, once with a picture that is half transparent and once with one
// that is no picture.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("mark picture: #root is missing");

// the test answers these addresses, so it decides when a picture arrives
const half = "https://mark-picture.test/half.png";
const broken = "https://mark-picture.test/broken.png";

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
