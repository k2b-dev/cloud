### A sheet animation passed between the sampled frames

- **What happened:** The phone panel motion test sometimes found fewer than three intermediate sheet heights in WebKit, despite an unchanged glide. Delaying its frame samples by 160 ms reproduced zero intermediate samples out of thirty.
- **Root cause:** The test counted delivered frames inside a 280 ms animation. A loaded runner can deliver too few samples before the eased motion reaches its endpoint; thirty samples do not guarantee three intermediate states.
- **Error class:** A browser animation assertion depends on runner frame delivery instead of the animation timeline.
- **Guard:** The panel test captures and pauses the real animation in the click’s own task, seeks six fixed fractions of its active duration, and requires intermediate heights, monotonic motion and a constant layout height. Both reduced-motion sources must skip the animation. The assertions use the engine’s geometry and the shipped keyframes and easing; deadlines and motion duration stay unchanged.
