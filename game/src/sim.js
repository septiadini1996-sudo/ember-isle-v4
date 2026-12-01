// Simulation for EMBER ISLE v4: the whole game as pure state + a fixed step.
// No Math.random, no wall clock, no DOM in here — the same seed and the same
// inputs always replay the same twelve nights. The scripted screenshots and
// the autopilot both drive the game through these exact functions. The engine
// was carried from v3 and extended for v4; its fixed step never changed.
import {
  WORLD, CLOCK, PLAYER, STATS, GATHER, RECIPES, BEACON_COSTS, BEACON, CRAFT,
  WEATHER, NIGHTS, CREATURES, LORDS, LORD_BY_NIGHT, FEATS, BOONS, FOODS,
  MATERIAL_IDS, MATERIALS, STRUCTURE_IDS, FRONT, frontSpeed, ECLIPSE,
  SCORE, SEED,
} from './config.js';
import { makeWorld, zoneAt } from './world.js';
import { mulberry32 } from './random.js';

export function createGame(seed = SEED) {
  const world = makeWorld(seed);
  const rng = mulberry32(seed * 31 + 5);
  const pack = {};
  for (const id of MATERIAL_IDS) pack[id] = 0;
  for (const id of Object.keys(FOODS)) pack[id] = 0;
  pack.berries = 3;
  return {
    seed, world, rng,
    day: 1, phase: 'day', phaseT: 0, weather: 'clear', time: 0,
    player: {
      x: 0, z: 30, angle: Math.PI, // on the landing beach, facing the island
      hp: 100, hunger: 100, stamina: 100, warmth: 100,
      pack,
      torch: false, lantern: false, axe: false, pick: false, spear: false,
      emberspear: false, dagger: false, hidepack: false,
      bandages: 0, waterskins: 1, flares: 0,
      sickle: false, warcloak: false, incense: 0,
      poisonT: 0, leeches: 0, sprintT: 0, gatherPulse: 0,
      moving: false, sprinting: false,
    },
    fire: { lit: false, fuel: 0, x: 0, z: 27.5 },
    cacheFire: null, // way cache: a second, smaller fire point
    beacon: { stage: 0, fuel: 0, x: 0, z: 24 },
    structures: [], // {id, x, z} for every placed recipe
    built: {}, // id -> count, for stations and gates
    ring: null, // {type: 'palisade'|'stonewall', hp} round the fire
    spikes: null, // {uses} flint spike row round the fire
    saltCircle: false,
    decoy: null, // {x, z, fuel} a lit decoy pyre
    posts: [], // lantern posts {x, z}
    snares: [],
    patches: [], // the Mother's burning ground {x, z, t}
    creatures: [],
    moth: { flareT: 0 }, // the embermoth: born with the castaway, warns only
    lord: null, // {type, x, z, ...} the night lord abroad tonight
    front: { x: FRONT.startX, speed: 0 },
    boons: [], // boon ids kept
    boonOffer: null, // [id, id, id] waiting at dawn
    feats: [], // unlocked feat ids
    log: [],
    fx: [], // render-only effect events {kind, x, z, t, val, c}: hits,
    // feeds, deaths — the renderer draws them while they are fresh and
    // the step prunes them; nothing in the sim ever reads them back.
    score: 0, gathered: 0, builtCount: 0, chargesSurvived: 0, berriesEaten: 0,
    nightsSurvived: 0, creaturesDrivenOff: 0, creaturesSlain: 0, firesFed: 0,
    lordsAnswered: 0,
    rescued: false, dead: false, deathCause: '', banner: '', bannerT: 0,
    coldClock: 0, stationT: 0, rainT: 0, featT: 0, firstChargeHeld: 0,
    stats: {
      bites: 0, charges: 0, steals: 0, dives: 0, thrusts: 0, snareCatches: 0,
      treesFelled: 0, rocksCracked: 0, foodsCooked: 0, medicinesUsed: 0,
      stormSurvived: false, eclipseSurvived: false,
      kingsalves: 0, wraithsSlain: 0, tartsEaten: 0, pitchRendered: 0,
    },
  };
}

export function log(state, text, kind = 'info') {
  state.log.push({ text, kind, t: state.time });
  if (state.log.length > 40) state.log.shift();
}

// One effect event for the renderer: a thing that just happened, at a
// place, at the sim's own time. Display only — see state.fx.
export function pushFx(state, kind, x, z, val = 0, c = null) {
  state.fx.push({ kind, x, z, t: state.time, val, c });
}

