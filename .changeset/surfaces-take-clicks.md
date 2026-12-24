---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

An open panel, menu, dialog, list or calendar takes the mouse wherever it was opened. In a Spaces list, "Save" in the due date panel of a task saves the date again. Before, the click went through the panel and opened the task underneath. The cause was a row whose hidden actions take no clicks: what opened from them took none either.
