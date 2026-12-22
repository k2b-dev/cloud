import { hydrate } from "solid-js/web";
import { PeriodRecipe } from "./v2-period-recipe.fixture";

const root = document.getElementById("root")!;
hydrate(() => <PeriodRecipe scene={root.dataset.scene ?? ""} />, root);
root.dataset.hydrated = "";
