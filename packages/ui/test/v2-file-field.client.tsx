import { hydrate } from "solid-js/web";
import { FileFieldFixture } from "./v2-file-field.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <FileFieldFixture />, root);
