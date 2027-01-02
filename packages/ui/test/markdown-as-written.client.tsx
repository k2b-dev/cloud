import { Lexer } from "marked";
import { render } from "solid-js/web";
import { AsWrittenFixture, type AsWrittenScene } from "./markdown-as-written.fixture";

declare global {
  interface Window {
    asWritten: { scene: AsWrittenScene; reads: boolean; started?: boolean };
  }
}

const { scene, reads } = window.asWritten;
if (!reads)
  Lexer.prototype.blockTokens = () => {
    throw new Error("Not readable");
  };
// As an island starts in the browser (`@k2b/ssr`): the server's markup gives way to the client's own first render.
const root = document.getElementById("root");
if (!root) throw new Error("island: #root is missing");
root.replaceChildren();
render(() => <AsWrittenFixture {...scene} />, root);
window.asWritten.started = true;