export function clockString(state) {
  const mins = state.phase === 'day'
    ? CLOCK.dawnHour * 60 + (state.phaseT / CLOCK.daySeconds) * 12 * 60
    : CLOCK.duskHour * 60 + (state.phaseT / CLOCK.nightSeconds) * 12 * 60;
  const h = Math.floor(mins / 60) % 24;
  const m = Math.floor(mins % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ---- clock & weather ---------------------------------------------------------
export function phaseSecondsLeft(state) {
  return (state.phase === 'day' ? CLOCK.daySeconds : CLOCK.nightSeconds) - state.phaseT;
}
export function weatherNow(state) { return WEATHER[state.weather]; }
export function distToFire(state) {
  const p = state.player;
  return Math.hypot(p.x - state.fire.x, p.z - state.fire.z);
}
export function beaconLit(state) { return state.beacon.stage > 0 && state.beacon.fuel > 0; }
export function hasBoon(state, id) { return state.boons.includes(id); }

// ---- the Ember Eclipse -----------------------------------------------------
// Night 10's own weather: the NIGHTS table flags it, and every system the
// eclipse touches reads these helpers — never a hard-coded night number.
export function eclipseTonight(state) {
  const t = NIGHTS[Math.min(state.day, 12) - 1];
  return !!(t && t.eclipse);
}
export function eclipseNow(state) {
  return state.phase === 'night' && eclipseTonight(state);
}
// How fast the pack runs right now: ×1.5 under the eclipse, else 1.
export function packSpeedMult(state) {
  return eclipseNow(state) ? ECLIPSE.packMult : 1;
}

// ---- light ---------------------------------------------------------------
// Every light source in the world: {x, z, r}. Standing inside any radius
// means the night front cannot make that ground deep dark, and the big
// radii (fire, beacon) also warm. Under the Ember Eclipse every lesser
// light burns small — its radius halves — while the beacon's light,
// alone, is untouched: that night it is the one true light.
export function lightSources(state) {
  const out = [];
  const lm = eclipseNow(state) ? ECLIPSE.lightMult : 1;
  if (state.fire.lit) out.push({ x: state.fire.x, z: state.fire.z, r: CRAFT.fireWarmRadius * lm, warm: true });
  if (state.cacheFire && state.cacheFire.lit) out.push({ x: state.cacheFire.x, z: state.cacheFire.z, r: 7 * lm, warm: true });
  if (beaconLit(state)) out.push({ x: state.beacon.x, z: state.beacon.z, r: BEACON.warmRadiusBase + state.beacon.stage, warm: true });
  if (state.decoy && state.decoy.fuel > 0) out.push({ x: state.decoy.x, z: state.decoy.z, r: 8 * lm, warm: false });
  for (const post of state.posts) out.push({ x: post.x, z: post.z, r: (post.r || 7) * lm, warm: true });
  return out;
}
export function inLight(state, x, z, warmOnly = false) {
  for (const s of lightSources(state)) {
    if (warmOnly && !s.warm) continue;
    if (Math.hypot(x - s.x, z - s.z) < s.r) return true;
  }
  return false;
}
export function nearWarmth(state) {
  const p = state.player;
  if (inLight(state, p.x, p.z, true)) return true;
  if (p.lantern) return true; // the lantern's radius travels with the bearer
  return false;
}
// Deep dark: night, west of the front, and not held back by light.
export function deepDark(state, x, z) {
  if (state.phase !== 'night') return false;
  if (x >= state.front.x) return false;
  if (inLight(state, x, z)) return false;
  if (state.player.lantern && Math.hypot(x - state.player.x, z - state.player.z) < CRAFT.lanternRadius * (eclipseNow(state) ? ECLIPSE.lightMult : 1)) return false;
  return true;
}
export function playerDeepDark(state) {
  const p = state.player;
  return deepDark(state, p.x, p.z) && !p.lantern;
}

// ---- the night front -----------------------------------------------------------
// How fast warmth falls at night, away from warmth. The full stack: weather,
// zone, the front (deep 1.7x / twilight 0.4x), a carried light, and boons.
export function warmthFallRate(state) {
  const p = state.player;
  let rate = STATS.warmthNightFall * weatherNow(state).warmthMult;
  rate *= zoneAt(p.x, p.z).warmthMult;
  if (state.phase === 'night') {
    if (playerDeepDark(state)) {
      let deep = FRONT.deepWarmthMult;
      if (hasBoon(state, 'nightsight')) deep = 1 + (deep - 1) / 2;
      if (hasBoon(state, 'nightowl')) deep *= 0.85;
      rate *= deep;
    } else if (p.x < state.front.x) {
      rate *= 1; // behind the front but inside light: normal night cold
    } else {
      rate *= FRONT.twilightWarmthMult;
    }
  }
  if (p.lantern) rate *= CRAFT.lanternWarmFactor;
  else if (p.torch) rate *= CRAFT.torchWarmFactor;
  if (p.warcloak && state.phase === 'night') rate *= 0.8;
  if (hasBoon(state, 'emberblood')) rate *= 0.75;
  return rate;
}
export function warmthSecondsToZero(state) {
  if (nearWarmth(state)) return Infinity;
  return state.player.warmth / warmthFallRate(state);
}

// The front's story for the HUD: where it is, how fast it walks, and when
// it reaches the camp fire.
export function frontInfo(state) {
  const speed = state.phase === 'night' ? state.front.speed
    : frontSpeed(Math.min(state.day, 12)) * (eclipseTonight(state) ? ECLIPSE.frontMult : 1);
  const toCamp = state.fire.x - state.front.x;
  return {
    x: state.front.x, speed,
    reachesCampIn: state.phase === 'night' && toCamp > 0 && speed > 0 ? toCamp / speed : null,
    crossed: state.front.x >= FRONT.endX,
    playerDeep: playerDeepDark(state),
  };
}

// ---- the pack --------------------------------------------------------------
export function packCount(state, id) { return state.player.pack[id] || 0; }
export function addPack(state, id, n) { state.player.pack[id] = packCount(state, id) + n; }
export function packKinds(state) {
  return MATERIAL_IDS.filter((id) => packCount(state, id) > 0).length;
}
export function costFor(state, recipe) {
  const cost = recipe.id === 'beacon'
    ? BEACON_COSTS[Math.min(state.beacon.stage, BEACON_COSTS.length - 1)]
    : recipe.cost;
  const out = {};
  for (const [k, v] of Object.entries(cost)) {
    out[k] = k === 'wood' && hasBoon(state, 'buildershand') ? Math.max(0, v - 1) : v;
  }
  return out;
}
export function recipeById(id) { return RECIPES.find((r) => r.id === id); }
export function stationBuilt(state, id) { return (state.built[id] || 0) > 0; }

// ---- gathering -----------------------------------------------------------
export function nearestNode(state, maxDist = PLAYER.interactRange) {
  const p = state.player;
  let best = null, bestD = maxDist;
  for (const n of state.world.nodes) {
    if (n.hits <= 0) continue;
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d < bestD) { best = n; bestD = d; }
  }
  return best;
}

export function gather(state) {
  const p = state.player;
  const cost = Math.max(2, PLAYER.chopStamina - (hasBoon(state, 'sharpeye') ? 3 : 0));
  if (p.stamina < cost) return 'TIRED — rest to gather';
  const node = nearestNode(state);
  if (!node) return null;
  p.stamina -= cost;
  p.gatherPulse = 1; // vipers notice a gatherer
  const bonus = p.hidepack ? 1 : 0;
  const done = (text) => { state.gathered += 1; state.score += SCORE.perGather; log(state, text, 'good'); return text; };
  if (node.kind === 'tree' || node.kind === 'rock' || node.kind === 'emberrock') {
    const dmg = (node.kind === 'tree' && p.axe) || (node.kind !== 'tree' && p.pick) ? 1.5 : 1;
    node.hits -= dmg;
    // Every swing lands somewhere visible: chips off wood, sparks off stone.
    pushFx(state, node.kind === 'tree' ? 'chip' : 'spark', node.x, node.z);
    if (node.hits > 0) return node.kind === 'tree' ? 'CHOP…' : 'MINE…';
    if (node.kind === 'tree') {
      let wood = (p.axe ? GATHER.treeWoodAxe : GATHER.treeWood) + bonus + (hasBoon(state, 'strongback') ? 1 : 0);
      addPack(state, 'wood', wood);
      state.stats.treesFelled += 1;
      node.regrow = 300; // a sapling takes the stump's place, in time
      let extra = '';
      if (node.zone === 'galewood') { addPack(state, 'resin', 1); extra = ' · +1 RESIN'; }
      if (p.sickle) { addPack(state, 'wax', 1); extra += ' · +1 GALE WAX'; }
      return done(`+${wood} WOOD — tree felled${extra}`);
    }
    if (node.kind === 'rock') {
      const stone = GATHER.rockStone + (p.pick ? 1 : 0) + bonus;
      addPack(state, 'stone', stone);
      addPack(state, 'flint', 1);
      state.stats.rocksCracked += 1;
      node.regrow = 240; // the cliffs shed fresh rock onto the scree
      return done(`+${stone} STONE · +1 FLINT — rock cracked`);
    }
    addPack(state, 'stone', 1);
    addPack(state, 'emberore', 2 + bonus);
    state.stats.rocksCracked += 1;
    node.regrow = 300; // the crater rim calves another ember rock
    return done(`+2 EMBER ORE · +1 STONE — ember rock split`);
  }
  // Picked nodes pay out at once, then regrow.
  const regrow = { bush: 60, garden: 30, reed: 45, saltpan: 90, shroom: 75, sandmound: 120 }[node.kind] || 60;
  node.hits -= 1;
  if (node.hits <= 0) node.regrow = regrow;
  if (node.kind === 'bush' || node.kind === 'garden') {
    const n = GATHER.bushBerries + bonus + (hasBoon(state, 'herbalist') ? 1 : 0);
    addPack(state, 'berries', n);
    return done(`+${n} BERRIES — ${node.kind === 'garden' ? 'garden bed picked' : 'bush picked'}`);
  }
  if (node.kind === 'reed') {
    const n = GATHER.reedFiber + bonus;
    if (p.sickle) {
      addPack(state, 'fiber', n + 1);
      addPack(state, 'flax', 1);
      return done(`+${n + 1} FIBER · +1 REED FLAX — the sickle cuts clean`);
    }
    addPack(state, 'fiber', n);
    return done(`+${n} FIBER — reeds cut`);
  }
  if (node.kind === 'saltpan') {
    const n = GATHER.saltpanSalt + bonus + (hasBoon(state, 'saltluck') ? 1 : 0);
    addPack(state, 'salt', n);
    return done(`+${n} SALT — pan scraped`);
  }
  if (node.kind === 'shroom') {
    const n = GATHER.shroomGlowcap + bonus;
    addPack(state, 'glowcap', n);
    return done(`+${n} GLOWCAP — ring picked`);
  }
  const n = GATHER.sandmoundSand + bonus;
  addPack(state, 'sand', n);
  addPack(state, 'shell', 1);
  return done(`+${n} SAND · +1 SHELL — mound dug`);
}

// ---- crafting ------------------------------------------------------------
export function canCraft(state, id) {
  const r = recipeById(id);
  const p = state.player;
  if (!r) return { ok: false, why: 'no such recipe' };
  if (id === 'beacon' && state.beacon.stage >= 5) return { ok: false, why: 'the beacon stands at stage 5' };
  if (r.station && !stationBuilt(state, r.station)) {
    return { ok: false, why: `needs a ${recipeById(r.station).name} first` };
  }
  if (r.fire && !(state.fire.lit && distToFire(state) < 7)) {
    return { ok: false, why: 'needs a lit campfire, close' };
  }
  const single = {
    campfire: () => state.fire.lit ? 'fire already burning' : null,
    shelter: () => stationBuilt(state, 'shelter') ? 'already built' : null,
    palisade: () => state.ring && state.ring.type === 'palisade' && state.ring.hp > 0 ? 'already raised' : null,
    stonewall: () => state.ring && state.ring.type === 'stonewall' && state.ring.hp > 0 ? 'already raised' : null,
    spikerow: () => state.spikes && state.spikes.uses > 0 ? 'already set' : null,
    saltcircle: () => state.saltCircle ? 'already poured' : null,
    torch: () => p.torch ? 'already carrying one' : null,
    lantern: () => p.lantern ? 'already carrying one' : null,
    axe: () => p.axe ? 'already carrying one' : null,
    pick: () => p.pick ? 'already carrying one' : null,
    spear: () => p.spear ? 'already carrying one' : null,
    emberspear: () => p.emberspear ? 'already carrying one' : null,
    dagger: () => p.dagger ? 'already carrying one' : null,
    hidepack: () => p.hidepack ? 'already wearing one' : null,
    sickle: () => p.sickle ? 'already carrying one' : null,
    warcloak: () => p.warcloak ? 'already wearing one' : null,
  };
  if (single[id]) { const w = single[id](); if (w) return { ok: false, why: w }; }
  if (id === 'snare' && state.snares.filter((s) => s.armed).length >= 3) {
    return { ok: false, why: '3 snares already set' };
  }
  if (r.place && id !== 'beacon' && id !== 'campfire' && stationBuilt(state, id) &&
      !['snare', 'lanternpost', 'leanto', 'waycache', 'waylantern'].includes(id)) {
    return { ok: false, why: 'already built' };
  }
  const cost = costFor(state, r);
  // The full shortfall, not just the first gap: a player planning a
  // build needs every missing piece in one line.
  const missing = [];
  for (const [k, v] of Object.entries(cost)) {
    const short = v - packCount(state, k);
    if (short > 0) missing.push([k, short]);
  }
  if (missing.length) {
    return { ok: false, missing, why: `NEED ${missing.map(([k, v]) => `${v} ${k.toUpperCase()}`).join(' · ')}` };
  }
  return { ok: true };
}

export function craft(state, id) {
  const check = canCraft(state, id);
  if (!check.ok) return check;
  const r = recipeById(id);
  const p = state.player;
  const cost = costFor(state, r);
  for (const [k, v] of Object.entries(cost)) addPack(state, k, -v);
  state.score += SCORE.perCraft;
  const px = p.x + Math.sin(p.angle) * 2.5;
  const pz = p.z + Math.cos(p.angle) * 2.5;
  const place = (sx = px, sz = pz) => {
    state.structures.push({ id, x: sx, z: sz });
    state.built[id] = (state.built[id] || 0) + 1;
    state.builtCount += 1;
  };
  if (id === 'campfire') {
    state.fire = { lit: true, fuel: CRAFT.fireStartFuel, x: px, z: pz };
    state.built.campfire = (state.built.campfire || 0) + 1;
    state.builtCount += 1;
    unlockFeat(state, 'firstfire');
    log(state, 'CAMPFIRE built — warmth and light, wolves keep away', 'good');
  } else if (id === 'beacon') {
    state.beacon.stage += 1;
    pushFx(state, 'stageup', state.beacon.x, state.beacon.z, state.beacon.stage);
    state.beacon.fuel += BEACON.fuelPerStage * (hasBoon(state, 'pyrekeeper') ? 1.25 : 1);
    state.score += SCORE.perBeaconStage;
    if (state.beacon.stage === 1) state.structures.push({ id: 'beacon', x: state.beacon.x, z: state.beacon.z });
    log(state, `BEACON STAGE ${state.beacon.stage} OF 5 raised — the smoke climbs`, 'good');
  } else if (id === 'torch') { p.torch = true; log(state, 'TORCH lit — carry the light with you', 'good'); }
  else if (id === 'lantern') { p.lantern = true; log(state, 'LANTERN lit — the front cannot make your ground deep', 'good'); }
  else if (id === 'axe') { p.axe = true; log(state, 'STONE AXE crafted — trees fall in 2 swings, +1 wood', 'good'); }
  else if (id === 'pick') { p.pick = true; log(state, 'STONE PICK crafted — rocks crack in 2 hits, +1 stone', 'good'); }
  else if (id === 'spear') { p.spear = true; log(state, 'SPEAR crafted — F to thrust', 'good'); }
  else if (id === 'emberspear') { p.emberspear = true; log(state, 'EMBER SPEAR crafted — even a lord feels it', 'good'); }
  else if (id === 'dagger') { p.dagger = true; log(state, 'BONE DAGGER crafted — a fast second blade', 'good'); }
  else if (id === 'hidepack') { p.hidepack = true; log(state, 'HIDE PACK worn — every gather yields +1', 'good'); }
  else if (id === 'sickle') { p.sickle = true; log(state, 'EMBER SICKLE forged — reeds give flax, bark gives wax', 'good'); }
  else if (id === 'warcloak') { p.warcloak = true; log(state, 'EMBER CLOAK worn — the night cold bites at ×0.8', 'good'); }
  else if (id === 'emberoil') { addPack(state, 'emberoil', 1); log(state, 'EMBER OIL rendered — feed a fire +60 s, the beacon +40 s', 'good'); }
  else if (id === 'flare') { p.flares += 1; log(state, 'SIGNAL FLARE rolled — X to burn it', 'good'); }
  else if (id === 'wraithincense') { p.incense += 1; log(state, 'ASH INCENSE rolled — J at night calls an ash wraith out of the dark', 'good'); }
  else if (id === 'bandage') { p.bandages += 1; log(state, 'BANDAGE made — B to use, +25 health', 'good'); }
  else if (FOODS[id]) {
    addPack(state, id, 1);
    state.stats.foodsCooked += 1;
    log(state, `${r.name} made — Q to eat`, 'good');
  } else if (['salve', 'antidote', 'tonic', 'kingsalve', 'ashdraught'].includes(id)) {
    addPack(state, id, 1);
    log(state, `${r.name} brewed — it waits in the pack`, 'good');
  } else if (id === 'snare') {
    state.snares.push({ x: px, z: pz, armed: true });
    state.built.snare = (state.built.snare || 0) + 1;
    state.builtCount += 1;
    log(state, 'SNARE set — the first creature in takes the damage', 'good');
  } else if (id === 'palisade' || id === 'stonewall') {
    state.ring = { type: id, hp: id === 'palisade' ? 3 : 6 };
    place(state.fire.x, state.fire.z);
    log(state, `${r.name} raised round the fire`, 'good');
  } else if (id === 'spikerow') {
    state.spikes = { uses: 4 };
    place(state.fire.x, state.fire.z);
    log(state, 'SPIKE ROW set — chargers will bleed on it', 'good');
  } else if (id === 'saltcircle') {
    state.saltCircle = true;
    place(state.fire.x, state.fire.z);
    log(state, 'SALT CIRCLE poured round the fire — no lord crosses salt', 'good');
  } else if (id === 'decoypy') {
    state.decoy = { x: px, z: pz, fuel: 150 };
    place();
    log(state, 'DECOY PYRE lit — a false fire, brighter than the real one', 'good');
  } else if (id === 'lanternpost') {
    state.posts.push({ x: px, z: pz });
    place();
    log(state, 'LANTERN POST raised — standing light', 'good');
  } else if (id === 'waylantern') {
    state.posts.push({ x: px, z: pz, r: 9 });
    place();
    log(state, 'WAY LANTERN raised — a tall light, warm radius 9', 'good');
  } else if (id === 'waycache') {
    state.cacheFire = { x: px, z: pz, lit: false, fuel: 0 };
    place();
    log(state, 'WAY CACHE raised — feed it wood (R) and it warms radius 7', 'good');
  } else if (id === 'gardenbed') {
    place();
    state.world.nodes.push({
      kind: 'garden', x: px, z: pz, y: state.world.heightAt(px, pz),
      hits: 1, maxHits: 1, regrow: 0, scale: 1, rot: 0, zone: zoneAt(px, pz).id,
    });
    log(state, 'GARDEN BED planted — berries at camp, regrown in 30 s', 'good');
  } else if (id === 'shroomlog') {
    place();
    state.world.nodes.push({
      kind: 'shroom', x: px, z: pz, y: state.world.heightAt(px, pz),
      hits: 2, maxHits: 2, regrow: 0, scale: 1, rot: 0, zone: zoneAt(px, pz).id,
    });
    log(state, 'GLOWCAP LOG laid — glowcaps at camp, regrown like the wild rings', 'good');
  } else {
    // shelter, leanto, watchperch, bellpost, raincatcher, workbench, kiln,
    // forge, dryingrack, smokehouse, stormrod, vat, shrine: placed, and
    // their systems read `built`.
    place();
    log(state, `${r.name} built`, 'good');
  }
  return { ok: true, made: r.name };
}

// ---- eating, medicine, fire ----------------------------------------------
export function eatFood(state) {
  const p = state.player;
  let best = null, bestVal = 0;
  const consider = (id, hunger) => { if (packCount(state, id) > 0 && hunger > bestVal) { best = id; bestVal = hunger; } };
  consider('berries', STATS.berryHunger);
  for (const [id, f] of Object.entries(FOODS)) consider(id, f.hunger);
  if (!best) return 'NOTHING TO EAT';
  if (p.hunger >= STATS.maxHunger && p.hp >= STATS.maxHealth && best === 'berries') return 'ALREADY FULL';
  addPack(state, best, -1);
  const mult = hasBoon(state, 'irongut') ? 1.25 : 1;
  const cm = hasBoon(state, 'campcook') ? 1.25 : 1;
  if (best === 'berries') {
    p.hunger = Math.min(STATS.maxHunger, p.hunger + STATS.berryHunger * mult);
    p.hp = Math.min(STATS.maxHealth, p.hp + STATS.berryHealth * cm);
    state.berriesEaten += 1;
    state.score += SCORE.perBerryEaten;
    return `+${Math.round(STATS.berryHunger * mult)} HUNGER · +${Math.round(STATS.berryHealth * cm)} HEALTH`;
  }
  const f = FOODS[best];
  if (best === 'snowtart') state.stats.tartsEaten += 1;
  p.hunger = Math.min(STATS.maxHunger, p.hunger + f.hunger * mult);
  p.hp = Math.min(STATS.maxHealth, p.hp + f.hp * cm);
  p.warmth = Math.min(STATS.maxWarmth, p.warmth + f.warmth * cm);
  p.stamina = Math.min(STATS.maxStamina, p.stamina + f.stamina);
  return `${f.name} — +${Math.round(f.hunger * mult)} HUNGER`;
}

export function useItem(state, id) {
  const p = state.player;
  if (id === 'bandage') {
    if (p.bandages <= 0) return 'NO BANDAGES — craft one (fiber + berries)';
    if (p.hp >= STATS.maxHealth) return 'ALREADY AT FULL HEALTH';
    p.bandages -= 1;
    p.hp = Math.min(STATS.maxHealth, p.hp + 25);
    state.stats.medicinesUsed += 1;
    return '+25 HEALTH';
  }
  if (id === 'incense') {
    if (p.incense <= 0) return 'NO ASH INCENSE — roll one (wax, glowcap, salt)';
    if (state.phase !== 'night') return 'BURN IT AT NIGHT — THE ASH ONLY ANSWERS THE DARK';
    p.incense -= 1;
    // It rises in the dark west of the castaway, on the island: if the
    // west point falls in the sea, the east point answers instead.
    let wx = p.x - 14, wz = p.z;
    if (Math.hypot(wx, wz) > WORLD.shore - 2) { wx = p.x + 14; wz = p.z; }
    if (Math.hypot(wx, wz) > WORLD.shore - 2) { wx = p.x; wz = p.z - 14; }
    state.creatures.push({
      type: 'wraith', x: wx, z: wz, hp: CREATURES.wraith.hp, state: 'wait',
      stateT: 0, cooldown: 0, fleeing: false, y: 0, attached: false,
    });
    log(state, 'ASH INCENSE BURNS — AN ASH WRAITH RISES IN THE DARK', 'warn');
    return 'THE ASH WRAITH RISES — IT DROPS AN ASH PEARL';
  }
  if (packCount(state, id) <= 0) return `NO ${id.toUpperCase()} IN THE PACK`;
  if (id === 'salve') {
    if (p.hp >= STATS.maxHealth) return 'ALREADY AT FULL HEALTH';
    addPack(state, 'salve', -1);
    p.hp = Math.min(STATS.maxHealth, p.hp + 45);
    state.stats.medicinesUsed += 1;
    return '+45 HEALTH';
  }
  if (id === 'antidote') {
    if (p.poisonT <= 0) return 'NO VENOM TO CURE';
    addPack(state, 'antidote', -1);
    p.poisonT = 0;
    state.stats.medicinesUsed += 1;
    return 'VENOM CURED';
  }
  if (id === 'tonic') {
    addPack(state, 'tonic', -1);
    p.hp = Math.min(STATS.maxHealth, p.hp + 20);
    p.warmth = Math.min(STATS.maxWarmth, p.warmth + 40);
    state.stats.medicinesUsed += 1;
    return '+20 HEALTH · +40 WARMTH';
  }
  if (id === 'kingsalve') {
    if (p.hp >= STATS.maxHealth && p.warmth >= STATS.maxWarmth) return 'NOTHING TO MEND';
    addPack(state, 'kingsalve', -1);
    p.hp = Math.min(STATS.maxHealth, p.hp + 70);
    p.warmth = Math.min(STATS.maxWarmth, p.warmth + 20);
    state.stats.medicinesUsed += 1;
    state.stats.kingsalves += 1;
    return '+70 HEALTH · +20 WARMTH';
  }
  if (id === 'ashdraught') {
    if (p.poisonT <= 0 && p.hp >= STATS.maxHealth && p.warmth >= STATS.maxWarmth) return 'NOTHING FOR IT TO CURE';
    addPack(state, 'ashdraught', -1);
    p.poisonT = 0;
    p.hp = Math.min(STATS.maxHealth, p.hp + 15);
    p.warmth = Math.min(STATS.maxWarmth, p.warmth + 30);
    state.stats.medicinesUsed += 1;
    return 'VENOM CURED · +15 HEALTH · +30 WARMTH';
  }
  if (id === 'waterskin') {
    if (p.waterskins <= 0) return 'NO WATER SKINS';
    if (p.stamina >= STATS.maxStamina) return 'ALREADY RESTED';
    p.waterskins -= 1;
    p.stamina = Math.min(STATS.maxStamina, p.stamina + 35);
    return '+35 STAMINA';
  }
  return null;
}

export function feedFire(state) {
  const p = state.player;
  // R at the beacon feeds it ember oil — the King's one answer. The
  // beacon stands a few paces from the camp fire, so "at the beacon"
  // must mean practically standing on it: wider tests (range-only,
  // then nearer-than-the-fire) both routed ordinary fire-feeding
  // into the beacon and starved the camp fire to death.
  const dBeacon = Math.hypot(p.x - state.beacon.x, p.z - state.beacon.z);
  if (state.beacon.stage > 0 && dBeacon < 1.6) {
    return feedBeacon(state);
  }
  // Otherwise feed the nearest fire point: the camp fire or the way cache.
  let target = state.fire, name = 'FIRE';
  if (state.cacheFire && Math.hypot(p.x - state.cacheFire.x, p.z - state.cacheFire.z) < Math.hypot(p.x - state.fire.x, p.z - state.fire.z)) {
    target = state.cacheFire; name = 'WAY CACHE';
  }
  if (Math.hypot(p.x - target.x, p.z - target.z) > 4.5) return 'MOVE CLOSER TO THE FIRE';
  const per = CRAFT.fireFuelPerWood * (hasBoon(state, 'firefriend') ? 1.5 : 1) * (hasBoon(state, 'emberhands') ? 1.5 : 1);
  if (packCount(state, 'wood') > 0) {
    addPack(state, 'wood', -1);
    target.lit = true;
    target.fuel += target.fuel > 0 ? per : CRAFT.fireFuelPerWood;
    state.firesFed += 1;
    pushFx(state, 'feed', target.x, target.z);
    return `${name} FED · +${Math.round(per)} S`;
  }
  if (packCount(state, 'emberoil') > 0) {
    addPack(state, 'emberoil', -1);
    target.lit = true;
    target.fuel += 60;
    state.firesFed += 1;
    pushFx(state, 'feed', target.x, target.z);
    return `${name} FED WITH EMBER OIL · +60 S`;
  }
  return 'NO WOOD — chop a tree first';
}

export function feedBeacon(state) {
  const p = state.player;
  if (state.beacon.stage <= 0) return 'NO BEACON TO FEED';
  if (Math.hypot(p.x - state.beacon.x, p.z - state.beacon.z) > 5) return 'MOVE CLOSER TO THE BEACON';
  if (packCount(state, 'emberoil') <= 0) return 'NO EMBER OIL — render resin and glowcap';
  addPack(state, 'emberoil', -1);
  state.beacon.fuel += BEACON.fuelPerOil;
  state.firesFed += 1;
  pushFx(state, 'feed', state.beacon.x, state.beacon.z);
  log(state, `BEACON FED — +${BEACON.fuelPerOil} S OF FLAME`, 'good');
  return `BEACON FED · +${BEACON.fuelPerOil} S`;
}

export function burnFlare(state) {
  const p = state.player;
  if (p.flares <= 0) {
    log(state, 'NO FLARE — CRAFT ONE (FIRE & LIGHT)', 'warn');
    return 'NO FLARE — CRAFT ONE (FIRE & LIGHT)';
  }
  p.flares -= 1;
  pushFx(state, 'flare', p.x, p.z);
  for (const c of state.creatures) { c.fleeing = true; c.state = 'flee'; }
  if (state.lord) recoilLord(state, 10);
  log(state, 'FLARE BURNS — the dark itself flinches', 'good');
  return 'FLARE BURNS WHITE';
}

export function weaponDamage(state) {
  const p = state.player;
  let base = 0;
  if (p.emberspear) base = 60;
  else if (p.spear) base = 40;
  else if (p.dagger) base = 25;
  return base > 0 ? base + (hasBoon(state, 'strongarms') ? 10 : 0) : 0;
}

export function thrustSpear(state) {
  const p = state.player;
  const dmg = weaponDamage(state);
  if (dmg === 0) return 'NO BLADE — craft a spear, dagger or ember spear';
  let range = 3.2;
  const perch = state.structures.find((s) => s.id === 'watchperch');
  if (perch && Math.hypot(p.x - perch.x, p.z - perch.z) < 18) range += 1.5;
  let hit = 0;
  for (const c of state.creatures) {
    if (c.hp <= 0 || c.fleeing) continue;
    const d = Math.hypot(c.x - p.x, c.z - p.z);
    if (d > range) continue;
    const ang = Math.atan2(c.x - p.x, c.z - p.z);
    let diff = Math.abs(ang - p.angle) % (Math.PI * 2);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    if (diff > 1.1) continue;
    c.hp -= dmg;
    pushFx(state, 'hit', c.x, c.z, dmg, c);
    c.fleeing = true;
    c.state = 'flee';
    hit++;
    state.stats.thrusts += 1;
    if (c.hp <= 0) slayCreature(state, c);
    else { state.creaturesDrivenOff += 1; log(state, `${CREATURES[c.type].name} driven off`, 'good'); }
  }
  // A thrust can also reach the lord: it cannot be killed, only turned.
  if (state.lord && !state.lord.done) {
    const d = Math.hypot(state.lord.x - p.x, state.lord.z - p.z);
    if (d <= range + 0.5) { recoilLord(state, p.emberspear ? 6 : 3); hit++; }
  }
  return hit > 0 ? `THRUST HITS ${hit}` : 'THRUST SWINGS AT AIR';
}

export function slayCreature(state, c) {
  pushFx(state, 'slay', c.x, c.z, 0, c);
  state.creaturesSlain += 1;
  if (c.type === 'wraith') state.stats.wraithsSlain += 1;
  state.score += CREATURES[c.type].slayScore;
  for (const [k, v] of Object.entries(CREATURES[c.type].drops)) addPack(state, k, v);
  log(state, `${CREATURES[c.type].name} slain (+${CREATURES[c.type].slayScore}) — its meat and hide are yours`, 'good');
}

export function recoilLord(state, metres) {
  const lord = state.lord;
  if (!lord) return;
  pushFx(state, 'lordhit', lord.x, lord.z, metres);
  const d = Math.hypot(lord.x - state.fire.x, lord.z - state.fire.z) || 1;
  lord.x += ((lord.x - state.fire.x) / d) * metres;
  lord.z += ((lord.z - state.fire.z) / d) * metres;
  lord.stampT = 0;
  log(state, `${LORDS[lord.type].name} recoils`, 'warn');
}

// ---- feats & boons ---------------------------------------------------------
export function unlockFeat(state, id) {
  if (state.feats.includes(id)) return;
  state.feats.push(id);
  state.score += SCORE.perFeat;
  const f = FEATS.find((x) => x.id === id);
  log(state, `FEAT — ${f ? f.name : id} (+${SCORE.perFeat})`, 'good');
}

export function checkFeats(state) {
  const s = state.stats, p = state.player;
  if (state.creaturesDrivenOff >= 1) unlockFeat(state, 'firstblood');
  if (state.creaturesDrivenOff >= 15) unlockFeat(state, 'packbreaker');
  if (s.thrusts >= 5) unlockFeat(state, 'spearhand');
  if (s.snareCatches >= 3) unlockFeat(state, 'trapper');
  if (s.treesFelled >= 15) unlockFeat(state, 'lumberjack');
  if (s.rocksCracked >= 10) unlockFeat(state, 'quarryman');
  if (state.gathered >= 60) unlockFeat(state, 'forager');
  if (state.gathered >= 150) unlockFeat(state, 'provident');
  if (state.builtCount >= 8) unlockFeat(state, 'builder');
  if (state.builtCount >= 16) unlockFeat(state, 'architect');
  if (s.foodsCooked >= 6) unlockFeat(state, 'chef');
  if (state.firesFed >= 25) unlockFeat(state, 'firekeeper');
  if (s.medicinesUsed >= 4) unlockFeat(state, 'medic');
  if (state.lordsAnswered >= 1) unlockFeat(state, 'lordanswered');
  if (state.beacon.stage >= 1) unlockFeat(state, 'beacon1');
  if (state.beacon.stage >= 3) unlockFeat(state, 'beacon3');
  if (state.beacon.stage >= 5) unlockFeat(state, 'beacon5');
  if (state.nightsSurvived >= 3) unlockFeat(state, 'nights3');
  if (state.nightsSurvived >= 6) unlockFeat(state, 'nights6');
  if (state.nightsSurvived >= 9) unlockFeat(state, 'nights9');
  if (state.nightsSurvived >= 12) unlockFeat(state, 'nights12');
  if (packKinds(state) >= 12) unlockFeat(state, 'fullpack');
  if (s.stormSurvived) unlockFeat(state, 'stormrider');
  if (s.eclipseSurvived) unlockFeat(state, 'eclipsewatcher');
  if ((state.built.waylantern || 0) >= 3) unlockFeat(state, 'wayfarer');
  if (s.kingsalves >= 2) unlockFeat(state, 'royalphysic');
  if (s.wraithsSlain >= 1) unlockFeat(state, 'wraithbane');
  if (s.tartsEaten >= 1) unlockFeat(state, 'sweettooth');
  if (s.pitchRendered >= 3) unlockFeat(state, 'renderer');
  void p;
}

// The run's grade, and what the next grade asks for. Printed on the
// campaign frame; computed from nights, beacon and feats alone.
export function gradeFor(state) {
  const n = state.nightsSurvived, b = state.beacon.stage, f = state.feats.length;
  if (n >= 12 && b >= 5 && f >= 18) return { grade: 'S', next: 'THE ISLAND IS DONE — NOTHING ABOVE S' };
  if (n >= 12 && b >= 3) return { grade: 'A', next: `S AT BEACON STAGE 5 AND ${Math.max(0, 18 - f)} MORE FEATS` };
  if (n >= 9) return { grade: 'A', next: 'S AT 12 NIGHTS HELD, BEACON 5, 18 FEATS' };
  if (n >= 6) return { grade: 'B', next: 'A AT 9 NIGHTS HELD' };
  if (n >= 3) return { grade: 'C', next: 'B AT 6 NIGHTS HELD' };
  return { grade: 'D', next: 'C AT 3 NIGHTS HELD' };
}

// The six stranger boons ride in a fourth, wandering dawn slot, drawn
// on their own dawn-seeded stream — the classic three draws above keep
// their pool, their order and their rng, so every replay of the first
// eighteen boons stays exact while all twenty-four can be kept.
const WANDERING_BOONS = ['emberhands', 'nightowl', 'strongarms', 'campcook', 'longstride', 'pyrekeeper'];

function offerBoons(state) {
  const pool = BOONS.filter((b) => !state.boons.includes(b.id) && !WANDERING_BOONS.includes(b.id));
  const offer = [];
  while (offer.length < 3 && pool.length > 0) {
    const i = Math.floor(state.rng() * pool.length);
    offer.push(pool.splice(i, 1)[0].id);
  }
  const strangers = BOONS.filter((b) => WANDERING_BOONS.includes(b.id) && !state.boons.includes(b.id));
  if (strangers.length) {
    const i = Math.floor(mulberry32(state.seed * 131 + state.day)() * strangers.length);
    offer.push(strangers[i].id);
  }
  state.boonOffer = offer.length ? offer : null;
  if (state.boonOffer) {
    log(state, `Dawn offers: ${offer.map((id) => BOONS.find((b) => b.id === id).name).join(' · ')}`, 'good');
  }
}

export function chooseBoon(state, index) {
  if (!state.boonOffer || !state.boonOffer[index]) return;
  const id = state.boonOffer[index];
  state.boons.push(id);
  state.boonOffer = null;
  pushFx(state, 'boon', state.player.x, state.player.z);
  log(state, `BOON KEPT — ${BOONS.find((b) => b.id === id).name}`, 'good');
}

// ---- creatures -----------------------------------------------------------
function spawnNightCreatures(state) {
  const table = NIGHTS[Math.min(state.day, 12) - 1];
  const p = state.player;
  for (const [type, count] of Object.entries(table.counts)) {
    const cfg = CREATURES[type];
    for (let i = 0; i < count; i++) {
      const a = state.rng() * Math.PI * 2;
      const d = cfg.spawnDistance + state.rng() * 8;
      state.creatures.push({
        type,
        x: p.x + Math.cos(a) * d,
        z: p.z + Math.sin(a) * d,
        hp: cfg.hp,
        state: { wolf: 'prowl', boar: 'graze', crab: 'scuttle', hawk: 'circle', hound: 'stalk', viper: 'coil', bat: 'circle', toad: 'sit', stalker: 'wait', lynx: 'stalk', leech: 'creep', scorpion: 'burrow' }[type],
        stateT: 0, cooldown: 0, fleeing: false, y: (type === 'hawk' || type === 'bat') ? 9 : 0,
        attached: false,
      });
    }
  }
  const parts = Object.entries(table.counts).map(([t, n]) => `${n} ${CREATURES[t].plural}`).join(' · ');
  log(state, `Night ${state.day} falls — ${parts} in the dark`, 'warn');
}

function moveToward(c, tx, tz, speed, dt) {
  const dx = tx - c.x, dz = tz - c.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.01) return;
  c.x += (dx / d) * speed * dt;
  c.z += (dz / d) * speed * dt;
}

