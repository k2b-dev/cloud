# Troubleshooting

Diagnostics carry a stable `code`, a message (German in this release), and a
one-based `file`, `line` and `column`. Fix the cause; never suppress type
errors (`code_type_suppression`).

## Delayed one-off chat output

A missed update can delay `code_run` output until its automatic 2-second
recovery read. Keep inspecting the existing run. Starting another run can
repeat effects that already happened.

## Missing draft

A `NOT_FOUND` that asks for `code_pull` means this chat has no current draft
for that Code, or it expired seven days after the last change. Call
`code_pull({codeId})` to start from the latest saved version, then re-apply
edits and fixtures with `code_write({codeId, path, content})`.

## Check errors

| Code | Cause | Fix |
| --- | --- | --- |
| `TS2322` and other `TS…` codes | A wrong prop, input field or type | Read the operation or block type in `sdk.d.ts` and match it exactly |
| `code_import_forbidden` | Import of an unsupported package, `bun`, `@k2b/cloud`, an absolute path or a dynamic import | Import only `@sdk`, `@k2b/stdlib`, `@k2b/stdlib/finance` and relative project files; one-off chat runs support only `@sdk` and relative project files |
| `code_reserved_sdk` | `import * as sdk`, re-exporting the SDK or using `__codeSdk` | Import named exports from `@sdk` |
| `code_unresolved_call` | The checker cannot see which operation a call reaches; an unknown method is named with a real path when available | Read the suggested method's declarations through `code_sdk`, including its input. For `space.task.list`, use `spaces.task.list({ spaceId, limit: 50, cursor })`, not the Space handle |
| `code_detached_sdk_method` | A method taken off its handle, or `.call`/`.apply`/`.bind` | Call it on the handle |
| `code_unresolved_ref` | An extra target (`refs`) is not a handle of the declared type | Pass a handle such as `spaces.space(id)` |
| `code_stream`, `code_app_only`, `code_code_false` | The operation is not available to Code | Choose another operation ([Capabilities](capabilities.md)) |
| `code_unresolved_call` | An unrecognized call, computed SDK property key, or an SDK value whose type was erased | Call the SDK directly, or use literal property keys and inferred `const` aliases; pass data to helpers and handles as declared refs into SDK calls |
| `code_no_entrypoint` | No schedule, route or event handler | Add `app.schedule`, a route or `app.on` at module level |
| `code_static_schedule`, `code_invalid_cron`, `code_duplicate_schedule` | Timing not constant, invalid cron, a repeated name | Use constants and unique names ([Schedules](schedules.md)) |
| `code_static_title` | A computed or invalid schedule title | One line of constant plain text, 1–200 characters |
| `code_static_route`, `code_duplicate_route` | A route declared inside a function, or twice | Declare each route once at module level with a literal path |
| `code_dynamic_event`, `code_event_owner`, `code_static_event`, `code_duplicate_on` | Event or place not constant, event place type mismatch, not at module level, or a duplicate event/place handler | One `app.on` per declared event and readable place ([Events](events.md)) |
| `code_http_origin_dynamic`, `code_http_origin_invalid`, `code_http_allow_literal` | A computed or invalid HTTPS origin | Use literal URLs or a literal `http.allow([...])` |
| `code_http_grant_limit` | More than 50 origins and operations together | Reduce the destinations |
| `code_import_elided` | Imports changed between analysis and bundling | Check the imports and check again |
| `code_removed_api` | Removed app members or `c.user.provider` | Remove the call; use the supported SDK |
| `code_check_time_limit`, `code_job_busy` | The checker was busy or slow | Check again later |

## Submit and switch-on errors

| Code | Cause | Fix |
| --- | --- | --- |
| `code_version_conflict` | Someone submitted after your base | `code_pull` resets the draft to the latest version; re-apply edits and fixtures, `code_check({codeId})`, then `code_submit({codeId, summary})` |
| `code_unattended_forbidden` | The version calls an Action that asks a person | Remove the call; use a silent Action or leave the step to a person |
| `code_sends_not_yet` | The version sends mail or another message unattended | Create a draft instead |
| `code_policy_never` | The installation's policy forbids a used class | Remove that call or ask a Cloud administrator about the policy |
| `approval_pending` (switch-on readiness) | The version still needs approval | If the server returns `readiness.selfApproval: true` or `nextStep.who: "you"`, say “You can approve it yourself.” / “Du kannst sie selbst freigeben.” Otherwise wait for an admin to approve |

## Version decision refusals

Explain these refusals in plain language; never show the codes to the person.
Do not retry a refused decision without resolving its cause.

