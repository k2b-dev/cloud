import { renderToString } from "solid-js/web";
import { type AliveScene, Sent } from "./v2-table-alive.fixture";

/** The page's content as the server sends it. */
export const render = (scene: AliveScene) => renderToString(() => <Sent {...scene} />);
