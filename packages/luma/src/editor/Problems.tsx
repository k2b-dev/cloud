import { Notice } from "@k2b/ui/v2";
import { Match, Show, Switch } from "solid-js";
import { outputSize } from "../geometry";
import { openingText, savingText } from "./errors";
import { useMessages } from "./messages";
import { useModel } from "./model";
import type { Preview } from "./preview";

/** What did not work, over the photo and with a way on. */
export const Problems = (props: { preview?: Preview }) => {
  const t = useMessages();
  const { photo, session, saving, area } = useModel();
  const refused = () => {
    const failure = saving.failure();
    return failure?.code === "refused" ? failure : undefined;
  };
  const unmade = () => {
    const failure = saving.failure();
    return failure && failure.code !== "refused" ? failure : undefined;
  };
  const retry = (maxEdge?: number) => ({
    label: maxEdge ? t().saveSmaller(outputSize(photo, session.state(), maxEdge)) : t().retry,
    onClick: () => void saving.save(maxEdge),
  });
  return (
    <div class="luma-problems" role="status">
      <Switch>
        <Match when={refused()}>
          {(failure) => (
            <Notice tone="bad" title={t().notSaved} actions={[retry()]}>
              {failure().reason || t().refused} {t().editsKept}
            </Notice>
          )}
        </Match>
        <Match when={unmade()}>
          {(failure) => (
            <Notice tone="bad" title={t().notSaved} actions={[retry(failure().maxEdge)]}>
              {savingText(t(), failure().code)} {t().editsKept}
            </Notice>
          )}
        </Match>
      </Switch>
      <Show when={props.preview?.failure()}>
        {(code) => (
          <Notice tone="bad" title={t().previewFailed} actions={[{ label: t().retry, onClick: () => props.preview?.draw() }]}>
            {openingText(t(), code())}
          </Notice>
        )}
      </Show>
      <Show when={props.preview?.coarse() && area() !== "crop"}>
        <Notice tone="neutral">{t().coarse}</Notice>
      </Show>
    </div>
  );
};
