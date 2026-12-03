import { renderToString } from "solid-js/web";
import { NoticeRowFixture, type NoticeRowScene } from "./notice-row-island.fixture";

/** The row as the server sends it. */
export const render = (scene: NoticeRowScene) => renderToString(() => <NoticeRowFixture {...scene} />);
