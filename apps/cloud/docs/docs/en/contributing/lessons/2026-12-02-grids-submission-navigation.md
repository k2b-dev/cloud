### A submission stays busy until its destination opens

- **What happened:** A public form released its submit button after starting its success redirect, while the next document could still be loading.
  - Keeping it busy until the page leaves then exposed a second problem. The form's unsaved-changes warning also counted "busy" as unsaved, so the redirect asked "Leave this page?" and could stop the person from reaching the answer page.
- **Root cause:** The request handler cleared its busy signal in `finally`, treating request completion as the end of document navigation. The unload warning could not tell the deliberate departure apart from a loss.
- **Error class:** A transport lifecycle is mistaken for the user action's lifecycle, and a deliberate navigation is mistaken for an accidental one.
- **Guard:** Grids browser tests check that public submission and base creation stay busy after navigation starts.
  - The public form test asserts that the redirect reaches its page with no unload dialog.
  - The tests also cover duplicate submissions, preserved drafts after refusal, and reuse of the public form's exact attempt on retry.
  - Base creation checks the current fields on each press and takes no edit while it runs, because it ends on the new base's page. A refusal gives the fields and the focus back. Browser coverage exercises empty names after a refusal and typing during both blank-base and template creation.
  - Public validation runs before the mutation starts, so the focus reaches the invalid field at once and no inert fieldset is in its way. The existing validation tests guard this timing.
  - The `v2-data-pattern` check rejects separate busy signals beside these writes.
