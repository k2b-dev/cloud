import { hydrate } from "solid-js/web";
import { DateDisabledFixture } from "./v2-date-disabled.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <DateDisabledFixture />, root);
