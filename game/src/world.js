// World generation for EMBER ISLE v3: one deterministic island, seed 7.
// Terrain height, the eight zones, and every harvest node (192 in all:
// 74 trees, 30 rocks, 12 ember rocks, 26 bushes, 18 reed beds, 10 salt
// pans, 12 glowcap rings, 10 sand mounds) are placed here and nowhere
// else, so a playthrough and a screenshot render the exact same island.
import { WORLD, ZONES, SECTORS, SEED } from './config.js';
import { mulberry32, makeNoise } from './random.js';

// The zone at a point: the crater heart inside r 11, the shoreline ring
// past r 38, and a 60-degree sector of the mid ring everywhere else.
export function zoneAt(x, z) {
  const r = Math.hypot(x, z);
  if (r < 11) return ZONES[0]; // ASHFALL CRATER
  if (r >= 38) return ZONES[7]; // THE SHORELINE
  let deg = (Math.atan2(x, -z) * 180 / Math.PI + 360) % 360; // 0 = north, clockwise
  for (let i = 0; i < SECTORS.length; i++) {
    const from = SECTORS[i][0];
    const to = SECTORS[(i + 1) % SECTORS.length][0];
    const span = (to - from + 360) % 360;
    if ((deg - from + 360) % 360 < span) return ZONES.find((z) => z.id === SECTORS[i][1]);
  }
  return ZONES[4];
}
export function zoneById(id) { return ZONES.find((z) => z.id === id); }

export function makeWorld(seed = SEED) {
  const rand = mulberry32(seed);
  const noise = makeNoise(seed);

  function heightAt(x, z) {
    const r = Math.hypot(x, z);
    if (r >= WORLD.shore) return -0.6 - (r - WORLD.shore) * 0.08; // seabed
    const falloff = 1 - (r / WORLD.shore) * (r / WORLD.shore) * 0.55;
    const hills = noise(x, z) * 2.2 + 1.1;
    // The volcanic heart rises in the middle.
    const volcano = Math.max(0, 1 - r / 16) * 3.2;
    return Math.max(0.15, hills * falloff + volcano);
  }

  // Scatter nodes with a minimum gap, zone by zone: each kind belongs to
  // the zones in its profile, so a player who needs salt walks to the
  // BRINEFLATS and a player who needs ember ore climbs the CRATER.
  const nodes = [];
  const HITS = { tree: 3, rock: 3, emberrock: 3, bush: 1, reed: 1, saltpan: 2, shroom: 1, sandmound: 2 };
  function scatter(kind, count, zoneIds, minGap) {
    let placed = 0, guard = 0;
    while (placed < count && guard++ < 9000) {
      const a = rand() * Math.PI * 2;
      const r = 3 + rand() * 42;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!zoneIds.includes(zoneAt(x, z).id)) continue;
      if (Math.hypot(x, z - 30) < WORLD.clearRadius) continue; // landing beach
      let ok = true;
      for (const n of nodes) {
        if (Math.hypot(n.x - x, n.z - z) < minGap) { ok = false; break; }
      }
      if (!ok) continue;
      const y = heightAt(x, z);
      nodes.push({
        kind, x, z, y, hits: HITS[kind], maxHits: HITS[kind], regrow: 0,
        scale: 0.85 + rand() * 0.5, rot: rand() * Math.PI * 2, zone: zoneAt(x, z).id,
      });
      placed++;
    }
    return placed;
  }
  // Exact counts — the dossier advertises every one of these numbers.
  const placed = {
    trees: scatter('tree', 40, ['galewood'], 3.4) + scatter('tree', 14, ['frostholm'], 3.4) +
      scatter('tree', 12, ['sunfall'], 3.6) + scatter('tree', 8, ['goldreed'], 3.6),
    rocks: scatter('rock', 10, ['frostholm'], 3.0) + scatter('rock', 8, ['crater'], 3.0) +
      scatter('rock', 4, ['thornmire'], 3.4) + scatter('rock', 4, ['sunfall'], 3.6) + scatter('rock', 4, ['goldreed'], 3.6),
    emberrocks: scatter('emberrock', 12, ['crater'], 2.8),
    bushes: scatter('bush', 10, ['goldreed'], 3.0) + scatter('bush', 8, ['sunfall'], 3.0) +
      scatter('bush', 5, ['shoreline'], 3.0) + scatter('bush', 3, ['galewood'], 3.4),
    reeds: scatter('reed', 12, ['thornmire'], 2.6) + scatter('reed', 6, ['goldreed'], 2.8),
    saltpans: scatter('saltpan', 10, ['brineflats'], 3.0),
    shrooms: scatter('shroom', 7, ['thornmire'], 2.6) + scatter('shroom', 5, ['crater'], 2.6),
    sandmounds: scatter('sandmound', 6, ['shoreline'], 3.0) + scatter('sandmound', 4, ['brineflats'], 3.0),
  };

  const byKind = (kind) => nodes.filter((n) => n.kind === kind);
  return {
    seed,
    heightAt,
    nodes,
    counts: {
      trees: byKind('tree').length,
      rocks: byKind('rock').length + byKind('emberrock').length,
      bushes: byKind('bush').length,
      total: nodes.length,
      treesStanding: () => byKind('tree').filter((n) => n.hits > 0).length,
      rocksStanding: () => byKind('rock').filter((n) => n.hits > 0).length + byKind('emberrock').filter((n) => n.hits > 0).length,
      bushesStanding: () => byKind('bush').filter((n) => n.hits > 0).length,
    },
    placed,
  };
}