function hurtPlayer(state, dmg) {
  const p = state.player;
  const real = hasBoon(state, 'wolfscar') ? dmg * 0.8 : dmg;
  p.hp -= real;
  pushFx(state, 'phit', p.x, p.z, Math.round(real));
  return real;
}

// Bold = the front has passed the creature, so the deep dark holds it.
// In twilight (east of the front) nothing charges: it only closes in.
function creatureBold(state, c) {
  return state.phase !== 'night' || c.x <= state.front.x + 2 || inLight(state, c.x, c.z);
}

function stepCreature(state, c, dt) {
  const p = state.player;
  const cfg = CREATURES[c.type];
  // Every step a creature takes goes through mv: under the Ember Eclipse
  // the whole pack runs ×1.5 fast. (Night lords keep their own pace —
  // stepLord calls moveToward directly.)
  const spd = packSpeedMult(state);
  const mv = (cc, tx, tz, speed, dtt) => moveToward(cc, tx, tz, speed * spd, dtt);
  c.stateT += dt;
  if (c.cooldown > 0) c.cooldown -= dt;
  const dPlayer = Math.hypot(c.x - p.x, c.z - p.z);
  const dFire = Math.hypot(c.x - state.fire.x, c.z - state.fire.z);
  const bold = creatureBold(state, c);

  // Dawn: everything flees, and each one that leaves scores.
  if (state.phase === 'day') {
    if (!c.fleeing) {
      c.fleeing = true;
      c.state = 'flee';
      if (c.hp > 0) {
        state.score += cfg.evadeScore;
        state.creaturesDrivenOff += 1;
      }
    }
    if (c.attached) { c.attached = false; p.leeches = Math.max(0, p.leeches - 1); }
    mv(c, c.x + (c.x - p.x), c.z + (c.z - p.z), cfg.speed * 1.2, dt);
    if (Math.hypot(c.x - p.x, c.z - p.z) > 60) c.hp = 0; // gone
    return;
  }

  // Snares: first creature to step in is hurt and flees.
  for (const s of state.snares) {
    if (!s.armed) continue;
    if (Math.hypot(c.x - s.x, c.z - s.z) < 1.3) {
      s.armed = false;
      c.hp -= 25 + (hasBoon(state, 'trapperseye') ? 15 : 0);
      c.fleeing = true;
      c.state = 'flee';
      state.creaturesDrivenOff += 1;
      state.stats.snareCatches += 1;
      log(state, `SNARE snaps — ${cfg.name} hurt and flees`, 'good');
      if (c.hp <= 0) slayCreature(state, c);
      return;
    }
  }

  // The salt circle: crawlers and creepers cannot cross it at all.
  if (state.saltCircle && ['crab', 'scorpion', 'leech', 'viper', 'toad'].includes(c.type)) {
    if (dFire < 11 && !c.fleeing) {
      c.state = cfg.intent ? c.state : c.state;
      mv(c, c.x + (c.x - state.fire.x), c.z + (c.z - state.fire.z), cfg.speed, dt);
      return;
    }
  }

  // Rings and spikes stop a charge at the fire's edge.
  if (c.state === 'charge' && dFire < 8.5 && !c.fleeing) {
    if (state.spikes && state.spikes.uses > 0) {
      state.spikes.uses -= 1;
      c.hp -= 25;
      c.fleeing = true;
      c.state = 'flee';
      state.creaturesDrivenOff += 1;
      state.chargesSurvived += 1;
      log(state, `SPIKE ROW — a ${cfg.name} charge breaks bleeding (${state.spikes.uses} uses left)`, 'good');
      if (c.hp <= 0) slayCreature(state, c);
      return;
    }
    if (state.ring && state.ring.hp > 0) {
      if (c.type === 'boar' && state.ring.type === 'stonewall') {
        // Boars stop dead on stone and lose heart entirely.
        c.fleeing = true; c.state = 'flee';
        state.ring.hp -= 1;
        state.chargesSurvived += 1;
        state.creaturesDrivenOff += 1;
        log(state, `STONE WALL — the boar stops dead (${state.ring.hp} left)`, 'good');
        return;
      }
      state.ring.hp -= 1;
      state.chargesSurvived += 1;
      c.fleeing = true;
      c.state = 'flee';
      state.creaturesDrivenOff += 1;
      log(state, `${state.ring.type === 'stonewall' ? 'STONE WALL' : 'PALISADE'} holds — a ${cfg.name} charge breaks (${state.ring.hp} left)`, 'good');
      return;
    }
  }

  const fleeOut = () => mv(c, c.x + (c.x - p.x), c.z + (c.z - p.z), cfg.speed, dt);
  if (c.fleeing) { fleeOut(); return; }

  if (c.type === 'wolf') {
    let speed = cfg.speed;
    if (state.lord && state.lord.type === 'shepherd' && !state.lord.done) speed += 1.5;
    const fireLow = !state.fire.lit || state.fire.fuel < 20;
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      state.stats.bites += 1;
      log(state, `ASHWOLF BITE −${cfg.attackDamage} health`, 'bad');
      return;
    }
    if (bold && state.time > state.firstChargeHeld && (fireLow || dPlayer > CRAFT.fireWarmRadius + 4)) {
      c.state = 'charge';
      mv(c, p.x, p.z, speed, dt);
    } else if (dFire < CRAFT.fireWolfRadius + 1.5) {
      c.state = 'prowl';
      const a = Math.atan2(c.z - state.fire.z, c.x - state.fire.x) + dt * 0.25;
      const r = CRAFT.fireWolfRadius + 1.2;
      c.x = state.fire.x + Math.cos(a) * r;
      c.z = state.fire.z + Math.sin(a) * r;
    } else {
      c.state = 'circle';
      mv(c, state.fire.x, state.fire.z, speed * 0.6, dt);
    }
    return;
  }

  if (c.type === 'boar') {
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      state.stats.charges += 1;
      state.chargesSurvived += 1;
      log(state, `BOAR RAM −${cfg.attackDamage} health`, 'bad');
      p.x += (p.x - c.x) / Math.max(dPlayer, 0.1) * 1.2;
      p.z += (p.z - c.z) / Math.max(dPlayer, 0.1) * 1.2;
      c.state = 'graze';
      return;
    }
    if (bold && dPlayer < 8) {
      c.state = 'charge';
      mv(c, p.x, p.z, cfg.speed, dt);
    } else {
      c.state = 'graze';
      if (c.stateT > 2) {
        c.stateT = 0;
        c.gx = c.x + (state.rng() - 0.5) * 6;
        c.gz = c.z + (state.rng() - 0.5) * 6;
      }
      if (c.gx !== undefined) mv(c, c.gx, c.gz, 1.2, dt);
    }
    return;
  }

  if (c.type === 'crab') {
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      c.cooldown = cfg.attackCooldown;
      if (packCount(state, 'berries') >= 2) {
        addPack(state, 'berries', -2);
        state.stats.steals += 1;
        c.state = 'steal';
        c.fleeing = true;
        log(state, 'EMBER CRAB steals 2 berries and scuttles off', 'bad');
      } else {
        hurtPlayer(state, cfg.attackDamage);
        state.stats.bites += 1;
        c.fleeing = true;
        c.state = 'flee';
        log(state, `EMBER CRAB PINCH −${cfg.attackDamage} health`, 'bad');
      }
      return;
    }
    c.state = 'scuttle';
    mv(c, p.x, p.z, cfg.speed, dt);
    return;
  }

  if (c.type === 'hawk' || c.type === 'bat') {
    const bell = state.structures.find((s) => s.id === 'bellpost');
    const bellSafe = bell && Math.hypot(p.x - bell.x, p.z - bell.z) < 12;
    if (c.state === 'dive' || c.state === 'swoop') {
      mv(c, p.x, p.z, cfg.speed * 1.4, dt);
      c.y = Math.max(1.2, c.y - 7 * dt);
      if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
        c.cooldown = cfg.attackCooldown;
        if (c.type === 'hawk') {
          hurtPlayer(state, cfg.attackDamage);
          state.stats.dives += 1;
          log(state, `NIGHT HAWK DIVE −${cfg.attackDamage} health`, 'bad');
        } else {
          p.stamina = Math.max(0, p.stamina - 20);
          log(state, 'GALE BAT SWOOP — −20 stamina', 'bad');
        }
        c.state = 'circle';
        c.y = 9;
      }
      return;
    }
    c.y = 9;
    const a = Math.atan2(c.z - p.z, c.x - p.x) + dt * 0.5;
    c.x = p.x + Math.cos(a) * 6;
    c.z = p.z + Math.sin(a) * 6;
    const awayFromFire = distToFire(state) > CRAFT.fireWarmRadius;
    if (bold && !bellSafe && awayFromFire && dPlayer < 14 && state.time > state.firstChargeHeld) {
      c.state = c.type === 'hawk' ? 'dive' : 'swoop';
    } else c.state = 'circle';
    return;
  }

  if (c.type === 'hound') {
    // Hit-and-run: bite, then flee out to 15 m and come again. A carried
    // light keeps it honest: it will not close on a torch or lantern.
    if (c.state === 'run') {
      mv(c, c.x + (c.x - p.x), c.z + (c.z - p.z), cfg.speed, dt);
      if (dPlayer > 15) c.state = 'stalk';
      return;
    }
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      state.stats.bites += 1;
      c.state = 'run';
      log(state, `ASH HOUND BITE −${cfg.attackDamage} — it runs`, 'bad');
      return;
    }
    const lit = p.torch || p.lantern;
    if (lit && dPlayer < 5) { c.state = 'stalk'; return; }
    if (bold) { c.state = 'stalk'; mv(c, p.x, p.z, cfg.speed, dt); }
    return;
  }

  if (c.type === 'viper') {
    // Coiled by the harvest. It strikes only a gatherer who works nearby.
    if (p.gatherPulse > 0 && dPlayer < 5 && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      p.poisonT = 5;
      c.cooldown = cfg.attackCooldown;
      c.state = 'strike';
      log(state, `THORN VIPER STRIKE −${cfg.attackDamage} — venom in the blood`, 'bad');
      return;
    }
    c.state = 'coil';
    return;
  }

  if (c.type === 'toad') {
    if (dPlayer < cfg.attackRange && dPlayer > 2.5 && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      c.state = 'spit';
      log(state, `MIRE TOAD SPIT −${cfg.attackDamage} health`, 'bad');
      return;
    }
    c.state = 'sit';
    if (dPlayer > 10) mv(c, p.x, p.z, cfg.speed, dt);
    return;
  }

  if (c.type === 'stalker') {
    // The fastest thing on the island, and the most patient: it waits in
    // the deep dark and charges only once the front has passed it.
    if (!bold) { c.state = 'wait'; return; }
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      state.stats.charges += 1;
      log(state, `SALT STALKER SLAM −${cfg.attackDamage} health`, 'bad');
      c.state = 'wait';
      c.x -= 12; // it melts back west into the dark
      return;
    }
    c.state = 'charge';
    mv(c, p.x, p.z, cfg.speed, dt);
    return;
  }

  if (c.type === 'lynx') {
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      state.stats.bites += 1;
      log(state, `REED LYNX POUNCE −${cfg.attackDamage} health`, 'bad');
      c.state = 'stalk';
      return;
    }
    // It charges a turned back or an empty belly, and nothing else.
    const ang = Math.atan2(c.x - p.x, c.z - p.z);
    let diff = Math.abs(ang - p.angle) % (Math.PI * 2);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    const backTurned = diff < 1.0; // the lynx is behind the player's facing
    if (bold && dPlayer < 13 && (backTurned || p.hunger < 30) && state.time > state.firstChargeHeld) {
      c.state = 'charge';
      mv(c, p.x, p.z, cfg.speed, dt);
    } else {
      c.state = 'stalk';
      // Hold a 12 m ring round the player.
      const a = Math.atan2(c.z - p.z, c.x - p.x) + dt * 0.3;
      c.x = p.x + Math.cos(a) * 12;
      c.z = p.z + Math.sin(a) * 12;
    }
    return;
  }

  if (c.type === 'leech') {
    if (c.attached) {
      c.x = p.x; c.z = p.z;
      return;
    }
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      c.attached = true;
      p.leeches += 1;
      c.cooldown = cfg.attackCooldown;
      c.state = 'latch';
      log(state, 'BOG LEECH LATCHED — sprint to shake it off', 'bad');
      return;
    }
    c.state = 'creep';
    mv(c, p.x, p.z, cfg.speed, dt);
    return;
  }

  if (c.type === 'wraith') {
    // The stalker's patience in a colder shape: it waits in the deep
    // dark and charges only once the front has passed it — and what it
    // drops is the only ash pearl on the island.
    if (!bold) { c.state = 'wait'; return; }
    if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
      hurtPlayer(state, cfg.attackDamage);
      c.cooldown = cfg.attackCooldown;
      state.stats.charges += 1;
      log(state, `ASH WRAITH SLAM −${cfg.attackDamage} health`, 'bad');
      c.state = 'wait';
      c.x -= 12; // it melts back west into the dark
      return;
    }
    c.state = 'charge';
    mv(c, p.x, p.z, cfg.speed, dt);
    return;
  }

  // scorpion: burrowed until the player comes close, then it rises.
  if (c.state === 'burrow') {
    if (dPlayer < 3) {
      c.state = 'sting';
      log(state, 'A DUNE SCORPION RISES FROM THE SAND', 'warn');
    }
    return;
  }
  if (dPlayer < cfg.attackRange && c.cooldown <= 0) {
    hurtPlayer(state, cfg.attackDamage);
    c.cooldown = cfg.attackCooldown;
    state.stats.bites += 1;
    log(state, `DUNE SCORPION STING −${cfg.attackDamage} health`, 'bad');
    c.state = 'burrow';
    return;
  }
  mv(c, p.x, p.z, cfg.speed, dt);
}

