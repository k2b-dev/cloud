import { hydrate } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { LinesFixture, type LinesSnapshot } from "./v2-table-lines.fixture";

declare global {
  interface Window {
    __linesSnapshot: LinesSnapshot;
    __linesReady?: boolean;
    /** Changes the table as an answer of the server does. */
    __lines: { rows: (count: number) => void; without: (title: string | undefined) => void };
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("table lines: #root is missing");
if (location.search.includes("attach")) attachWorkspaces();
else hydrate(() => <LinesFixture {...window.__linesSnapshot} />, root);
window.__linesReady = true;
