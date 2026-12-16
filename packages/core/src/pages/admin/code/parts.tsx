import { Bar, Empty, Failed, Path, Text, useLocale } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { type CodeAreaQuery, type CodeAreaSection, codeAreaHref } from "./area";
import { type CodeAdminMessages, codeAdminMessages } from "./messages";

export const useCodeText = (): (() => CodeAdminMessages) => {
  const locale = useLocale();
  return () => codeAdminMessages.resolve([locale()]).t;
};

/** The head of a Code section: where it stands ("Code › Automationen") and its deeds. */
export function CodeHead(props: { section: CodeAreaSection; start?: JSX.Element; end?: JSX.Element }) {
  const t = useCodeText();
  return (
    <Bar
      start={
        props.start ?? (
          <Path label={t().area} items={[{ label: t().area, href: codeAreaHref({}) }, { label: t().sectionLabel({ s: props.section }) }]} />
        )
      }
      end={props.end}
    />
  );
}

/** Data that failed to load once, in its place; the way out reloads the same address. */
export function LoadFailed(props: { text?: string }) {
  const t = useCodeText();
  return <Failed text={props.text ?? t().loadFailSub} onRetry={() => window.location.reload()} />;
}

/** An entry the address names that no longer exists, with the way back to its list. */
export function Missing(props: { text: string; back: CodeAreaQuery }) {
  const t = useCodeText();
  return <Empty fill icon="search-off" text={props.text} action={{ label: t().backToList, href: codeAreaHref(props.back) }} />;
}

/** One quiet sentence under the head that says what a section is for, where the section needs one. */
export function Lead(props: { children: string }) {
  return <Text muted>{props.children}</Text>;
}
