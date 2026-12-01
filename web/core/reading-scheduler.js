// core/reading-scheduler.js — who gets the network next while reading, and what happens when
// an image fails.
//
// Two lanes share one concurrency budget:
//   foreground  the chapter on screen: visible pages first, then the pages ahead of them
//   background  chapters preloaded ahead of the reader
// A background task starts only when no foreground task is waiting and it stays inside its own
// smaller budget, so preloading never delays the page being read. Within a lane the lowest
// priority number runs first.

export function abortError() {
  return typeof DOMException === 'function'
    ? new DOMException('The read was cancelled.', 'AbortError')
    : Object.assign(new Error('The read was cancelled.'), { name: 'AbortError' });
}
export const isAbort = (error) => error?.name === 'AbortError';

export function createScheduler({ concurrency = 4, backgroundConcurrency = 2 } = {}) {
  const queue = [];
  let active = 0, activeBackground = 0, sequence = 0;

  function next() {
    // Highest-priority foreground task, else the highest-priority background task.
    let best = -1;
    for (let i = 0; i < queue.length; i++) {
      const task = queue[i];
      if (best < 0) { best = i; continue; }
      const current = queue[best];
      if (current.background !== task.background) { if (!task.background) best = i; continue; }
      if (task.priority < current.priority || (task.priority === current.priority && task.order < current.order)) best = i;
    }
    return best;
  }

  function pump() {
    while (active < concurrency && queue.length) {
      const at = next();
      const task = queue[at];
      if (task.background && activeBackground >= backgroundConcurrency) return;
      queue.splice(at, 1);
      start(task);
    }
  }

  function start(task) {
    active++;
    if (task.background) activeBackground++;
    task.started = true;
    let result;
    try { result = Promise.resolve(task.run(task.signal)); } catch (error) { result = Promise.reject(error); }
    result.then(task.resolve, task.reject).finally(() => {
      active--;
      if (task.background) activeBackground--;
      task.signal?.removeEventListener?.('abort', task.onAbort);
      pump();
    });
  }

  return {
    // Queue `run(signal)`. Returns { promise, promote(priority) }: promote moves a waiting task
    // into the foreground at the given priority, for when the reader reaches a page a preload
    // had only queued.
    schedule({ run, priority = 0, background = false, signal } = {}) {
      let task;
      const promise = new Promise((resolve, reject) => {
        task = { run, priority, background, signal, resolve, reject, order: sequence++, started: false };
      });
      if (signal?.aborted) { task.reject(abortError()); return { promise, promote() {} }; }
      task.onAbort = () => {
        const at = queue.indexOf(task);
        if (at >= 0) { queue.splice(at, 1); task.reject(abortError()); }
      };
      signal?.addEventListener?.('abort', task.onAbort, { once: true });
      queue.push(task);
      pump();
      return {
        promise,
        promote(nextPriority = 0) {
          if (task.started) return;
          task.background = false;
          task.priority = Math.min(task.priority, nextPriority);
          pump();
        },
      };
    },
    stats: () => ({ active, activeBackground, queued: queue.length }),
  };
}

// Wait `ms`, or reject when `signal` aborts.
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const timer = setTimeout(() => { signal?.removeEventListener?.('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(abortError()); };
    signal?.addEventListener?.('abort', stop, { once: true });
  });
}

// Resolve when the browser reports a connection again, or reject when `signal` aborts.
export function waitForOnline(signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    if (typeof window === 'undefined' || globalThis.navigator?.onLine !== false) { resolve(); return; }
    const done = () => { cleanup(); resolve(); };
    const stop = () => { cleanup(); reject(abortError()); };
    const cleanup = () => { window.removeEventListener('online', done); signal?.removeEventListener?.('abort', stop); };
    window.addEventListener('online', done, { once: true });
    signal?.addEventListener?.('abort', stop, { once: true });
  });
}

export const FOREGROUND_RETRY_DELAYS = Object.freeze([1000, 3000, 8000, 20000]);
export const BACKGROUND_RETRY_DELAYS = Object.freeze([5000]);

// Run `attempt(n)` until it succeeds, waiting `delays[n]` (±20% jitter, so a chapter's worth of
// failed pages doesn't retry in lockstep) between failures. While the device is offline the
// wait is for the connection instead, and that wait doesn't use up an attempt. `onStatus`
// hears 'retrying' and 'offline' so the reader can show the page's state.
export async function withRetry(attempt, {
  delays = FOREGROUND_RETRY_DELAYS, signal, onStatus = () => {},
  online = () => globalThis.navigator?.onLine !== false,
  waitOnline = waitForOnline, wait = sleep, random = Math.random,
} = {}) {
  let failures = 0;
  for (;;) {
    if (signal?.aborted) throw abortError();
    try {
      return await attempt(failures);
    } catch (error) {
      if (isAbort(error) || signal?.aborted) throw isAbort(error) ? error : abortError();
      if (!online()) {
        onStatus('offline');
        await waitOnline(signal);
        onStatus('retrying');
        continue;
      }
      if (failures >= delays.length) throw error;
      const base = delays[failures++];
      onStatus('retrying');
      await wait(Math.round(base * (0.8 + random() * 0.4)), signal);
    }
  }
}

// Whether the connection asks us to hold back: Save-Data, a 2G-class link or a cellular one.
// Browsers without the Network Information API report nothing, and preloading proceeds.
export function constrainedConnection(connection = globalThis.navigator?.connection) {
  if (!connection) return false;
  if (connection.saveData === true) return true;
  if (['slow-2g', '2g'].includes(connection.effectiveType)) return true;
  return connection.type === 'cellular';
}
