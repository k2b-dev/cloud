### A lost CI machine held up the merge queue for the whole job limit

- **What happened:** Test jobs and a docs job stood still, ran to their limit of 30 minutes or past it, and left no log (#6685). A normal job of that kind was done much earlier.
- **Root cause:** Suspected: GitHub lost the machine or its connection. The job limits were far above what most jobs need, so each loss cost the difference.
- **Error class:** A time limit set once stays far above the time the work takes.
- **Guard:** Each job limit follows measured green times, and the runner tests require a test job's limit to exceed its suite budget by more than 5 minutes. For jobs without a budget there is no check, because their times are only known to GitHub.
