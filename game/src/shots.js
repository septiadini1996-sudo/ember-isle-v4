// Scripted playthroughs for EMBER ISLE v3: the autopilot plays the real
// game (same functions, same seed, no poked numbers) and each dossier shot
// freezes it at a chosen moment. The same autopilot is the end-to-end test:
// if it cannot survive twelve nights — lords, fronts and all — no human
// can either. Its whole strategy is the one the craft catalog teaches:
// build the answer before the night that asks for it.
import { RECIPES, BEACON_COSTS, SEED } from './config.js';
import {
  createGame, stepGame, canCraft, recipeById, packCount, distToFire, forecast,
  nearWarmth,
} from './sim.js';

const CAMP = { x: 0, z: 30 }; // landing beach: stand here, face north, build camp
// The decoy pyre is built at dusk on day 9 only: it burns 150 s, so an
// earlier build would be ash before the Pilgrim walks.
const BUILD_ORDER = [
  'campfire', 'shelter', 'axe', 'spear', 'torch', 'palisade', 'spikerow',
  'workbench', 'snare', 'saltcircle', 'kiln', 'gardenbed', 'stonewall',
  'dryingrack', 'pick', 'smokehouse', 'forge', 'watchperch', 'leanto',
  'bellpost', 'raincatcher', 'waycache', 'emberspear', 'hidepack',
  'dagger', 'lantern',
];
const BOON_PRIORITY = [
  'firefriend', 'emberblood', 'fullbelly', 'strongback', 'warmskin',
  'beaconheart', 'wolfscar', 'secondwind', 'herbalist', 'irongut',
  'bigluns', 'lightstep', 'sharpeye', 'saltluck', 'dawnfeast',
  'nightsight', 'buildershand', 'trapperseye',
];
// Where each material is gathered: node kinds, and a zone when the kind
// alone is not enough (resin only falls in the Galewood).
const MAT_NODES = {
  wood: { kinds: ['tree'] },
  stone: { kinds: ['rock', 'emberrock'] },
  flint: { kinds: ['rock'] },
  berries: { kinds: ['bush', 'garden'] },
  fiber: { kinds: ['reed'] },
  salt: { kinds: ['saltpan'] },
  sand: { kinds: ['sandmound'] },
  shell: { kinds: ['sandmound'] },
  glowcap: { kinds: ['shroom'] },
  emberore: { kinds: ['emberrock'] },
  resin: { kinds: ['tree'], zone: 'galewood' },
  glass: { kinds: ['sandmound'] }, // the kiln turns sand into glass
  brick: { kinds: ['rock', 'sandmound'] }, // the kiln turns stone + sand
  emberiron: { kinds: ['emberrock'] }, // the forge turns ore into iron
  emberoil: { kinds: ['shroom'] }, // rendered from resin + glowcap
};

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function createPilot() {
  return { mode: 'day', target: null, pulse: 0, wait: 0, forage: false };
}

function steer(state, input, tx, tz, arrive = 1.4) {
  const p = state.player;
  const dx = tx - p.x, dz = tz - p.z;
  const d = Math.hypot(dx, dz);
  if (d <= arrive) return true;
  const want = Math.atan2(dx, dz);
  const diff = wrapAngle(want - p.angle);
  if (diff > 0.12) input.left = true;
  else if (diff < -0.12) input.right = true;
  if (Math.abs(diff) < 0.6) input.forward = true;
  if (Math.abs(diff) < 0.15 && d > 12) input.sprint = true;
  return false;
}

function faceToward(state, input, tx, tz) {
  const p = state.player;
  const want = Math.atan2(tx - p.x, tz - p.z);
  const diff = wrapAngle(want - p.angle);
  if (Math.abs(diff) <= 0.15) return true;
  if (diff > 0) input.left = true; else input.right = true;
  return false;
}

function nearestNodeOf(state, kinds, zone = null) {
  const p = state.player;
  let best = null, bestD = Infinity;
  for (const n of state.world.nodes) {
    if (n.hits <= 0) continue;
    if (!kinds.includes(n.kind)) continue;
    if (zone && n.zone !== zone) continue;
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d < bestD) { best = n; bestD = d; }
  }
  return best;
}

