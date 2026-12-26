import { Notice } from "@k2b/ui/v2";
import { Match, Show, Switch } from "solid-js";
import { outputSize } from "../geometry";
import { type FailureCode, openingText, savingText } from "./errors";
import { fontNames } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { NotSaved } from "./NotSaved";
import type { Preview } from "./preview";

/** What did not work, over the photo and with a way on. */
export const Problems = (props: { preview?: Preview }) => {
  const t = useMessages();
  const { photo, session, saving, output, area, setArea, pictures, marking } = useModel();
  const { fonts } = marking;
  const refused = () => {
    const failure = saving.failure();
    return failure?.code === "refused" ? failure : undefined;
  };
  const unmade = () => {
    const failure = saving.failure();
    return failure && failure.code !== "refused" ? failure : undefined;
  };
  /** With this format, another try fails as well. In the area with the formats, the person is there already. */
  const wayOn = (code: FailureCode) =>
    code === "cannot-encode" && area() !== "export" ? { label: t().chooseFormat, onClick: () => setArea("export") } : retry();
  const kept = () => (session.unsaved() ? t().editsKept : "");
  const retry = () => ({ label: t().retry, onClick: () => void saving.save() });
  /** Puts the size into the output settings, as if the person had chosen it there, and saves. */
  const saveSmaller = (maxEdge: number) => {
    const size = outputSize(photo, session.state(), maxEdge);
    return {
      label: t().saveSmaller(size),
      onClick: () => {
        output.size.limitEdge(Math.max(size.width, size.height));
        void saving.save();
      },
    };
  };
  return (
    <div class="luma-problems" role="status">
      <Switch>
        <Match when={refused()}>
          {(failure) => (
            <Notice tone="bad" title={t().notSaved} actions={[retry()]}>
              {failure().reason || t().refused} {kept()}
            </Notice>
          )}
        </Match>
        <Match when={unmade()}>
          {(failure) => {
            const smaller = () => failure().maxEdge;
            return (
              <Notice tone="bad" title={t().notSaved} actions={[smaller() ? saveSmaller(smaller()!) : wayOn(failure().code)]}>
                {savingText(t(), failure().code)} {kept()}
              </Notice>
            );
          }}
        </Match>
      </Switch>
      <NotSaved pictures={pictures} />
      <Show when={fonts.missing()}>
        {(missing) => (
          <Notice
            tone="bad"
            title={t().fontNotLoaded({ font: t()[fontNames[missing().font]] })}
            actions={[
              { label: t().retry, onClick: () => missing().again() },
              { label: t().dismiss, onClick: fonts.dismiss },
            ]}
          >
            {t().fontKept}
          </Notice>
        )}
      </Show>
      <Show when={fonts.waiting()}>
        <div class="luma-late">
          <Notice tone="neutral">{t().fontLoading}</Notice>
        </div>
      </Show>
      <Show when={props.preview?.failure()}>
        {(code) => (
          <Notice tone="bad" title={t().previewFailed} actions={[{ label: t().retry, onClick: () => props.preview?.draw() }]}>
            {openingText(t(), code())}
          </Notice>
        )}
      </Show>
      <Show when={props.preview?.coarse()}>
        <Notice tone="neutral">{t().coarse}</Notice>
      </Show>
    </div>
  );
};