// ---- night lords -----------------------------------------------------------
function spawnLord(state, type) {
  const cfg = LORDS[type];
  const p = state.player;
  let x = -40, z = p.z;
  if (type === 'mother') { x = state.fire.x + 14; z = state.fire.z; }
  if (type === 'pilgrim') { x = state.front.x; z = state.fire.z - 10; }
  if (type === 'king') { x = -30; z = state.beacon.z - 14; }
  state.lord = {
    type, x, z, stepT: 0, stampT: 0, patchT: 6, angle: 0, done: false,
    answered: false, heldT: 0, shakeT: 0,
  };
  // The answer, checked at the door: salt poured, tonic held, decoy built.
  if (type === 'shepherd' && state.saltCircle) markLordAnswered(state);
  if (type === 'mother' && packCount(state, 'tonic') > 0) markLordAnswered(state);
  state.banner = `${cfg.name} WALKS TONIGHT`;
  state.bannerT = 5;
  log(state, `${cfg.name} walks tonight — ${cfg.answerLine}`, 'warn');
}

function markLordAnswered(state) {
  if (!state.lord || state.lord.answered) return;
  state.lord.answered = true;
  state.lordsAnswered += 1;
  state.score += SCORE.perLordAnswered;
  log(state, `THE LORD IS TURNED ASIDE (+${SCORE.perLordAnswered})`, 'good');
}

