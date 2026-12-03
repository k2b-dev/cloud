import { Button, useLocale } from "@k2b/ui";
import { copyHandle } from "./CodeRefusalNotice";
import { codePageMessages } from "./messages";

/**
 * "· Handle code-7k2q9m4xwt [Copy]" after the account's name: the normal Code page and Administration › Code show the
 * same non-secret handle. It follows the sentence without a space, so a no-break space keeps the separator on the
 * sentence's line and no line starts with "·". "Handle" may end that line or move down; the handle and its Copy button
 * stay together and never split. The handle takes the head line's muted colour, as in the mockup.
 */
export function CodeAccountHandle(props: { handle: string }) {
  const locale = useLocale();
  const t = () => codePageMessages.resolve([locale()]).t;
  return (
    <>
      <span aria-hidden="true">{"\u00a0·"}</span> <span class="whitespace-nowrap">{t().handle}</span>{" "}
      <span class="inline-flex items-center gap-x-1 whitespace-nowrap">
        <code data-code-handle="" class="text-[0.92em]">
          {props.handle}
        </code>
        <Button type="button" variant="text" size="sm" aria-label={t().copyHandle} onClick={() => void copyHandle(props.handle, t())}>
          <i class="ti ti-copy" aria-hidden="true" />
          {t().copy}
        </Button>
      </span>
    </>
  );
}
