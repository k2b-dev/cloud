### A PDF/A failure lacked the converter's own diagnostics

- **What happened:** LibreOffice PDF/A conversion intermittently returned HTTP 500 and exit status 1 after about eleven seconds in CI, including the Factur-X integration case. Disposable-container probes did not reproduce that signature.
- **Root cause:** Suspected: a LibreOffice process, profile or resource failure. A deliberately restricted port range produced a different exit status (113), so it does not establish the CI cause. The normal integration service did not enable debug logging.
- **Error class:** A downstream process failure cannot be diagnosed from its HTTP status and wrapper error alone.
- **Guard:** Integration and Grids jobs enable debug logging and retain two rotating one-MiB service log files. Actions already prints the raw, unfiltered log under “Stop containers”, even after successful jobs. A failure-only, best-effort step adds just the exact service container's status, OOM flag, exit code and restart count, with a one-minute bound. The workflow test pins this wiring and rotation. No conversion retry, deadline or restart behavior changes. This is diagnostic work; #926 remains open.