export function lordStepIndex(state) {
  const lord = state.lord;
  if (!lord || lord.done) return -1;
  if (lord.type === 'shepherd') return lord.stampT > 0 ? 2 : 0;
  if (lord.type === 'mother') return state.patches.length > 0 ? 1 : 0;
  if (lord.type === 'pilgrim') return lord.stampT > 0 ? 2 : 0;
  if (lord.type === 'king') return lord.heldT > 0 ? 2 : 0;
  return 0;
}

function stepLord(state, dt) {
  const lord = state.lord;
  if (!lord || lord.done) return;
  const cfg = LORDS[lord.type];
  lord.stepT += dt;
  const fire = state.fire;
  // The brightest light is the decoy while it burns, else the camp fire.
  const target = state.decoy && state.decoy.fuel > 0 ? state.decoy : fire;
  if (lord.type === 'shepherd') {
    const d = Math.hypot(lord.x - fire.x, lord.z - fire.z);
    if (state.saltCircle && d < 11.5) {
      lord.heldT += dt;
      if (lord.heldT > 45) { lord.done = true; log(state, 'THE PALE SHEPHERD turns from the salt and goes', 'good'); }
      return;
    }
    if (d > 2.5) { moveToward(lord, fire.x, fire.z, cfg.speed, dt); lord.stampT = 0; return; }
    lord.stampT += dt;
    if (lord.stampT >= 3) {
      fire.fuel = 0; fire.lit = false;
      lord.done = true;
      log(state, 'THE PALE SHEPHERD stamps the fire out', 'bad');
    }
    return;
  }
  if (lord.type === 'mother') {
    lord.angle += dt * (cfg.speed / 14);
    lord.x = fire.x + Math.cos(lord.angle) * 14;
    lord.z = fire.z + Math.sin(lord.angle) * 14;
    lord.patchT -= dt;
    if (lord.patchT <= 0) {
      lord.patchT = 12;
      for (let i = 0; i < 3; i++) {
        const a = state.rng() * Math.PI * 2;
        const r = 6 + state.rng() * 10;
        state.patches.push({ x: fire.x + Math.cos(a) * r, z: fire.z + Math.sin(a) * r, t: 20 });
      }
      log(state, 'THE ASHMOTHER rains fire on the camp', 'warn');
    }
    return;
  }
  if (lord.type === 'pilgrim') {
    // He strides with the front, making for the brightest light on the rim.
    lord.x = Math.max(lord.x, state.front.x);
    const d = Math.hypot(lord.x - target.x, lord.z - target.z);
    if (d > 4) {
      moveToward(lord, target.x, target.z, cfg.speed, dt);
      lord.z += (target.z - lord.z) * dt * 0.4;
      lord.stampT = 0;
    } else {
      lord.stampT += dt;
      if (lord.stampT >= 2) {
        if (target === state.decoy) {
          state.decoy.fuel = 0;
          markLordAnswered(state);
          log(state, 'THE LONG PILGRIM stamps the decoy pyre flat — the real fire stands', 'good');
        } else {
          fire.fuel = 0; fire.lit = false;
          log(state, 'THE LONG PILGRIM stamps the fire out', 'bad');
        }
        lord.done = true;
      }
    }
    // His stride shakes the ground: stamina bleeds near him.
    lord.shakeT -= dt;
    const pd = Math.hypot(lord.x - state.player.x, lord.z - state.player.z);
    if (pd < 6 && lord.shakeT <= 0) {
      lord.shakeT = 3;
      state.player.stamina = Math.max(0, state.player.stamina - 10);
      log(state, 'THE GROUND SHAKES — −10 stamina', 'warn');
    }
    return;
  }
  // the king: straight for the beacon.
  const b = state.beacon;
  const d = Math.hypot(lord.x - b.x, lord.z - b.z);
  if (d > 3) { moveToward(lord, b.x, b.z, cfg.speed, dt); return; }
  if (b.fuel > 0) {
    lord.heldT += dt;
    if (!lord.answered) markLordAnswered(state);
  } else if (b.stage > 0) {
    b.fuel = 0;
    lord.done = true;
    log(state, 'THE HOLLOW KING quenches the beacon', 'bad');
  }
}

