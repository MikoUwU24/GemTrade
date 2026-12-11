// Node 25+ ships an experimental global localStorage that is undefined without --localstorage-file
// and shadows jsdom's. Point the globals back at jsdom's storage so tests pass on every Node version.
declare const jsdom: { readonly window: Window } | undefined;

if (typeof jsdom !== "undefined") {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    Object.defineProperty(globalThis, name, { value: jsdom.window[name], configurable: true, writable: true });
  }
}
