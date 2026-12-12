import { hydrate, render } from "solid-js/web";
import { RecordHeadStepsFixture, type RecordHeadStepsProps } from "./v2-record-head-steps.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The fixture's props, set before this script runs. */
    __recordHeadSteps?: RecordHeadStepsProps;
  }
}

// Draws the head in #root, or hydrates what the server sent there.
const root = document.getElementById("root");
if (!root) throw new Error("record-head-steps: #root is missing");
const props = window.__recordHeadSteps ?? {};
if (root.firstChild) hydrate(() => <RecordHeadStepsFixture {...props} />, root);
else render(() => <RecordHeadStepsFixture {...props} />, root);
window.__k2Mounted = true;
