### A lost CI machine held up the merge queue for the whole job limit

- **What happened:** Test jobs and a docs job stood still, ran to their limit of 30 minutes or past it, and left no log (#6685). A normal job of that kind was done much earlier.
- **Root cause:** Suspected: GitHub lost the machine or its connection. The job limits were far above what most jobs need, so each loss cost the difference.
- **Error class:** A time limit set once stays far above the time the work takes.
- **Guard:** Each job limit follows measured green times. The test shards now have 28 minutes, which replaces the 30 minutes and the two-thirds rule that older lessons name. The runner tests require a test job's limit to be more than 5 and less than 10 minutes above its suite budget. This guards the test jobs only. The other jobs have no suite budget to compare with, and their times are only known to GitHub.
