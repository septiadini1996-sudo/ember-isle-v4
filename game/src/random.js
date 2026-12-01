// Seeded randomness for EMBER ISLE v2. One RNG drives the whole island, so the same
// seed always grows the same island, the same weather and the same nights.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Small deterministic value-noise field: smooth hills without any library.
export function makeNoise(seed) {
  const rand = mulberry32(seed * 7919 + 13);
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const fade = (t) => t * t * (3 - 2 * t);
  const grad = (h, x, z) => ((h & 1) === 0 ? x : -x) + ((h & 2) === 0 ? z : -z);
  function noise2(x, z) {
    const xi = Math.floor(x), zi = Math.floor(z);
    const xf = x - xi, zf = z - zi;
    const aa = perm[(perm[xi & 255] + zi) & 255];
    const ab = perm[(perm[xi & 255] + zi + 1) & 255];
    const ba = perm[(perm[(xi + 1) & 255] + zi) & 255];
    const bb = perm[(perm[(xi + 1) & 255] + zi + 1) & 255];
    const u = fade(xf), v = fade(zf);
    const x1 = grad(aa, xf, zf) + (grad(ba, xf - 1, zf) - grad(aa, xf, zf)) * u;
    const x2 = grad(ab, xf, zf - 1) + (grad(bb, xf - 1, zf - 1) - grad(ab, xf, zf - 1)) * u;
    return x1 + (x2 - x1) * v;
  }
  return function (x, z) {
    // Two octaves: rolling hills plus a little detail.
    return noise2(x * 0.045, z * 0.045) * 0.75 + noise2(x * 0.13 + 31, z * 0.13 + 17) * 0.25;
  };
}
