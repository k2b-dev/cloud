### Retry the missing page of a board column

- **What happened:** Retry refreshed the cards already visible and left the next page missing.
- **Root cause:** The error state forgot whether the failed request appended cards or refreshed the column.
- **Error class:** Incorrect retry target.
- **Guard:** The board pagination test refuses page two and checks the next request, existing cards and single retry action.
