### Account failures must not become message failures or silent success

- **What happened:** An invalid JMAP Session download configuration could consume one attempt for every message in a batch. A missing account origin instead completed hydration with no result, leaving the requested body loading.
- **Root cause:** Session origin, template and redirect failures were classified as message-specific failures. An unavailable account result was treated as successful empty work.
- **Error class:** A shared dependency failure is attributed to individual items or reported as successful work.
- **Guard:** Unit cases require Session origin, download-template and redirect errors to stop without an attempt. A real missing-origin integration case requires `JMAP_ACCOUNT_UNAVAILABLE` with its reason, unchanged message attempts and successful hydration after repair. The batch logs the reason and propagates the failure through existing job retries.
