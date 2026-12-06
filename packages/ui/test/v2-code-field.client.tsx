import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-code-field.fixture";

// The code field comes alive on the server's markup (test/v2-code-field.fixture.tsx), with the props it was rendered with.

const root = document.getElementById("root");
if (!root) throw new Error("code-field: #root is missing");
const props = window.__k2CodeProps;
if (!props) throw new Error("code-field: __k2CodeProps is missing");
hydrate(() => <Fixture {...props} />, root);
window.__k2Hydrated = true;
