---
title: Check phone table cells inside their scroll pane
---

A long customer name expanded the Grids preview table beyond its phone pane and clipped invoice amounts. The document itself had no horizontal overflow, so the existing viewport assertion passed. Bound the phone table layout, keep the amount from shrinking, and assert both the table's internal width and every amount's visible bounds in the worst-case browser fixture.