export function nextBuild(state) {
  for (const id of BUILD_ORDER) {
    // A fire that burned out is relit with 1 wood, never rebuilt for 9.
    if (id === 'campfire' && (state.built.campfire || 0) > 0) continue;
    // Placed works stand once built — the lean-to is repeatable by
    // design (a rest roof anywhere), and a pilot that re-raises it
    // forever starves everything behind it. The renewable defenses
    // are exempt: their own craft gates reopen when they break.
    if ((state.built[id] || 0) > 0 &&
        !['palisade', 'stonewall', 'spikerow', 'snare'].includes(id)) continue;
    const c = canCraft(state, id);
    if (c.ok) return id;
    if (c.missing && c.missing.length) {
      // A build blocked by a creature drop (hide, bone) cannot be
      // gathered for — no node drops it. Fixating on it deadlocked a
      // whole campaign at the fire; skip it and let the kill that
      // drops the part reopen it later.
      const mat = c.missing[0][0];
      if (mat === 'hide' || mat === 'bone') continue;
      return id;
    }
  }
  return null;
}

// The node kinds to gather for a recipe's first missing material.
export function gatherTargetFor(state, recipe) {
  if (!recipe) return { kinds: ['tree'] };
  const cost = recipe.id === 'beacon'
    ? BEACON_COSTS[Math.min(state.beacon.stage, BEACON_COSTS.length - 1)]
    : recipe.cost;
  for (const [mat, v] of Object.entries(cost)) {
    if (packCount(state, mat) < v && MAT_NODES[mat]) return MAT_NODES[mat];
  }
  return { kinds: ['tree'] };
}

function gatherToward(state, input, pilot, target) {
  const node = nearestNodeOf(state, target.kinds, target.zone || null);
  if (!node) return false;
  const p = state.player;
  const d = Math.hypot(node.x - p.x, node.z - p.z);
  if (d < 3.0) {
    if (pilot.pulse <= 0) { input.gather = true; pilot.pulse = 0.45; }
    else pilot.pulse -= 1 / 30;
  } else {
    pilot.pulse = 0;
    steer(state, input, node.x, node.z, 2.6);
  }
  return true;
}

