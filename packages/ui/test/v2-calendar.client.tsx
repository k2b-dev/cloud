import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-calendar.fixture";

hydrate(() => <Fixture />, document.getElementById("root")!);
document.body.dataset.hydrated = "";
