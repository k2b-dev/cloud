---
"@k2b/cloud-product": patch
---

The speed test now moves calmly. The gauge, its number, the curve, and the two terminal commands show the speed averaged over about a second, so an upload that a browser sends in large blocks no longer jumps between a far too high value and "0". The arc glides on one fixed scale up to 10 Gbit/s and does not glide with reduced motion. Each phase starts at zero, and at the end the gauge goes back to zero and says "Done". While the ping runs, the gauge shows it in milliseconds, changing at most twice a second, and keeps the finished ping until the download has a speed. The command for Node and Bun is one line, so a paste cannot break it. The time left reads as an upper limit, such as "<14s left". Without `--json`, the downloaded script and `cld tools speedtest` print short readable lines; scripts need `--json` to get JSON. The results and the fields of `--json` are unchanged.
