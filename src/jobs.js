// Slow work, kept off the page so it never freezes: packing, unpacking and passwords.
import { pack, unpack } from './core.js';
import { isLocked, lock, unlock } from './lock.js';
const jobs = {
  pack: ({ files, kind }) => pack(files, kind),
  lock: ({ container, password }) => lock(container, password),
  open({ container, password }) {
    if (isLocked(container)) {
      if (password === undefined) return { locked: true };
      container = unlock(container, password);
    }
    return unpack(container);
  },
};
self.onmessage = ({ data }) => {
  try {
    const result = jobs[data.job](data);
    self.postMessage({ result }, result instanceof Uint8Array ? [result.buffer] : []);
  } catch (e) { self.postMessage({ error: e.message }); }
};
