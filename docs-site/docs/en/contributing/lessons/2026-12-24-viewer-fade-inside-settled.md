### A viewer that arrived late faded in while a test settled

- **What happened:** A WebKit test of the public file page failed in the merge queue with "the page kept animating". The same commit had passed the pull request's own run.
- **Root cause:** The page mounts first and loads the file viewer's module afterwards. The viewer then fades in for 150 ms. On a slow runner that fade began while `settled()` was waiting for its last two frames.
- **Error class:** A suite that is not about motion opens its page with motion, so content that arrives late starts an animation at an unknown time.
- **Guard:** The suite opens its pages with `reducedMotion: "reduce"`, as `settled()` asks of such suites. No repository rule: 557 suites call `settled()` without the option, and a rule cannot tell which of them check motion.
