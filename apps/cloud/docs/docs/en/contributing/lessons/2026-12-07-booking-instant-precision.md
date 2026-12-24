### Booking instants use the target field's precision

- **What happened:** Native booking acceptance rejected a valid period with a date-field check error.
- **Root cause:** The timezone converter returned ISO milliseconds, while Grids timed date fields require canonical UTC seconds.
- **Error class:** A valid value in one public contract is not necessarily a valid transport value for its consumer. Normalize the timezone conversion at the template's write boundary.
- **Guard:** The booking runtime test pins the exact UTC-second values sent to the record Action. Native acceptance requires a successful booking redirect and the persisted row, including replay, overlap and adjacent-period cases.