// ---- phase changes -------------------------------------------------------
function startNight(state) {
  state.phase = 'night';
  state.phaseT = 0;
  const table = NIGHTS[Math.min(state.day, 12) - 1];
  state.weather = table.weather;
  state.coldClock = 0;
  state.front.x = FRONT.startX;
  state.front.speed = frontSpeed(Math.min(state.day, 12)) * (table.eclipse ? ECLIPSE.frontMult : 1);
  state.firstChargeHeld = state.time + (stationBuilt(state, 'bellpost') ? 10 : 0);
  spawnNightCreatures(state);
  if (table.lord) spawnLord(state, table.lord);
  const w = WEATHER[state.weather];
  state.banner = table.eclipse
    ? ECLIPSE.banner
    : state.weather === 'clear'
      ? `NIGHT ${state.day} OF 12 — CLEAR SKIES, THE DARK WALKS`
      : state.weather === 'rain'
        ? `NIGHT ${state.day} OF 12 — RAIN: FIRE BURNS ×1.6, WARMTH FALLS ×1.5`
        : state.weather === 'snow'
          ? `NIGHT ${state.day} OF 12 — SNOW: FIRE BURNS ×1.2, WARMTH FALLS ×2.3`
          : `NIGHT ${state.day} OF 12 — STORM: FIRE BURNS ×2.5, WARMTH FALLS ×2.0`;
  state.bannerT = 5;
  log(state, `Dusk — night ${state.day} of 12, weather ${w.name}, the front walks at ${state.front.speed.toFixed(1)} m/s`, 'warn');
}

