import { hydrate } from "solid-js/web";
import { FigureDetailsFixture } from "./v2-figure-details.fixture";

declare global {
  interface Window {
    __figureLoading?: (loading: boolean) => void;
    __figureTarget?: string;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <FigureDetailsFixture locale={document.documentElement.lang} />, root);
