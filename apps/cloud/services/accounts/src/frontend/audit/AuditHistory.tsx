import { historyActivity } from "@k2b/cloud/history/v2";
import { Chip, Digest, Icon, useLocale } from "@k2b/ui/v2";
import { useAccountsMessages } from "../messages";
import type { AuditRow } from "./rows";

/** The mark of what an event was done to, in the colour of its kind: a person, a group, a service account, an approval. */
const targetIcon = (type: string | null): { name: string; color?: string } =>
  type === "user"
    ? { name: "user", color: "#2563eb" }
    : type === "group"
      ? { name: "users-group", color: "#7c3aed" }
      : type === "service_account" || type === "service_account_credential"
        ? { name: "robot", color: "#0e7490" }
        : type === "ai_approval"
          ? { name: "checks", color: "#8e1b6f" }
          : { name: "target" };

type AuditHistoryProps = {
  label: string;
  rows: readonly AuditRow[];
} & (
  | { view: "overview" }
  | { view: "day"; byActor: (userId: string) => string | undefined; byAccount: (serviceAccountId: string) => string | undefined }
);

/** The overview and the audit log name the same activity. A day in the full log also shows reasons and action codes. */
export default function AuditHistory(props: AuditHistoryProps) {
  const t = useAccountsMessages();
  const locale = useLocale();
  /** The entries of the same account, or of the same person when the person acted. */
  const sameActor = ({ via, userId }: AuditRow["actor"]) =>
    props.view !== "day" ? undefined : via?.account ? props.byAccount(via.account.id) : userId ? props.byActor(userId) : undefined;
  return (
    <Digest
      timeline
      label={props.label}
      activity={props.rows.map((row) => {
        const target = row.target.label === "–" ? undefined : row.target;
        const actor = row.actor;
        const reason = row.reason ?? (row.action.code !== row.action.label ? row.action.code : undefined);
        return {
          id: row.id,
          ...(actor.via
            ? historyActivity(actor.via, locale())
            : {
                person: actor.userId ? { name: actor.label } : { name: actor.label, initials: "S", color: "#475569" },
                actor: actor.label,
              }),
          text: (
            <>
              {row.action.label}
              {target && (
                <>
                  {" · "}
                  {props.view === "day" && (
                    <>
                      <Icon {...targetIcon(target.type)} label={target.kind} />{" "}
                    </>
                  )}
                  {target.label}
                </>
              )}
            </>
          ),
          description: props.view === "day" ? reason : undefined,
          tag:
            row.outcome === "denied" ? (
              <Chip status="warn">{t().denied}</Chip>
            ) : row.outcome === "failed" ? (
              <Chip status="bad">{t().failed}</Chip>
            ) : undefined,
          time: props.view === "day" ? row.time : `${row.day}, ${row.time}`,
          at: row.at,
          href: row.target.href ?? sameActor(actor),
        };
      })}
    />
  );
}
