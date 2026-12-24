/** The outer statement may reorder rows. Cut only after restoring its millisecond and C-collation order. */
export const cutCalendarSourcePage = <T extends { at: Date | null; id: string }>(rows: readonly T[], limit: number) => ({
  rows: [...rows]
    .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, limit),
  more: rows.length > limit,
});
