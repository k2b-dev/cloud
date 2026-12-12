### Preserve filter behavior when changing its presentation

- **What happened:** Adding a field near the folding threshold opened an editor below an inert ancestor. Required worded fields lost their individual reset, and unresolved lookup codes lost their warning.
- **Root cause:** Draft insertion and deferred opening crossed the fitting microtask. The worded presentation also bypassed statement removal and missing-value markup without carrying those behaviors into its editor and trigger.
- **Error class:** A responsive presentation retains its appearance while dropping interaction, recovery or accessible feedback.
- **Guard:** Search-led FilterBar browser tests add a field across the threshold and use its sheet editor, reset a changed required field while preserving search and unrelated filters, and check the warning when a lookup resolver returns no match.
