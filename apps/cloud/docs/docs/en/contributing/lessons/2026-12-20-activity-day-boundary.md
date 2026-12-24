### A short calendar day moved yesterday's mail into an older group

- **What happened:** Just after midnight following the spring clock change, the activity header could show a date for yesterday.
- **Root cause:** Subtracting 24 hours from the current instant skipped the previous local day when it lasted only 23 hours.
- **Error class:** A duration was used for a calendar boundary.
- **Guard:** Subtract one date from the time zone's calendar key. The Mail presentation test fixes the clock just after the March change in Berlin and checks the grouping of successful and failed actions.
