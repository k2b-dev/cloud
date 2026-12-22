import { generateHydrationScript, renderToString } from "solid-js/web";
import { PeriodRecipe } from "./v2-period-recipe.fixture";

export const render = (scene: string) => ({
  html: renderToString(() => <PeriodRecipe scene={scene} />),
  script: generateHydrationScript(),
});