| Code | Cause | Next step |
| --- | --- | --- |
| `SELF_APPROVAL` | Another active human Cloud admin can review this version (the emergency admin never counts as another reviewer) | Ask another admin to approve; the author can still reject |
| `REAUTHENTICATE` | Sole-admin self-approval lacks a full browser sign-in from the last ten minutes | Use the review's sign-in link with the same account; emergency admins must sign out first, then sign in again with the admin token. Return to the review and approve, or decide through Cloud Login |
| `REJECT_ONLY` | The connection permits rejection only | Open the review in Cloud in the browser to approve |
| `NOT_FOUND` from a decision | The approval is unavailable to this account | Open the current approvals list or ask a Cloud admin to review |
| `BUSY` | Another change is being handled | Wait briefly, then retry the decision |
| `UNAVAILABLE` | Version decisions cannot be handled right now | Retry later; if this continues, ask the operator to check Code approvals |

## Run errors

A run lists its calls in order with their results. A refused call rejects
with `CodeError { code, status, message, details }` (import `CodeError` from
`@sdk`). Compare lowercase snake_case `error.code`; `message` is explanatory
text. `status === 403` means forbidden, while `status === 404` means missing.
`details` is `null` or safe structured metadata, such as a refused origin.

| Code | Meaning | What to do |
| --- | --- | --- |
| 403 or 404 from the target app | The account lacks access, or the object does not exist | Ask the resource's manager to share it with the service account; check the ID |
| `code_capability_undeclared` (403) | The call's operation, target or ref is outside the version's checked permissions | Keep the SDK call visible to the checker; check and submit the updated source before activating it |
| `code_approval_required`, `code_approval_revoked` | The version is not approved (any more) | Open the current review; offer self-approval only when the server allows it |
| `code_admission_refused` | A schedule tick was refused by policy or approval | As above |
| `code_not_active` | A newer version became active before the run started | Nothing; the new version handles later work |
| `code_wall_clock_limit`, `code_call_limit`, `code_rate_limited` | A run budget is spent | Bound the work ([Data](data.md)) |
| `code_ai_budget_limit`, `code_ai_daily_budget_limit`, `code_ai_owner_daily_budget_limit` | The attempt, Code, or owner reached its AI limit | Check the limit and reduce calls. Rerunning cannot reset a daily budget ([AI](ai.md)). |
| `code_http_origin_undeclared`, `code_http_redirect_limit` | An undeclared origin or more than 20 redirects | Declare the origin; use the final URL |
| `code_html_value`, `code_page_limit` | A value in `html` is an object, a date or a promise, or the page has more than 128 KiB of HTML | Format values as text first and `await` data; keep the page smaller ([Pages](pages.md)) |
| `code_file_invalid`, `code_file_size_limit`, `code_file_size_mismatch`, `code_file_spent` | A FileRef from another run, expired, changed, too large, incomplete or already used | Read a fresh reference in this run right before the import or AI call ([FileRef](file-ref.md)) |
| `code_result_unknown` | A call's outcome is unknown after a lost attempt | Inspect the target before running again |
| `idempotency_conflict` | The same key with different input | Derive the key from all of the effect's input |
| `chat_busy` | The chat is full, or a Code of this person already has a message waiting or running | Try at a later schedule |
| `chat_of_shared_agent` | The chat belongs to a shared agent, and Code writes only into chats of the person's own agents | Ask the person for a chat of one of their own agents, and change the Code so that it writes there |
| **Skipped, previous run is still running** | A tick overlapped the previous run | Make the run shorter or the schedule rarer |
| `previous_schedule_running` | Same as above, as a stable outcome | As above |

**Run again** re-runs a failed run with the active version and may repeat
effects; read the recorded calls first. **Retry delivery** is for an event
that never started a run.

## Test errors

For `code_test_invalid_fixture`, read `detail` on the failed call's `result`;
if parsing stopped before execution, read top-level `detail`. It names the
operation, zero-based mock and reply indexes, failing `path` and `reason`,
plus the file for a parsing failure. Correct that field with `code_write`
and run `code_test` again before submitting. Use `code_sdk` to check the
operation's required reply fields and ID formats; a string in the TypeScript
type can still have a JSON Schema pattern. Spaces IDs require six
alphanumeric characters (`Itm001`, `Col001`). Do not weaken the operation's
contract or submit a failed test. See [repair a refused fixture](testing.md#repair-a-refused-fixture).
Explain the tested behavior and outcome to the person without showing codes
or paths.

| Code | Cause |
| --- | --- |
| `code_test_missing_mock` | A call has no matching mock |
| `code_test_ambiguous_mock` | Two mocks match equally |
| `code_test_mock_exhausted` | More calls than replies |
| `code_test_invalid_input`, `code_test_invalid_fixture` | Call input or reply data does not match the schema |
| `code_test_invalid_idempotency` | A key is missing where required, or given where none is allowed |
| `code_test_missing_entrypoint` | The run names an entrypoint the version does not have |
| `code_event_input` | An event run's `input` is not an envelope for this event and place |
