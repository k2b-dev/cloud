### FreeIPA request pages hid why Cloud refused an account

- **What happened:** When Cloud refused a FreeIPA account request, the API answered `refused` with Cloud's code in `source`, such as `local_linux_identity`. The person's request page showed "The request was not sent", and the administrators' dialog showed the general refusal, so neither knew what to change.
- **Root cause:** The request page read only `code`, and the administrators' dialog had no `source` to read: a stopped approval stored only its failure `refused` and dropped the code it was given.
- **Error class:** A refusal's reason is dropped where it crosses into storage or the UI, so the reader sees only the generic outer code.
- **Guard:** Test: `backend/requests/requests.integration.test.ts` expects a stopped approval to keep Cloud's code in the administrators' list, and to drop it with the next stop or on completion. `frontend/requests/requests.shell.browser.test.ts` expects the dialog and the request page to show the `local_linux_identity` text instead of the general one.
