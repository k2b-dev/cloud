import { useLocale } from "@k2b/ui";
import { List, Row, Text } from "@k2b/ui/v2";
import { For } from "solid-js";
import type { AccessEntry } from "../contracts/shared";
import { accessDialogMessages } from "./access-dialog-messages";
import { type AccessSummaryProps, createAccessSummary } from "./access-summary";
import { principalFace } from "./principal-face";
import { principalLabel } from "./principal-label";
import { ownerAndPauseLine, serviceAccountKindDisplay } from "./service-account-kind";

/**
 * Who has access to a resource on v2, one row each: the face, the name, what it is ("Gruppe", "Dienstkonto ·
 * code-werkstatt-7f3a") and its level. The same data and the same strongest grant per principal as `AccessSummary`;
 * it stands where a page lists the grants in full, such as a resource's settings, beside the button that opens the
 * access dialog. The account of a person says whose it is. An entry that gives no access now says so instead of its
 * level. Service accounts of objects stay out, as in the summary: their app shows them in their own section.
 */
export function AccessListV2(
  props: AccessSummaryProps & {
    label?: string;
    /**
     * Lists service accounts of objects as well. An account of another object can have access here, too. Pass `entries`
     * without those that the page already shows in the section of its own object.
     */
    objectAccounts?: boolean;
  },
) {
  const locale = useLocale();
  const summary = createAccessSummary(props, locale);
  const words = () => accessDialogMessages.resolve([locale()]).t;
  const rows = () => summary.strongest().filter((entry) => props.objectAccounts || entry.serviceAccountKind !== "resource_bound");
  const kindLine = (entry: AccessEntry): string => {
    const owned = ownerAndPauseLine(entry, summary.access());
    if (owned) return owned;
    const principal = entry.principal;
    if (principal.type === "user") return words().person;
    if (principal.type === "group") return words().group;
    if (principal.type !== "service_account") return "";
    const kind =
      entry.serviceAccountKind === "code"
        ? words().serviceAccount
        : ((entry.serviceAccountKind && serviceAccountKindDisplay(entry.serviceAccountKind, summary.access()).label) ??
          words().serviceAccount);
    return entry.serviceAccountHandle ? `${kind} · ${entry.serviceAccountHandle}` : kind;
  };
  return (
    <List label={props.label} flush>
      <For each={rows()}>
        {(entry) => {
          const name = () => principalLabel(entry, locale());
          return (
            <Row
              {...principalFace(entry.principal, name(), entry)}
              lines={kindLine(entry) ? [name(), kindLine(entry)] : [name()]}
              end={entry.atRest ? undefined : <Text type="row">{summary.levelOf(entry)}</Text>}
            />
          );
        }}
      </For>
    </List>
  );
}
