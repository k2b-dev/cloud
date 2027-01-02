import { connectionMessages } from "@k2b/cloud/browser";
import { Field, Text, useLocale } from "@k2b/ui/v2";
import { cut, MOST } from "./failure";

/**
 * Why a step failed, above the button that starts it. Its room is there from the start: as high as the longest of
 * the sentences that can stand here (`known`, the lost connection, and the server's own words cut to one length), so
 * the button keeps its place whichever of them comes.
 */
export function FailedLine(props: { words: string | null | undefined; known: readonly string[]; ref?: (element: HTMLDivElement) => void }) {
  const locale = useLocale();
  const room = () => [...props.known, connectionMessages.resolve([locale()]).t.unreachable, "nnnnn ".repeat(Math.ceil(MOST / 6)).trim()];
  return (
    <Field.Swap
      shown={props.words ? "failed" : "quiet"}
      versions={{
        failed: (
          <div ref={props.ref}>
            <Text tone="bad" icon="alert-circle" title={props.words && cut(props.words) !== props.words ? props.words : undefined}>
              {cut(props.words ?? "")}
            </Text>
          </div>
        ),
        quiet: null,
        ...Object.fromEntries(room().map((words, at) => [`room-${at}`, <Text icon="alert-circle">{words}</Text>])),
      }}
    />
  );
}
