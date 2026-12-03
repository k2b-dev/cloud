### A refresh whose abort handler disposed the owner still loaded

- **What happened:** A `query.refresh()` that superseded a running load could start one more load after its owner was gone. A review of the query lifecycle found it (#5143).
- **Root cause:** Starting a load first aborts the old request. The app's abort listener runs in that moment and may dispose the owner or pause the query. The start then went on with a request that was already over, and called `load` with it.
- **Error class:** App code runs in the middle of a state transition, and the transition continues as if nothing changed.
- **Guard:** Two tests in `query.test.ts` fail on the old code. One disposes the owner in the abort listener, the other pauses the query in it and then resumes. Both count the calls of `load`. The server never starts a load, so the SSR suite has nothing to add beyond its existing test.
