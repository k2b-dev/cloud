# Island error boundaries

Each mounted instance has a Solid error boundary. It catches prop decoding,
render and reactive errors. Inner boundaries take precedence. Handle errors in
event handlers and async callbacks outside Solid computations yourself.

The wrapper emits a bubbling, cancelable `ssr:island-error` event with
`detail: { error, id, reset }`. Calling `preventDefault()` suppresses only
the subsequent `reportError(error)`. The default fallback uses
`<div role="alert" data-ssr-error>` and a **Try again** button.
`reset()` remounts the component from the same serialized props.

Set `createConfig({ errorFallback: "./src/IslandError.tsx" })` to replace
the boundary's fallback. Its default export receives `IslandErrorProps`
(`{ error: unknown; reset: () => void }`). If it throws, the framework reports
that error directly and shows the default fallback. Mount and restoration
failures outside the boundary also use the default fallback.

```tsx
import type { IslandErrorProps } from "@k2b/ssr";

export default function IslandError(props: IslandErrorProps) {
  return (
    <p role="alert">
      Could not load this section. <button type="button" onClick={props.reset}>Retry</button>
    </p>
  );
}
```

Keep `reset` for a user action. Calling it from the error listener can loop.

A page swap dispatches bubbling `ssr:island-dispose` with `detail: { id }`
on each mounted wrapper before Solid cleanup. A soft refresh can dispose
an instance without this event. Use `onCleanup` for subscriptions, timers
and global listeners, including in custom fallbacks.

`@k2b/ui` closes every open dialog on `ssr:island-dispose`, including dialogs opened
outside the departing island. Clean up other portal content in `onCleanup`, since a soft
refresh can skip the disposal event.
