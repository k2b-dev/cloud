import { Notice } from "@k2b/ui/v2";
import { For, Match, Show, Switch } from "solid-js";
import { outputSize } from "../geometry";
import type { TextFont } from "../state";
import { type FailureCode, openingText, savingText } from "./errors";
import { fontNames } from "./marks";
import { useMessages, wordsOf } from "./messages";
import { useModel } from "./model";
import { NotSaved } from "./NotSaved";
import type { Preview } from "./preview";
import type { Handover } from "./saving";

/** Why the file of one way out is not there, and another try of the same. */
const Unfinished = (props: { way: Handover }) => {
  const t = useMessages();
  const { photo, session, saving, canSave, output, area, setArea, marking, fonts } = useModel();
  // Neither changes for this message.
  const { way } = props;
  const words = () => wordsOf(t(), way.isSave());
  /** Whether the caller gets the photo. No setting changes its size or its format then. */
  const isStored = () => way === saving;
  const refused = () => {
    const failure = way.failure();
    return failure?.code === "refused" ? failure : undefined;
  };
  const unmade = () => {
    const failure = way.failure();
    return failure && failure.code !== "refused" && failure.code !== "no-font" ? failure : undefined;
  };
  const retry = () => ({ label: t().retry, onClick: () => void way.run() });
  type Action = { label: string; onClick: () => void };
  /** An export beside a save is not needed to keep anything, so the person can leave it at that. */
  const orLeaveIt = (action: Action): readonly [Action] | readonly [Action, Action] =>
    canSave() && !isStored() ? [action, { label: t().dismiss, onClick: way.dismiss }] : [action];
  /** With this format, another try fails as well. In the area with the formats, the person is there already. */
  const wayOn = (code: FailureCode) =>
    code === "cannot-encode" && !isStored() && area() !== "export"
      ? { label: t().chooseFormat, onClick: () => setArea("export") }
      : retry();
  /** Puts the size into the settings, as if the person had chosen it there, and exports. */
  const inSmaller = (maxEdge: number) => {
    const size = outputSize(photo, session.state(), maxEdge);
    return {
      label: words().smaller(size),
      onClick: () => {
        output.size.limitEdge(Math.max(size.width, size.height));
        void way.run();
      },
    };
  };
  const inOldFont = () => ({
    label: words().inOldFont,
    onClick: () => {
      marking.keepFonts();
      void way.run();
    },
  });
  const kept = () => (session.unsaved() ? t().editsKept : "");
  return (
    <Switch>
      <Match when={refused()}>
        {(failure) => (
          <Notice tone="bad" title={words().failed} actions={orLeaveIt(retry())}>
            {failure().reason || t().refused} {kept()}
          </Notice>
        )}
      </Match>
      <Match when={unmade()}>
        {(failure) => {
          const smaller = () => (isStored() ? undefined : failure().maxEdge);
          return (
            <Notice tone="bad" title={words().failed} actions={orLeaveIt(smaller() ? inSmaller(smaller()!) : wayOn(failure().code))}>
              {savingText(t(), failure().code, way.isSave())} {isStored() && failure().maxEdge ? t().smallerInExport : ""} {kept()}
            </Notice>
          );
        }}
      </Match>
      <Match when={way.failure()?.code === "no-font"}>
        <Notice tone="bad" title={words().failed} actions={fonts.canGiveUp() ? [retry(), inOldFont()] : orLeaveIt(retry())}>
          {fonts
            .missing()
            .map((font) => t().fontNotLoaded({ font: t()[fontNames[font]] }))
            .join(" ")}{" "}
          {fonts.canGiveUp() ? t().fontKept : t().chooseOtherFont}
        </Notice>
      </Match>
    </Switch>
  );
};

/** What did not work, over the photo and with a way on. */
export const Problems = (props: { preview?: Preview }) => {
  const t = useMessages();
  const { saving, exporting, pictures, marking, fonts } = useModel();
  const noFont = () => [saving, exporting].some((way) => way.failure()?.code === "no-font");
  /** The font of the next text, unless a text on the photo says the same already. */
  const noFontToWrite = () => {
    const missing = marking.fonts.missing();
    return missing && !fonts.missing().includes(missing) ? missing : undefined;
  };
  /** What a person can do about a font of the photo besides another try. */
  const wayOnWithout = () => (fonts.canGiveUp() ? t().fontKept : t().chooseOtherFont);
  const named = (font: TextFont) => t().fontNotLoaded({ font: t()[fontNames[font]] });
  return (
    <div class="luma-problems" role="status">
      <Unfinished way={saving} />
      <Unfinished way={exporting} />
      <NotSaved pictures={pictures} />
      <Show when={!noFont()}>
        <For each={fonts.missing()}>
          {(font) => (
            <Notice
              tone="bad"
              title={named(font)}
              actions={
                fonts.canGiveUp()
                  ? [
                      { label: t().retry, onClick: fonts.retry },
                      { label: t().keepOldFont, onClick: marking.keepFonts },
                    ]
                  : [{ label: t().retry, onClick: fonts.retry }]
              }
            >
              {wayOnWithout()}
            </Notice>
          )}
        </For>
      </Show>
      <Show when={noFontToWrite()}>
        {(missing) => (
          <Notice
            tone="bad"
            title={named(missing())}
            actions={[
              { label: t().retry, onClick: () => marking.fonts.need(missing()) },
              { label: t().dismiss, onClick: marking.fonts.stop },
            ]}
          >
            {t().chooseOtherFont}
          </Notice>
        )}
      </Show>
      <Show when={marking.fonts.waiting() || fonts.waiting()}>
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
