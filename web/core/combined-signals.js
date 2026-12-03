// AbortSignal.any arrived after the app's minimum iOS version. Keep cancellation
// working in older WebViews, with the same first-abort reason and listener cleanup.
export function combineSignals(signals) {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  const abort = (signal) => {
    if (controller.signal.aborted) return;
    controller.abort(signal.reason);
    for (const [input, listener] of listeners)
      input.removeEventListener("abort", listener);
    listeners.clear();
  };
  const listeners = new Map();
  for (const signal of new Set(signals)) {
    if (signal.aborted) {
      abort(signal);
      break;
    }
    const listener = () => abort(signal);
    listeners.set(signal, listener);
    signal.addEventListener("abort", listener, { once: true });
  }
  return controller.signal;
}
