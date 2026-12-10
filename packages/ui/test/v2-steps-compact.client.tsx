import { hydrate } from "solid-js/web";
import { StepsCompactFixture } from "./v2-steps-compact.fixture";

declare global {
  interface Window {
    __stepsCompact?: (compact: boolean) => void;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <StepsCompactFixture />, root);
