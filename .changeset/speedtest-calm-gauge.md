---
"@k2b/cloud-product": patch
---

The speed test now moves calmly. The gauge, its number, the curve, and the two terminal commands show the speed averaged over about a second, so an upload that a browser sends in large blocks no longer jumps between a far too high value and "0". The arc glides on one fixed scale up to 10 Gbit/s, keeps the download until the upload has a value, and does not glide with reduced motion. The results and `--json` are unchanged.
