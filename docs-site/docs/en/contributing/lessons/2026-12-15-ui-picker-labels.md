### A workspace without a date picker shipped its labels

- **What happened:** The small workspace exceeded its startup script budget.
- **Root cause:** The shared control catalog included date picker labels on every screen. Growth in the shared components exhausted the remaining budget.
- **Error class:** A feature-specific dependency enters the shared startup path.
- **Guard:** `v2-only.bundle.test.ts` measures the initial workspace with its existing byte limit. Date picker labels now travel with the date inputs.