function startDay(state) {
  state.phase = 'day';
  state.phaseT = 0;
  state.nightsSurvived += 1;
  state.score += SCORE.perNight;
  const lastNight = NIGHTS[Math.min(state.day, 12) - 1];
  if (lastNight && lastNight.weather === 'storm') state.stats.stormSurvived = true;
  if (lastNight && lastNight.eclipse) state.stats.eclipseSurvived = true;
  state.creatures = state.creatures.filter((c) => c.hp > 0 && Math.hypot(c.x - state.player.x, c.z - state.player.z) < 60);
  state.lord = null;
  state.patches = [];
  state.player.leeches = 0;
  if (hasBoon(state, 'dawnfeast')) {
    state.player.hunger = Math.min(STATS.maxHunger, state.player.hunger + 20);
  }
  if (state.nightsSurvived >= CLOCK.nightsToWin) {
    if (beaconLit(state)) {
      state.day = CLOCK.nightsToWin + 1; // dawn of day 13
      state.rescued = true;
      state.score += SCORE.rescue + SCORE.perBeaconStage * state.beacon.stage;
      state.banner = 'DAWN OF DAY 13 — THE SHIP TURNS TOWARD YOUR SMOKE';
      state.bannerT = 8;
      log(state, 'Rescue! A ship turns toward the beacon smoke', 'good');
    } else if (state.nightsSurvived > CLOCK.nightsToWin) {
      state.dead = true;
      state.deathCause = 'THE SEA GAVE UP — NO BEACON LIT AT THE LAST DAWN';
      log(state, 'Dawn breaks on an empty sea. No beacon, no rescue.', 'bad');
    } else {
      state.banner = 'DAWN OF DAY 13 — THE BEACON IS DARK. ONE MORE NIGHT IS ALL THE SEA GIVES';
      state.bannerT = 8;
      log(state, 'The beacon stood dark at dawn — survive one more night and light it', 'bad');
      state.day += 1;
      state.weather = 'clear';
      offerBoons(state);
    }
    checkFeats(state);
    return;
  }
  state.day += 1;
  state.weather = lastNight ? lastNight.weather : 'clear'; // day weather = last night's
  state.banner = `DAY ${state.day} — DAWN. NIGHT ${state.nightsSurvived} SURVIVED (+${SCORE.perNight})`;
  state.bannerT = 5;
  log(state, `Dawn of day ${state.day} — ${state.nightsSurvived} of 12 nights survived`, 'good');
  offerBoons(state);
  checkFeats(state);
}

