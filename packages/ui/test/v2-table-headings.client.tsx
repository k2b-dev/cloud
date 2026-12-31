import { hydrate } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { HeadingsFixture, type HeadingsScene } from "./v2-table-headings.fixture";

declare global {
  interface Window {
    __headings: HeadingsScene & { attach?: boolean };
    __headingsReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("table headings: #root is missing");
const { attach, ...scene } = window.__headings;
if (attach) attachWorkspaces();
else hydrate(() => <HeadingsFixture {...scene} />, root);
window.__headingsReady = true;
