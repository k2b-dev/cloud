### Check process cleanup by identity instead of an argument snapshot

- **What happened:** Unrelated pull requests failed the runner's leftover-process test even though the runner named and stopped the leaked process. The warning contained `[sleep]` instead of `sleep 397.25`.
- **Root cause:** The test required a complete `ps` argument snapshot, although `ps` can report the shell before exec, the sleep with arguments, or its command name in brackets. Its cleanup also searched all processes for the same fixed arguments. Sending a second kill after successful cleanup could target a reused PID.
- **Error class:** Treating operating-system diagnostics as stable process identity.
- **Guard:** The leftover-process regression captures its child's exact PID before output closes and checks that the warning names that PID with a nonempty diagnostic. It still requires both inherited output streams to close and the runner to succeed: the sleep fixture cannot close those streams while it is running. Fallback cleanup targets only the captured PID, and only before output closure and runner exit confirm cleanup.
