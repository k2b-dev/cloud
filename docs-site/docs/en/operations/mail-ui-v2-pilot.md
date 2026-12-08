---
title: Mail interface v2
navTitle: Mail interface v2
section: Operations
order: 1203
description: Mail uses interface v2 for everyone; no operator action is required.
tags: [mail, upgrade, settings]
updated: 2026-12-05
---

# Mail interface v2

Mail runs on UI v2 for everyone. The administrator setting
`mail.ui_v2_pilot` has been removed.

Mail removes the retired stored override during startup, before settings are
loaded. This additive migration step is idempotent and preserves every other
setting. It runs in its own short transaction after Mail's metadata migration,
so settings writes do not wait behind Mail's schema locks. No operator action
is needed.
