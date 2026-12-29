/**
 * Runtime APIs the app assumes but older browsers do not have.
 *
 * `pdf.js` 4.x (the engine behind the source-document pane) calls
 * `Promise.withResolvers()` on every document load. That API landed in Chrome
 * 119, Safari 17.4 and Firefox 121, so an otherwise perfectly good machine in an
 * office that updates slowly fails *inside* `<Document>` the moment a clerk opens
 * the workbench — which is how a PDF pane used to take the whole page down.
 *
 * The polyfill is the exact algorithm from the specification, and it is only
 * installed when the browser lacks the real thing.
 */

interface Resolvers<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

type PromiseWithResolvers = PromiseConstructor & {
  withResolvers?: <T>() => Resolvers<T>;
};

export function installRuntimePolyfills(): void {
  const target = Promise as PromiseWithResolvers;
  if (typeof target.withResolvers === "function") return;

  target.withResolvers = function withResolvers<T>(): Resolvers<T> {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}
