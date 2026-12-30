// Password protection. The key comes from the password with Argon2id (slow and memory-heavy, to resist guessing);
// the data is sealed with AES-256-GCM. Both are symmetric, so quantum computers gain no practical shortcut.
import { argon2id } from '@noble/hashes/argon2.js';
import { gcm } from '@noble/ciphers/aes.js';

const HEAD = 32; // [0] 2 = locked, [1] log2 of memory in KiB, [2] passes, [3] lanes, [4-19] salt, [20-31] nonce
export const LOCK_OVERHEAD = HEAD + 16;
export const isLocked = (c) => c[0] === 2;

function keyFor(password, head) {
  const [, m, t, p] = head;
  // Limits stop a crafted sheet from hanging the browser
  if (m < 13 || m > 18 || t < 1 || t > 10 || p < 1 || p > 4) throw new Error('These sheets use password settings this version does not support.');
  return argon2id(new TextEncoder().encode(password.normalize('NFKC')), head.slice(4, 20), { m: 2 ** m, t, p, dkLen: 32 });
}
export function lock(container, password) {
  const head = crypto.getRandomValues(new Uint8Array(HEAD));
  head.set([2, 16, 3, 1]); // 64 MiB, 3 passes
  const sealed = gcm(keyFor(password, head), head.slice(20), head).encrypt(container);
  const out = new Uint8Array(HEAD + sealed.length);
  out.set(head); out.set(sealed, HEAD);
  return out;
}
export function unlock(locked, password) {
  const head = locked.slice(0, HEAD), key = keyFor(password, head);
  try { return gcm(key, head.slice(20), head).decrypt(locked.slice(HEAD)); }
  catch { throw new Error('That password did not work. Check it and try again.'); }
}
