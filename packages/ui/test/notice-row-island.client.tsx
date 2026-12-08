import { render } from "solid-js/web";
import { NoticeRowFixture, type NoticeRowScene, type NoticeRowState } from "./notice-row-island.fixture";

declare global {
  interface Window {
    noticeRowScene: NoticeRowScene;
    setNoticeRow?: (state: NoticeRowState) => void;
  }
}

// As an island starts in the browser (`@k2b/ssr`): the server's markup gives way to the client's own first render.
const root = document.getElementById("root");
if (!root) throw new Error("island: #root is missing");
root.replaceChildren();
render(
  () => (
    <NoticeRowFixture
      {...window.noticeRowScene}
      expose={(set) => {
        window.setNoticeRow = set;
      }}
    />
  ),
  root,
);
