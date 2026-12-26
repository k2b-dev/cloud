---
"@k2b/cloud-product": patch
---

The speed test now moves calmly. The gauge, its number, the curve, and the two terminal commands show the speed averaged over about a second, so an upload that a browser sends in large blocks no longer jumps between a far too high value and "0". The arc glides on one fixed scale up to 10 Gbit/s and does not glide with reduced motion. Each phase starts at zero, and at the end the gauge goes back to zero and says "Done". While the ping runs, the gauge stays at zero and only the ping figure changes, at most twice a second. The results and `--json` are unchanged.
