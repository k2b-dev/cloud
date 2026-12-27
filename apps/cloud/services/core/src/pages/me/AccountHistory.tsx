import { HistoryActorName } from "@k2b/cloud/history/v2";
import { Chip, Digest, Text } from "@k2b/ui/v2";
import type { ActivityRow } from "./activity-labels";

/** A successful step needs no chip. A delivery's reason stays visible before its source. */
export const outcomeChip = (row: ActivityRow) =>
  !row.outcome || row.outcome.tone === "ok" ? undefined : row.outcome.tone ? (
    <Chip status={row.outcome.tone}>{row.outcome.label}</Chip>
  ) : (
    <Chip>{row.outcome.label}</Chip>
  );

export default function AccountHistory(props: {
  rows: readonly ActivityRow[];
  label: string;
  /** The day over the entries, where the history stands by days. */
  day?: string;
  current?: string;
  href: (id: string) => string;
}) {
  return (
    <Digest
      timeline
      label={props.label}
      day={props.day}
      activity={props.rows.map((row) => ({
        id: row.id,
        icon: row.icon,
        tone: row.outcome?.tone === "ok" ? undefined : row.outcome?.tone,
        // the target follows quietly in the same sentence, so a wide entry is one line
        text: (
          <>
            {row.title} <Text muted>{row.detail ? `${row.detail} · ${row.source}` : row.source}</Text>
          </>
        ),
        href: props.href(row.id),
        current: props.current === row.id,
        at: row.at,
        time: row.time,
        // the kind of the event keeps its icon; the person is known, so only a key that acted is named
        ...(row.via ? { actor: <HistoryActorName actor={row.via} /> } : {}),
        tag: outcomeChip(row),
      }))}
    />
  );
}
