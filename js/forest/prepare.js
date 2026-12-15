import { SPECIES } from './life/species/index.js';

// Only deterministic calculations leave the main thread. All brushwork
// stays on the original canvas. Never wait for a worker: unfinished jobs
// use the same functions synchronously when the builder reaches them.
export function prepareForest(population, placement) {
  const jobs = [...population.keys()].filter(key => {
    const sheet = SPECIES[key];
    return sheet?.shape?.plate || ['bat', 'frog', 'salamander'].includes(sheet?.plan);
  });
  if (placement) jobs.unshift(placement);
  const prepared = { colours: new Map(), layout: null, stop };
  const workers = new Set();
  let next = 0;
  function stop() {
    for (const worker of workers) worker.terminate();
    workers.clear();
  }
  function dispatch(worker) {
    if (next < jobs.length) worker.postMessage(jobs[next++]);
    else {
      workers.delete(worker);
      worker.terminate();
    }
  }
  const count = Math.min(jobs.length, 3, Math.max(1, (globalThis.navigator?.hardwareConcurrency || 4) - 2));
  try {
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      workers.add(worker);
      worker.onmessage = ({ data }) => {
        if (!workers.has(worker)) return;
        if (data.layout) prepared.layout = data.layout;
        else prepared.colours.set(data.key, data.colours);
        dispatch(worker);
      };
      worker.onerror = worker.onmessageerror = stop;
      dispatch(worker);
    }
  } catch { stop(); }   // e.g. blocked by the browser's worker policy
  return prepared;
}
