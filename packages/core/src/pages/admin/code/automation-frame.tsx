import { Bar, Canvas, type Tab, Tabs, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { CodeAdminSummary } from "../../../code/admin";
import { automationList, type CodeAreaQuery, codeAreaHref, reviewAddress } from "./area";
import { useCodeText } from "./parts";
import { codeReviewMessages } from "./review-messages";

export function AutomationHead(props: { summary: CodeAdminSummary | null }) {
  const t = useCodeText();
  const locale = useLocale();
  return (
    <Bar
      start={
        <Canvas label={t().sectionLabel({ s: "code" })}>
          <div data-port="automation-title" class="ca ca-title">
            <i class="ti ti-bolt" aria-hidden="true" />
            {t().sectionLabel({ s: "code" })}
            <Show when={props.summary?.approvals}>
              {(n) => (
                <a class="ca-pill" href={codeAreaHref({ sec: "approvals" })}>
                  {n().toLocaleString(locale())} {t().openWord}
                </a>
              )}
            </Show>
          </div>
        </Canvas>
      }
    />
  );
}

export function AutomationTabs(props: {
  id: string;
  query: CodeAreaQuery;
  version?: string;
  review?: readonly Tab[];
  decided?: boolean;
  pending: boolean;
}) {
  const t = useCodeText(),
    locale = useLocale(),
    r = () => codeReviewMessages.resolve([locale()]).t;
  const q = props.query;
  const list = automationList(q, props.decided);
  const link = (tab?: "runs" | "versions") =>
    codeAreaHref({
      ...list,
      sec: "code",
      id: props.id,
      tab,
      selected: props.review ? props.version : q.selected,
      list: list.sec === "approvals" ? (list.tab === "decided" ? "decided" : "approvals") : undefined,
    });
  const items = (): Tab[] => [
    { label: r().tabOverview, href: link(), current: !props.review && !q.tab },
    ...(props.version
      ? [
          {
            ...props.review?.[0],
            href: props.review?.[0]?.href ?? codeAreaHref(reviewAddress(q, props.version)),
            label: t().reviewLabel,
            count: props.pending ? 1 : undefined,
          },
          {
            ...props.review?.[1],
            label: r().tabCode,
            count: undefined,
            href: props.review?.[1]?.href ?? codeAreaHref(reviewAddress(q, props.version, "code")),
            current: props.review?.[1]?.current || props.review?.[2]?.current,
          },
        ]
      : []),
    { label: t().versions, href: link("versions"), current: q.tab === "versions" },
    { label: t().callList, href: link("runs"), current: q.tab === "runs" },
  ];
  return <Tabs label={r().tabsLabel} items={items()} />;
}