// One autopilot decision per sim step. Deterministic: reads only sim state.
export function pilotInput(state, pilot) {
  const input = {
    forward: false, back: false, left: false, right: false, sprint: false,
    turn: 0, gather: false, eat: false, thrust: false, feed: false,
    feedBeacon: false, flare: false, bandage: false, waterskin: false,
    use: null, craft: null, boon: null,
  };
  const p = state.player;
  if (state.dead || state.rescued) return input;
  if (state.boonOffer) {
    let pick = 0;
    for (const id of BOON_PRIORITY) {
      const i = state.boonOffer.indexOf(id);
      if (i >= 0) { pick = i; break; }
    }
    input.boon = pick;
    return input;
  }
  if (pilot.wait > 0) { pilot.wait -= 1 / 30; return input; }

  // Survival first, always.
  if (p.poisonT > 0 && packCount(state, 'antidote') > 0) { input.use = 'antidote'; return input; }
  if (p.hp < 55 && p.bandages > 0) { input.bandage = true; return input; }
  if (p.hp < 45 && packCount(state, 'salve') > 0) { input.use = 'salve'; return input; }
  if (p.hp < 40 && packCount(state, 'tonic') > 0 && !(state.day === 6 && state.phase === 'day')) { input.use = 'tonic'; return input; }
  if (p.hunger < 45 && (packCount(state, 'berries') > 0 || packCount(state, 'cookedmeat') > 0 || packCount(state, 'saltedmeat') > 0 || packCount(state, 'driedmeat') > 0 || packCount(state, 'stew') > 0 || packCount(state, 'waybread') > 0)) { input.eat = true; return input; }
  if (p.stamina < 25 && p.waterskins > 0) { input.waterskin = true; return input; }

  if (state.phase === 'night') {
    // Night 12: the beacon must still be burning at dawn. Feed it oil
    // before anything else, then fall back to the fire.
    if (state.day >= 12 && state.beacon.stage > 0 && state.beacon.fuel < 45 && packCount(state, 'emberoil') > 0) {
      if (Math.hypot(p.x - state.beacon.x, p.z - state.beacon.z) > 3.5) {
        steer(state, input, state.beacon.x + 1, state.beacon.z + 1.5, 1.2);
        return input;
      }
      input.feedBeacon = true;
      pilot.wait = 0.2;
      return input;
    }
    // A flare scatters the whole pack when they close together.
    const closeThreats = state.creatures.filter((c) =>
      !c.fleeing && !c.attached &&
      Math.hypot(c.x - p.x, c.z - p.z) < 5);
    if ((p.flares || 0) > 0 && (closeThreats.length >= 3 || (p.hp < 30 && closeThreats.length >= 1))) {
      input.flare = true;
      pilot.wait = 0.2;
      return input;
    }
    const fireD = distToFire(state);
    // A dead or dying fire is the emergency: relight before fighting,
    // or the pack fights in the dark it fears nothing in.
    if ((!state.fire.lit || state.fire.fuel < 25) && (packCount(state, 'wood') > 0 || packCount(state, 'emberoil') > 0)) {
      if (fireD > 3.2) { steer(state, input, state.fire.x + 1.5, state.fire.z + 1.5, 1.2); return input; }
      input.feed = true; pilot.wait = 0.2; return input;
    }
    // The last night only: a stalker crosses the old 3.2 m reaction
    // window in a fifth of a second, faster than a turn — so meet every
    // committed charger at full spear reach (4.7 m by the watch perch)
    // while it is still beyond slam range, and thrust inside the cone.
    // Scoped to day 12+: the first eleven nights play exactly as before.
    if (state.day >= 12 && weaponHeld(state)) {
      let charger = null, chargerD = Infinity;
      for (const c of state.creatures) {
        if (c.fleeing || c.attached || c.hp <= 0) continue;
        if (c.state !== 'charge') continue;
        const d = Math.hypot(c.x - p.x, c.z - p.z);
        if (d < chargerD) { charger = c; chargerD = d; }
      }
      if (charger && chargerD < 9) {
        const diff = wrapAngle(Math.atan2(charger.x - p.x, charger.z - p.z) - p.angle);
        if (chargerD <= 4.7 && Math.abs(diff) <= 1.0) { input.thrust = true; return input; }
        if (diff > 0.12) input.left = true;
        else if (diff < -0.12) input.right = true;
        return input;
      }
    }
    let threat = null, threatD = Infinity;
    for (const c of state.creatures) {
      if (c.fleeing || c.attached) continue;
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      if (d < threatD) { threat = c; threatD = d; }
    }
    if (threat && threatD < 3.2 && weaponHeld(state)) {
      if (faceToward(state, input, threat.x, threat.z)) input.thrust = true;
      return input;
    }
    if (p.leeches > 0) { input.forward = true; input.sprint = true; return input; }
    if (fireD > 3.2) {
      if (pilot.holdOut) { input.turn = 0.15; return input; }
      steer(state, input, state.fire.x + 1.5, state.fire.z + 1.5, 1.2);
      return input;
    }
    if (state.fire.lit && state.fire.fuel < 110 && (packCount(state, 'wood') > 0 || packCount(state, 'emberoil') > 0)) {
      input.feed = true; pilot.wait = 0.2; return input;
    }
    if (!state.fire.lit && (packCount(state, 'wood') > 0 || packCount(state, 'emberoil') > 0)) {
      input.feed = true; pilot.wait = 0.2; return input;
    }
    input.turn = 0.15; // stand guard, watch the ring
    return input;
  }

  // ---- day ----
  const f = forecast(state);
  // Dusk prep: from phaseT 72, camp, the day-9 decoy, and full fires.
  if (state.phaseT > 72) {
    if (state.day === 9 && !(state.built.decoypy > 0)) {
      const spot = { x: state.fire.x + 14, z: state.fire.z };
      if (Math.hypot(p.x - spot.x, p.z - spot.z) > 1.6) { steer(state, input, spot.x, spot.z, 1.2); return input; }
      if (!faceToward(state, input, state.fire.x, state.fire.z)) return input;
      if (canCraft(state, 'decoypy').ok) { input.craft = 'decoypy'; pilot.wait = 0.2; return input; }
    }
    const fireD = distToFire(state);
    if (fireD > 4.5) { steer(state, input, state.fire.x + 1.5, state.fire.z + 1.5, 1.5); return input; }
    if (state.day >= 12 && state.beacon.stage > 0 && state.beacon.fuel < 95 && packCount(state, 'emberoil') > 0) {
      input.feedBeacon = true; pilot.wait = 0.2; return input;
    }
    if (state.fire.fuel < f.needSeconds + 25 && packCount(state, 'wood') > 3) {
      input.feed = true; pilot.wait = 0.15; return input;
    }
    if (p.hunger < 70) { input.eat = true; return input; }
    return input; // hold camp, watch the sun go down
  }

  // Cook and brew at the fire while it burns for free.
  if (state.fire.lit && distToFire(state) < 7) {
    if (packCount(state, 'meat') > 0 && packCount(state, 'cookedmeat') < 3 && canCraft(state, 'cookedmeat').ok) {
      input.craft = 'cookedmeat'; pilot.wait = 0.2; return input;
    }
    if (packCount(state, 'berries') >= 3 && packCount(state, 'glowcap') >= 1 && packCount(state, 'stew') < 2 && canCraft(state, 'stew').ok) {
      input.craft = 'stew'; pilot.wait = 0.2; return input;
    }
  }
  // Healing stock: after a hard night, rebuild the medicine shelf before
  // anything decorative — a night is never started hurt and unarmed.
  if (p.hp < 85 && p.bandages === 0 && packCount(state, 'salve') === 0) {
    if (canCraft(state, 'bandage').ok) { input.craft = 'bandage'; pilot.wait = 0.2; return input; }
    if (canCraft(state, 'salve').ok) { input.craft = 'salve'; pilot.wait = 0.2; return input; }
    if (packCount(state, 'fiber') < 2) { gatherToward(state, input, pilot, { kinds: ['reed'] }); return input; }
    if (packCount(state, 'glowcap') < 2) { gatherToward(state, input, pilot, { kinds: ['shroom'] }); return input; }
  }
  // The Mother's answer is brewed before night 6, and oil is stocked
  // before night 12 — both ahead of every merely useful build. Oil is
  // craftable from day 4: the tonic needs it, and a day-7-only window
  // once trapped the pilot gathering resin for a week.
  if (state.day >= 4 && packCount(state, 'tonic') === 0 && canCraft(state, 'tonic').ok) {
    input.craft = 'tonic'; pilot.wait = 0.2; return input;
  }
  if (state.day >= 4 && packCount(state, 'emberoil') < (state.day >= 10 ? 4 : 3) && canCraft(state, 'emberoil').ok) {
    input.craft = 'emberoil'; pilot.wait = 0.2; return input;
  }
  if (state.day >= 10 && packCount(state, 'emberoil') < 4) {
    // The last dawn is arithmetic: the beacon burns a full night of
    // seconds, so the oil stock is gathered before the last nights,
    // not during them — resin and glowcap, in chain order.
    if (packCount(state, 'resin') < 2) { gatherToward(state, input, pilot, MAT_NODES.resin); return input; }
    if (packCount(state, 'glowcap') < 1) { gatherToward(state, input, pilot, MAT_NODES.glowcap); return input; }
  }

  if (state.day >= 4 && state.day <= 6 && packCount(state, 'tonic') === 0) {
    // Tonic is blocked only by its parts: go and gather them.
    const t = gatherTargetFor(state, recipeById('emberoil'));
    if (packCount(state, 'emberoil') === 0) { gatherToward(state, input, pilot, t); return input; }
    const t2 = gatherTargetFor(state, recipeById('tonic'));
    gatherToward(state, input, pilot, t2);
    return input;
  }
  // A flare in the pack for the nights when the pack closes together.
  if ((p.flares || 0) === 0 && canCraft(state, 'flare').ok) {
    input.craft = 'flare'; pilot.wait = 0.2; return input;
  }

  // Station foods and medicines, when their parts are already in the pack.
  if (packCount(state, 'meat') >= 2 && packCount(state, 'driedmeat') < 3 && canCraft(state, 'driedmeat').ok) {
    input.craft = 'driedmeat'; pilot.wait = 0.2; return input;
  }
  if (packCount(state, 'meat') >= 2 && packCount(state, 'saltedmeat') < 2 && canCraft(state, 'saltedmeat').ok) {
    input.craft = 'saltedmeat'; pilot.wait = 0.2; return input;
  }
  if (p.bandages < 2 && canCraft(state, 'bandage').ok) { input.craft = 'bandage'; pilot.wait = 0.2; return input; }
  if (packCount(state, 'salve') < 1 && canCraft(state, 'salve').ok) { input.craft = 'salve'; pilot.wait = 0.2; return input; }

  // Raise the beacon whenever the cost is payable: no wood reserve is
  // held back — fat reserves twice left the beacon unraised for days
  // while builds ate the surplus, and the fire's own feeding priority
  // (dusk prep, the night watch) protects the flame directly.
  if (state.beacon.stage < 5) {
    const bc = BEACON_COSTS[state.beacon.stage];
    const afford = Object.entries(bc).every(([k, v]) => packCount(state, k) >= v);
    if (afford && canCraft(state, 'beacon').ok) {
      if (Math.hypot(p.x - CAMP.x, p.z - CAMP.z) > 2.5) { steer(state, input, CAMP.x, CAMP.z, 1.6); return input; }
      if (!faceToward(state, input, state.beacon.x, state.beacon.z)) return input;
      input.craft = 'beacon';
      pilot.wait = 0.2;
      return input;
    }
  }

  // Station keeping: the kiln fires brick only while sand reaches it —
  // keep a little sand flowing while the beacon still wants brick. It
  // stands behind the beacon raise: sand runs once ate the surplus
  // steps the raise was waiting for.
  if ((state.built.kiln || 0) > 0 && packCount(state, 'brick') < 3 && packCount(state, 'sand') < 2) {
    gatherToward(state, input, pilot, { kinds: ['sandmound'] });
    return input;
  }

  // Build in priority order. Placed works are raised at camp, facing the
  // beacon ground, so the camp grows in one ring.
  const build = nextBuild(state);
  if (build && canCraft(state, build).ok) {
    const r = recipeById(build);
    // The campfire is a placed work too: it is raised on the landing
    // beach, facing the beacon ground, never wherever the gathering
    // happened to end — camp, fire and beacon stand together.
    if (r.place) {
      if (Math.hypot(p.x - CAMP.x, p.z - CAMP.z) > 2.5) { steer(state, input, CAMP.x, CAMP.z, 1.6); return input; }
      if (!faceToward(state, input, state.beacon.x, state.beacon.z)) return input;
    }
    input.craft = build;
    pilot.wait = 0.2;
    return input;
  }

  // Otherwise gather what the next build (or the beacon) is missing.
  // The beacon's test is the raise test itself — cost plus the fire's
  // wood reserve — so the surplus is gathered before it is spent. But
  // the build in hand wins: a beacon scan that overrides a build's own
  // missing material deadlocks (glass cannot exist before the kiln,
  // and the kiln waits behind the very builds the scan starved).
  // Station products (glass, brick, iron) are never beacon-gathered:
  // they arrive through the build order, not the wild.
  let target = gatherTargetFor(state, build ? recipeById(build) : null);
  let beaconMissing = false;
  const bwCheck = build ? canCraft(state, build) : null;
  const buildWaiting = build && bwCheck && !bwCheck.ok &&
    !!(bwCheck.missing && bwCheck.missing.length);
  if (!buildWaiting && state.beacon.stage < 5) {
    const bc = BEACON_COSTS[state.beacon.stage];
    const missing = Object.entries(bc).find(([k, v]) =>
      !['glass', 'brick', 'emberiron'].includes(k) && packCount(state, k) < v + (k === 'wood' ? 8 : 0));
    if (missing && MAT_NODES[missing[0]]) { target = MAT_NODES[missing[0]]; beaconMissing = true; }
  }
  if (!beaconMissing && packCount(state, 'berries') < 3) target = { kinds: ['bush', 'garden'] };
  // With no build waiting and the beacon stocked, gathering is just
  // hoarding — an uncapped default once piled 795 wood while the fire
  // went out. Work only below a working stock of wood.
  if ((build || beaconMissing || packCount(state, 'wood') < 40) &&
      gatherToward(state, input, pilot, target)) return input;
  // Idle hands chop wood — but only to a working stock. An uncapped
  // fallback once strip-mined every tree on the island by day 6 and
  // left the late campaign standing in a felled waste.
  if (packCount(state, 'wood') < 40 && gatherToward(state, input, pilot, { kinds: ['tree'] })) return input;
  // Nothing to gather for: hold camp and keep the fire honest.
  if (distToFire(state) > 3.5) { steer(state, input, state.fire.x + 1.5, state.fire.z + 1.5, 1.2); return input; }
  if (state.fire.lit && state.fire.fuel < 100 && packCount(state, 'wood') > 0) { input.feed = true; pilot.wait = 0.3; return input; }
  return input;
}

