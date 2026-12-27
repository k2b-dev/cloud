// Temporary: a list that takes longer on purpose. Every step takes a quarter longer, or every 20th step twice as long.
{
  const every = "__SLOWER__" === "slower in every step";
  const spin = (rounds: number) => {
    let value = 1;
    for (let round = 0; round < rounds; round++) value = (Math.imul(value, 31) + round) | 0;
    return value;
  };
  let roundsPerMs = 0;
  let step = 0;
  let mark = 0;
  let timing = false;
  window.addEventListener(
    "scroll",
    (event) => {
      if (event.isTrusted) {
        // the loop's speed, taken once while the list warms up, with the processor slowed down as for the steps
        if (roundsPerMs) return;
        spin(2e7);
        const start = performance.now();
        spin(1e8);
        roundsPerMs = 1e8 / (performance.now() - start);
        return;
      }
      step++;
      timing = true;
      queueMicrotask(() => {
        timing = false;
      });
      mark = performance.now();
    },
    true,
  );
  const read = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const box = read.call(this);
    if (!timing) return box;
    if (every || step % 20 === 7) Reflect.set(window, "__spun", spin((performance.now() - mark) * (every ? 0.25 : 1) * roundsPerMs));
    mark = performance.now();
    return box;
  };
}