// ---- the fixed step ------------------------------------------------------
export function stepGame(state, input, dt) {
  if (state.dead || state.rescued) return;
  const p = state.player;
  state.time += dt;
  state.phaseT += dt;
  // Effect events live three seconds of sim time, then they are gone.
  if (state.fx.length) state.fx = state.fx.filter((e) => state.time - e.t < 3);
  if (state.bannerT > 0) state.bannerT -= dt;
  if (p.gatherPulse > 0) p.gatherPulse -= dt;
  if (p.poisonT > 0) {
    p.poisonT -= dt;
    p.hp -= 2 * dt;
  }

  // Phase changes.
  if (state.phase === 'day' && state.phaseT >= CLOCK.daySeconds) startNight(state);
  else if (state.phase === 'night' && state.phaseT >= CLOCK.nightSeconds) startDay(state);

  // A dawn boon is chosen the moment the input names one.
  if (input.boon !== undefined && input.boon !== null) chooseBoon(state, input.boon);

  // Movement (two schemes: screen-relative for humans, facing for the
  // autopilot). Zone mud and boons bend the speeds.
  let mx = 0, mz = 0;
  if (input.moveX !== undefined || input.moveZ !== undefined) {
    mx = input.moveX || 0;
    mz = input.moveZ || 0;
    if (mx !== 0 || mz !== 0) p.angle = Math.atan2(mx, mz);
  } else {
    const turn = (input.turn || 0) + (input.left ? 1 : 0) * PLAYER.turnSpeed * dt - (input.right ? 1 : 0) * PLAYER.turnSpeed * dt;
    p.angle += turn;
    if (input.forward) { mx += Math.sin(p.angle); mz += Math.cos(p.angle); }
    if (input.back) { mx -= Math.sin(p.angle); mz -= Math.cos(p.angle); }
  }
  const moving = mx !== 0 || mz !== 0;
  p.moving = moving;
  const sprinting = moving && input.sprint && p.stamina > 1;
  p.sprinting = sprinting;
  if (sprinting) {
    p.sprintT += dt;
    if (p.sprintT >= 2 && p.leeches > 0) {
      p.leeches = 0;
      for (const c of state.creatures) if (c.attached) { c.attached = false; c.fleeing = true; c.state = 'flee'; }
      log(state, 'The leeches are shaken off', 'good');
    }
  } else p.sprintT = 0;
  const zone = zoneAt(p.x, p.z);
  const walk = (PLAYER.walkSpeed + (hasBoon(state, 'lightstep') ? 0.8 : 0)) * zone.moveMult;
  const speed = sprinting ? (PLAYER.sprintSpeed + (hasBoon(state, 'longstride') ? 0.8 : 0)) * zone.moveMult : walk;
  if (moving) {
    const len = Math.hypot(mx, mz);
    p.x += (mx / len) * speed * dt;
    p.z += (mz / len) * speed * dt;
    const r = Math.hypot(p.x, p.z);
    if (r > WORLD.shore - 1) {
      p.x *= (WORLD.shore - 1) / r;
      p.z *= (WORLD.shore - 1) / r;
    }
    if (sprinting) {
      p.stamina = Math.max(0, p.stamina - PLAYER.sprintDrain * (hasBoon(state, 'bigluns') ? 0.6 : 1) * dt);
    }
  }
  // Stamina regen: shelters and lean-tos are the fast ground.
  let regen = PLAYER.staminaRegen;
  for (const s of state.structures) {
    if (s.id === 'shelter' && Math.hypot(p.x - s.x, p.z - s.z) < CRAFT.shelterRadius) regen = PLAYER.shelterRegen;
    else if (s.id === 'leanto' && Math.hypot(p.x - s.x, p.z - s.z) < 5) regen = Math.max(regen, 24);
  }
  if (hasBoon(state, 'secondwind')) regen *= 1.5;
  p.stamina = Math.min(STATS.maxStamina, p.stamina + regen * dt * (moving ? 0.4 : 1));
  const nearShelter = regen >= PLAYER.shelterRegen;

  // Edge-triggered actions.
  if (input.gather) { const r = gather(state); if (r) state.toast = r; }
  if (input.eat) { const r = eatFood(state); if (r) state.toast = r; }
  if (input.thrust) { const r = thrustSpear(state); if (r) state.toast = r; }
  if (input.feed) { const r = feedFire(state); if (r) state.toast = r; }
  if (input.feedBeacon) { const r = feedBeacon(state); if (r) state.toast = r; }
  if (input.flare) { const r = burnFlare(state); if (r) state.toast = r; }
  if (input.bandage) { const r = useItem(state, 'bandage'); if (r) state.toast = r; }
  if (input.waterskin) { const r = useItem(state, 'waterskin'); if (r) state.toast = r; }
  if (input.use) { const r = useItem(state, input.use); if (r) state.toast = r; }
  if (input.craft) { const r = craft(state, input.craft); state.toast = r.ok ? `${r.made} BUILT` : r.why; }

  // The front walks. Under the Ember Eclipse the dark is held back:
  // the front creeps at half speed all night.
  if (state.phase === 'night') {
    let sp = frontSpeed(Math.min(state.day, 12));
    if (state.lord && state.lord.type === 'king' && !state.lord.done) sp *= 1.5;
    if (eclipseNow(state)) sp *= ECLIPSE.frontMult;
    state.front.speed = sp;
    state.front.x = Math.min(FRONT.endX, state.front.x + sp * dt);
  }

  // Fire burns; the Mother makes it burn double, and under the eclipse
  // the small flame is a hungry one — the campfire eats ×1.5 fuel.
  const motherDrain = state.lord && state.lord.type === 'mother' && !state.lord.done && !state.lord.answered ? 2 : 1;
  const eclipseBurn = eclipseNow(state) ? ECLIPSE.fireBurnMult : 1;
  const rodBurn = state.weather === 'storm' && stationBuilt(state, 'stormrod') ? 0.6 : 1;
  if (state.fire.lit) {
    state.fire.fuel -= weatherNow(state).fireBurn * motherDrain * eclipseBurn * rodBurn * dt;
    if (state.fire.fuel <= 0) {
      state.fire.fuel = 0;
      state.fire.lit = false;
      log(state, state.phase === 'night' ? 'THE FIRE DIED — the dark closes in' : 'The fire burned out', 'bad');
    }
  }
  if (state.cacheFire && state.cacheFire.lit) {
    state.cacheFire.fuel -= weatherNow(state).fireBurn * dt;
    if (state.cacheFire.fuel <= 0) { state.cacheFire.fuel = 0; state.cacheFire.lit = false; }
  }
  if (state.decoy && state.decoy.fuel > 0) state.decoy.fuel -= dt;
  // The beacon is a signal fire: it is lit at dusk and burns only at
  // night, so its fuel is a night-by-night budget, not a daily one.
  if (state.phase === 'night' && state.beacon.stage > 0 && state.beacon.fuel > 0) {
    state.beacon.fuel -= dt * (hasBoon(state, 'beaconheart') ? 0.5 : 1);
    if (state.beacon.fuel < 0) state.beacon.fuel = 0;
  }

  // Stations work on their own timers while the camp stands.
  state.stationT += dt;
  if (state.stationT >= 20) {
    state.stationT = 0;
    if (stationBuilt(state, 'kiln')) {
      // Brick first while the pack is short of it: walls wait on brick,
      // and a glass-first kiln once starved a whole campaign of walls.
      // The cap is 3: the beacon's fifth stage is brick-hungry too.
      if (packCount(state, 'brick') < 3 && packCount(state, 'stone') >= 2 && packCount(state, 'sand') >= 1) { addPack(state, 'stone', -2); addPack(state, 'sand', -1); addPack(state, 'brick', 1); log(state, 'THE KILN fires a brick', 'info'); }
      else if (packCount(state, 'sand') >= 2) { addPack(state, 'sand', -2); addPack(state, 'glass', 1); log(state, 'THE KILN fires 2 sand into 1 glass', 'info'); }
      else if (packCount(state, 'stone') >= 2 && packCount(state, 'sand') >= 1) { addPack(state, 'stone', -2); addPack(state, 'sand', -1); addPack(state, 'brick', 1); log(state, 'THE KILN fires a brick', 'info'); }
    }
    if (stationBuilt(state, 'forge') && packCount(state, 'emberore') >= 2) {
      addPack(state, 'emberore', -2);
      addPack(state, 'emberiron', 1);
      log(state, 'THE FORGE smelts 1 ember iron', 'info');
    }
    if (stationBuilt(state, 'vat')) {
      // Pitch first while the pack is short of it — the way lanterns
      // wait on pitch — then brine from salt and sand.
      if (packCount(state, 'pitch') < 3 && packCount(state, 'resin') >= 2) {
        addPack(state, 'resin', -2);
        addPack(state, 'pitch', 1);
        state.stats.pitchRendered += 1;
        log(state, 'THE VAT renders 1 ember pitch', 'info');
      } else if (packCount(state, 'salt') >= 2 && packCount(state, 'sand') >= 1) {
        addPack(state, 'salt', -2);
        addPack(state, 'sand', -1);
        addPack(state, 'brine', 1);
        log(state, 'THE VAT renders 1 brine', 'info');
      }
    }
  }
  // The rain catcher fills skins while it rains.
  if (stationBuilt(state, 'raincatcher') && state.weather === 'rain') {
    state.rainT += dt;
    if (state.rainT >= 45) { state.rainT = 0; p.waterskins += 1; log(state, 'THE RAIN CATCHER fills a water skin', 'info'); }
  }

  // Nodes regrow.
  for (const n of state.world.nodes) {
    if (n.hits <= 0 && n.regrow > 0) {
      n.regrow -= dt;
      if (n.regrow <= 0) n.hits = n.maxHits;
    }
  }

  // Warmth + cold.
  const warm = nearWarmth(state);
  if (warm) {
    state.coldClock = 0;
    p.warmth = Math.min(STATS.maxWarmth, p.warmth + STATS.warmthNearFire * dt);
    if (p.hunger > 20 && p.hp < STATS.maxHealth && state.phase === 'night') {
      p.hp = Math.min(STATS.maxHealth, p.hp + STATS.fireHeal * dt);
    }
  } else if (state.phase === 'night') {
    state.coldClock += dt;
    p.warmth = Math.max(0, p.warmth - warmthFallRate(state) * dt);
    if (p.warmth <= 0 && state.coldClock > STATS.coldGrace) {
      p.hp -= STATS.coldDamage * (hasBoon(state, 'warmskin') ? 0.6 : 1) * dt;
    }
  } else {
    p.warmth = Math.min(STATS.maxWarmth, p.warmth + STATS.warmthDay * dt);
  }
  // Leeches drink warmth straight off the skin.
  if (p.leeches > 0) p.warmth = Math.max(0, p.warmth - 6 * p.leeches * dt);
  // The Mother's burning patches.
  for (const patch of state.patches) {
    patch.t -= dt;
    if (Math.hypot(p.x - patch.x, p.z - patch.z) < 2) {
      p.hp -= (state.lord && state.lord.answered ? 1 : 4) * dt;
    }
  }
  state.patches = state.patches.filter((x) => x.t > 0);

  // Hunger.
  const drain = (nearShelter ? STATS.shelterHungerDrain : STATS.hungerDrain) * (hasBoon(state, 'fullbelly') ? 0.75 : 1);
  p.hunger = Math.max(0, p.hunger - drain * dt);
  if (p.hunger <= 0) p.hp -= STATS.starveDamage * dt;

  // Creatures and the lord.
  for (const c of state.creatures) stepCreature(state, c, dt);
  state.creatures = state.creatures.filter((c) => c.hp > 0);
  stepLord(state, dt);
  if (state.lord && state.phase === 'day') state.lord = null;

  // The Embermoth: the one friendly creature, born with the castaway.
  // It reads the pack's intent and flares when a hostile commits to a
  // charge within its watch — a warning only. Nothing in the game
  // reads the moth back: no creature, stat, feat or score ever
  // changes because of it. An ash shrine widens its watch to 18 m.
  if (state.moth.flareT > 0) state.moth.flareT = Math.max(0, state.moth.flareT - dt);
  if (state.phase === 'night') {
    const watch = stationBuilt(state, 'shrine') ? 18 : 12;
    let hot = false;
    for (const c of state.creatures) {
      const charging = c.state === 'charge' || c.state === 'dive' || c.state === 'swoop';
      if (!charging || c.hp <= 0 || c.fleeing) { c.mothWarned = false; continue; }
      if (Math.hypot(c.x - p.x, c.z - p.z) > watch) continue;
      hot = true;
      if (!c.mothWarned) {
        c.mothWarned = true;
        log(state, 'THE EMBERMOTH FLARES — CHARGE COMING', 'warn');
      }
    }
    if (hot) state.moth.flareT = 1.2;
  }

  // Feats are checked a few times a second, not every step.
  state.featT += dt;
  if (state.featT > 0.5) { state.featT = 0; checkFeats(state); }

  // Death.
  if (p.hp <= 0) {
    p.hp = 0;
    state.dead = true;
    state.deathCause = p.poisonT > 0 ? 'VIPER VENOM' : p.hunger <= 0 ? 'STARVED' : state.coldClock > STATS.coldGrace && p.warmth <= 0 ? 'FROZE IN THE DARK' : 'TORN DOWN IN THE DARK';
    log(state, `You died — ${state.deathCause}`, 'bad');
  }
}

// ---- forecast: what tonight will bring -----------------------------------
export function forecast(state) {
  const night = Math.min(state.day, 12);
  const table = NIGHTS[night - 1];
  const w = WEATHER[table.weather];
  const total = Object.values(table.counts).reduce((a, b) => a + b, 0);
  // On the eclipse night the hungry fire burns ×1.5 all night, and the
  // held-back front walks at half speed — the forecast says both.
  const needSeconds = CLOCK.nightSeconds * w.fireBurn * (table.eclipse ? ECLIPSE.fireBurnMult : 1);
  const needWood = Math.ceil(needSeconds / CRAFT.fireFuelPerWood);
  return {
    night, weather: w.name, counts: table.counts, total,
    lord: table.lord ? LORDS[table.lord] : null,
    eclipse: !!table.eclipse,
    needWood, needSeconds: Math.round(needSeconds),
    frontSpeed: frontSpeed(night) * (table.eclipse ? ECLIPSE.frontMult : 1),
  };
}

export function proofStrip() {
  return `12 NIGHTS · 4 NIGHT LORDS · ${Object.keys(CREATURES).length} CREATURES · ${RECIPES.length} RECIPES · ${STRUCTURE_IDS.length} STRUCTURES · ${MATERIALS.length} MATERIALS · ${FEATS.length} FEATS · ${BOONS.length} DAWN BOONS · BEACON IN 5 STAGES · ${WORLD.trees + WORLD.rocks + WORLD.emberrocks + WORLD.bushes + WORLD.reeds + WORLD.saltpans + WORLD.shrooms + WORLD.sandmounds} HARVEST NODES · 8 ZONES, 1 ISLAND`;
}