function weaponHeld(state) {
  const p = state.player;
  return p.spear || p.emberspear || p.dagger;
}

// Drive the autopilot until `cond(state)` is true, or the step cap hits.
export function driveUntil(state, cond, maxSteps = 400000) {
  const pilot = createPilot();
  const dt = 1 / 30;
  let steps = 0;
  while (!cond(state) && steps < maxSteps && !state.dead && !state.rescued) {
    const input = pilotInput(state, pilot);
    stepGame(state, input, dt);
    steps++;
  }
  return { steps, done: cond(state), pilot };
}

export function driveWith(state, cond, setup, maxSteps = 400000, pilot = null) {
  if (!pilot) pilot = createPilot();
  if (setup) setup(pilot);
  const dt = 1 / 30;
  let steps = 0;
  while (!cond(state) && steps < maxSteps && !state.dead && !state.rescued) {
    const input = pilotInput(state, pilot);
    stepGame(state, input, dt);
    steps++;
  }
  return { steps, done: cond(state), pilot };
}

// ---- the four dossier shots ----------------------------------------------
export function makeShot(name) {
  const state = createGame(SEED);
  if (name === 'cover') {
    // Night 9: the Long Pilgrim strides in from the rim and reaches the fire
    // ring mid-sequence, decoy not yet stamped — the lord fight at camp,
    // frozen while its intent panel still has steps to run. The freeze
    // catches a real feed of the fire a breath earlier: the pilot's own
    // feeds land when the fuel runs low, which is never while the lord
    // is in the frame, so the shot's hand feeds once as the lord crosses
    // the ring — the same input a player presses, sparks and all.
    const inWindow = (s) => s.phase === 'night' && s.day === 9 && s.lord && !s.lord.done && !s.lord.answered &&
      s.lord.x >= s.fire.x + 5 && Math.hypot(s.lord.x - s.fire.x, s.lord.z - s.fire.z) <= 13;
    const r = driveUntil(state, (s) => s.phase === 'night' && s.day === 9 && s.lord && !s.lord.done && !s.lord.answered &&
      Math.hypot(s.lord.x - s.fire.x, s.lord.z - s.fire.z) <= 15.5);
    if (!r.done) throw new Error(`cover drive failed (dead=${state.dead} rescued=${state.rescued} day=${state.day} phase=${state.phase})`);
    const dt = 1 / 30;
    let fed = false, steps = 0;
    while (steps++ < 600 && !state.dead && !inWindow(state)) {
      let input = pilotInput(state, r.pilot);
      const L = state.lord;
      if (!fed && L && L.x >= state.fire.x + 3.5 &&
          distToFire(state) <= 4.5 && packCount(state, 'wood') > 0) {
        input = {
          forward: false, back: false, left: false, right: false, sprint: false,
          turn: 0, gather: false, eat: false, thrust: false, feed: true,
          feedBeacon: false, flare: false, bandage: false, waterskin: false,
          use: null, craft: null, boon: null,
        };
        fed = true;
      }
      stepGame(state, input, dt);
    }
    if (!inWindow(state)) throw new Error(`cover drive failed at the ring (dead=${state.dead} day=${state.day} phase=${state.phase})`);
    state.coverFed = fed; // the report reads this: were the sparks earned?
    state.toast = '';
    return { state, cam: { eye: [6, 6, 37], target: [2.5, 2.5, 25.2], zoom: 1.66, rim: 0.66 }, overlay: 'cover' };
  }
  if (name === 'craft') {
    // Day 4: the camp stands, the pack is stocked, the catalog opens.
    const r = driveUntil(state, (s) => s.phase === 'day' && s.day === 4 && s.phaseT >= 40);
    if (!r.done) throw new Error(`craft drive failed (dead=${state.dead} day=${state.day} phase=${state.phase})`);
    const dt = 1 / 30;
    let steps = 0;
    while (steps < 1500 && !state.dead) {
      const input = {
        forward: false, back: false, left: false, right: false, sprint: false,
        turn: 0, gather: false, eat: false, thrust: false, feed: false,
        feedBeacon: false, flare: false, bandage: false, waterskin: false,
        use: null, craft: null, boon: null,
      };
      const arrived = steer(state, input, state.fire.x + 1.5, state.fire.z + 1.5, 2.0);
      stepGame(state, input, dt);
      steps++;
      if (arrived) break;
    }
    for (let i = 0; i < 4 && packCount(state, 'wood') > 0 && (!state.fire.lit || state.fire.fuel < 90); i++) {
      stepGame(state, {
        forward: false, back: false, left: false, right: false, sprint: false,
        turn: 0, gather: false, eat: false, thrust: false, feed: true,
        feedBeacon: false, flare: false, bandage: false, waterskin: false,
        use: null, craft: null, boon: null,
      }, dt);
    }
    state.toast = '';
    return { state, cam: { eye: [9, 7, 41], target: [-1, 2, 26] }, overlay: 'craft' };
  }
  if (name === 'chase') {
    // Night 7, rain: the castaway baits the west boar out of the front.
    // He sprints west along the south shore ahead of the dark, waits in
    // lantern light while the front walks up behind him, then closes on
    // the grazing boar until it commits (bold in the deep dark, inside
    // 8 m) — and turns to meet the charge with the spear. The freeze is
    // the struck step: the boar at his shoulder, the impact flash on
    // its hide and the true damage number lifting off it, the front's
    // edge at its back, camp 18 m behind them.
    const r = driveUntil(state, (s) => s.phase === 'night' && s.day === 7 && s.phaseT >= 2);
    if (!r.done) throw new Error(`chase drive failed (dead=${state.dead} day=${state.day} phase=${state.phase})`);
    const dt = 1 / 30;
    const run = (sprint) => ({
      forward: false, back: false, left: false, right: false, sprint,
      turn: 0, gather: false, eat: false, thrust: false, feed: false,
      feedBeacon: false, flare: false, bandage: false, waterskin: false,
      use: null, craft: null, boon: null,
      moveX: 0, moveZ: 0,
    });
    const toward = (tx, tz, sprint) => {
      const input = run(sprint);
      const p = state.player;
      const dx = tx - p.x, dz = tz - p.z;
      const d = Math.hypot(dx, dz);
      if (d > 1) { input.moveX = dx / d; input.moveZ = dz / d; }
      stepGame(state, input, dt);
      return d;
    };
    // West along the south shore, out ahead of the front.
    let steps = 0;
    while (steps++ < 900 && !state.dead &&
           Math.hypot(-16 - state.player.x, 24 - state.player.z) > 1.5) {
      toward(-16, 24, true);
    }
    // Wait while the front walks up behind the lantern light.
    steps = 0;
    while (steps++ < 1500 && !state.dead && state.front.x < state.player.x - 4) {
      stepGame(state, run(false), dt);
    }
    // The nearest boar is the west grazer: close until it commits.
    const boar = state.creatures
      .filter((c) => c.type === 'boar' && c.hp > 0)
      .sort((a, b) => Math.hypot(a.x - state.player.x, a.z - state.player.z) -
                      Math.hypot(b.x - state.player.x, b.z - state.player.z))[0];
    const dTo = (c) => Math.hypot(c.x - state.player.x, c.z - state.player.z);
    steps = 0;
    while (steps++ < 600 && !state.dead && boar && boar.state !== 'charge') {
      toward(boar.x, boar.z, true);
    }
    // Close the last metres while it charges in...
    steps = 0;
    while (steps++ < 90 && !state.dead && boar && boar.state === 'charge' && dTo(boar) > 4.4) {
      toward(boar.x, boar.z, true);
    }
    // ...then turn and meet it: face the boar and thrust the moment it
    // is inside spear reach, and freeze on the struck step — the impact
    // flash and the damage number are the frame's subject now, not a
    // moment the renderer invents. If the strike never connects (the
    // boar breaks off, or rams first), the old freeze stands: veer east
    // along the rim, boar tangentially behind, still charging.
    let struck = false;
    steps = 0;
    while (steps++ < 60 && !state.dead && boar && boar.hp > 0 && boar.state === 'charge') {
      const p = state.player;
      const d = dTo(boar);
      if (d > 3.6) { toward(boar.x, boar.z, true); continue; } // close the last metres head-on
      const input = run(false);
      const diff = Math.abs(wrapAngle(Math.atan2(boar.x - p.x, boar.z - p.z) - p.angle));
      if (d <= 3.1 && diff <= 0.5) input.thrust = true;
      else { input.moveX = (boar.x - p.x) / d; input.moveZ = (boar.z - p.z) / d; }
      stepGame(state, input, dt);
      if (state.fx.some((e) => e.kind === 'hit' && e.c === boar)) { struck = true; break; }
    }
    let froze = false;
    if (struck) {
      // One quiet step: the flash is still blooming and the flinch
      // still red on the hide while the number lifts — the freeze
      // sits inside the effect's first breath, not after it.
      stepGame(state, run(false), dt);
      froze = true;
    } else {
      steps = 0;
      while (steps++ < 40 && !state.dead && boar) {
        toward(34, 20, true);
        const p = state.player;
        const th = Math.atan2(p.x, p.z);
        const tang = (boar.x - p.x) * Math.cos(th) - (boar.z - p.z) * Math.sin(th);
        if (boar.state === 'charge' && dTo(boar) <= 5.2 && tang < -1.9) { froze = true; break; }
        if (boar.state !== 'charge') break;
      }
    }
    if (!froze || !boar || (!struck && boar.state !== 'charge')) {
      throw new Error(`chase drive failed: no committed boar (dead=${state.dead} day=${state.day} phaseT=${Math.round(state.phaseT)})`);
    }
    state.chaseStruck = struck; // the report reads this: did the spear land?
    state.toast = '';
    const p = state.player;
    // The camera watches the midpoint of runner and boar. The freeze
    // above is the closest moment the charge offers (4.0 m, almost
    // purely tangential), and at the rim's projection that is ~200 px
    // of screen: centred on the runner alone it strands the boar at
    // the frame's left edge, so the focus sits between the two and
    // the pair straddles the middle of the frame. The eye shifts by
    // the same delta, so the framing's size is unchanged.
    const mx = (p.x + boar.x) / 2, mz = (p.z + boar.z) / 2;
    return {
      state,
      cam: { eye: [mx + 4, 5.5, mz + 9], target: [mx, 1.2, mz], zoom: 1.7, rim: 0.66 },
      overlay: 'chase',
    };
  }
  if (name === 'campaign') {
    // The whole run, played out: dawn of day 13, the ship turning in, and
    // the campaign panel over it — twelve nights, four lords, the grade.
    const r = driveUntil(state, (s) => s.rescued, 900000);
    if (!r.done) throw new Error(`campaign drive failed (dead=${state.dead} day=${state.day} phase=${state.phase} nights=${state.nightsSurvived} beacon=${state.beacon.stage} fuel=${Math.round(state.beacon.fuel)})`);
    state.shipVisible = true;
    state.rescueAt = state.time;
    state.toast = '';
    return { state, cam: { eye: [12, 10, 50], target: [16, 5, 24] }, overlay: 'campaign' };
  }
  throw new Error(`unknown shot: ${name}`);
}

export const SHOT_NAMES = ['cover', 'craft', 'chase', 'campaign'];
export const SHOT_FILES = {
  cover: '1-cover.jpg',
  craft: '2-craft.jpg',
  chase: '3-chase.jpg',
  campaign: '4-campaign.jpg',
};
