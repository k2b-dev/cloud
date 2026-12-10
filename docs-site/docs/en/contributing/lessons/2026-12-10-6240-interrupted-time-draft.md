### Unlocking a time field reconciles its draft before submission

- **What happened:** Disabling an edited time before blur, then enabling and submitting immediately, sent the old time while showing the draft.
- **Root cause:** TimeInput committed only on change or Enter and lacked the synchronous unlock reconciliation used by DateInput.
- **Error class:** A control's displayed draft and submitted value diverge across a disabled-state transition.
- **Guard:** The date-disabled browser suite interrupts valid and invalid edits in both TimeInput and DateTimeInput at desktop and phone widths, then unlocks and submits in the same task.
