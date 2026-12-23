import { hydrate } from "solid-js/web";
import { PeriodForm } from "./v2-period.fixture";

hydrate(() => <PeriodForm locale={document.documentElement.lang} />, document.getElementById("root")!);
document.documentElement.dataset.hydrated = "";
