import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import Directory from "./Directory.island";

const root = document.getElementById("root")!;
// Cloud's shell answers links, Back and Forward before the islands of the page.
installPageSwap();
const props = JSON.parse(document.getElementById("fixture")!.textContent!);
// @k2b/ssr mounts an island afresh over its server markup (packages/ssr/src/mount.ts).
const heading = props.initialContact ? "h1" : '[data-k2-part="Empty"] h2, [data-detail-empty] [data-k2-part="Empty"]';
const title = () => root.querySelector(heading)?.textContent;
const initial = title();
root.replaceChildren();
render(
  () => (
    <LocaleProvider locale="de">
      <Directory {...props} />
    </LocaleProvider>
  ),
  root,
);
if (!initial || initial !== title()) throw new Error("Contact title changed at mount");
root.dataset.mounted = "true";
