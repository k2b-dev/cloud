import { createRoot, getOwner } from "solid-js";

/**
 * A component's props that can be read anywhere (internal). An app may write a prop as a condition
 * (`disabled={mode() ? busy() : locked()}`): Solid compiles it into a getter that makes a memo on every read. Read in an
 * event handler, an observer, a timer or a callback of the behaviour layer, there is no owner, and the memo would never
 * be disposed. Such a read runs in a root of its own that ends at once, also when the read throws; a read during render
 * or in an effect is the plain read it was. Nothing is cached, so every read sees the prop as it is now. The props are
 * offered on a target of their own, so the original's descriptors (non-configurable ones from Solid's server
 * `mergeProps`) stay as they are.
 */
export const safeProps = <P extends object>(props: P): P => {
  const read = (key: PropertyKey): unknown =>
    getOwner()
      ? Reflect.get(props, key)
      : createRoot((dispose) => {
          try {
            return Reflect.get(props, key);
          } finally {
            dispose();
          }
        });
  // an empty target typed as the props: the traps answer every question from `props` itself
  return new Proxy(Object.create(null) as P, {
    get: (_, key) => read(key),
    has: (_, key) => key in props,
    ownKeys: () => Reflect.ownKeys(props),
    getOwnPropertyDescriptor: (_, key) => {
      const own = Reflect.getOwnPropertyDescriptor(props, key);
      return own && { configurable: true, enumerable: own.enumerable, get: () => read(key) };
    },
  });
};
