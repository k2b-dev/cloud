import { createRoot, getOwner } from "solid-js";

/**
 * A component's props that can be read anywhere (internal). An app may write a prop as a condition
 * (`disabled={mode() ? busy() : locked()}`): Solid compiles it into a getter that makes a memo on every read. Read in an
 * event handler, an observer, a timer or a callback of the behaviour layer, there is no owner, and the memo would never
 * be disposed. Such a read runs in a root of its own that ends at once; a read during render or in an effect is the
 * plain read it was. Nothing is cached, so every read sees the prop as it is now.
 */
export const safeProps = <P extends object>(props: P): P => {
  const read = (key: PropertyKey): unknown =>
    getOwner() === null
      ? createRoot((dispose) => {
          const value: unknown = Reflect.get(props, key);
          dispose();
          return value;
        })
      : Reflect.get(props, key);
  return new Proxy(props, {
    get: (_target, key) => read(key),
    getOwnPropertyDescriptor: (target, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      return descriptor && { configurable: true, enumerable: descriptor.enumerable, get: () => read(key) };
    },
  });
};
