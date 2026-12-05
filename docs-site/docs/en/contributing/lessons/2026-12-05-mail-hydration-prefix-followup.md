### Filter bounded status windows before limiting the final batch

- **What happened:** Direct body requests could underfill their 20-message batch even when later status windows contained readable messages. Equal-date selection also disagreed with the final batch order.
- **Root cause:** Both protocol queries reduced four 20-row status windows to 20 rows before source eligibility checks, and their prefix ordered IDs ascending while their final batch ordered IDs descending.
- **Error class:** Applying a result limit before eligibility filtering, compounded by inconsistent ordering between bounded query stages.
- **Guard:** The IMAP and JMAP hydration plan integration tests require a full batch behind another status's unreadable prefix, verify ascending ties among 80,000 equal-date bodies, and pin one selection statement with `meterSql`. The IMAP guard also checks the exact 80-row prefix. Both guards require the existing queue index and retain row and buffer bounds across bulk completion and equal-date groups, so correct results cannot hide an expensive selection plan.
