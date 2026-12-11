import { STEP } from './runner-simulator.mjs';

export const BOSS_ACTIONS = Object.freeze(['left', 'right', 'up', 'down', 'fire']);
const HEALTH = [220, 300, 380];
const SPECIALS = [
  { kind: 'iron', color: 0xc1e3f3, radius: .22, spacing: .5, aim: .5, drift: 1.7, speed: 7.5 },
  { kind: 'blood', color: 0xff315b, radius: .19, spacing: .5, aim: .3, drift: .9, speed: 6.7 },
  { kind: 'thunder', color: 0x5feaff, radius: .22, spacing: .8, aim: .65, drift: .6, speed: 12.5, count: 1 },
  { kind: 'void', color: 0xaa59ff, radius: .23, spacing: .7, aim: .45, drift: .6, speed: 6.3 },
  { kind: 'meteor', color: 0xff8c35, radius: .3, spacing: .85, aim: .5, drift: .9, speed: 7.5, height: 3.8 }
];
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

export function createBossArena(seed, level, startingLives, startingOrbs = 0) {
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff ||
      !Number.isInteger(level) || level < 0 || level >= HEALTH.length + 2 ||
      !Number.isSafeInteger(startingLives) || startingLives < 1 ||
      !Number.isSafeInteger(startingOrbs) || startingOrbs < 0) throw new RangeError('boss initial state');
  function random() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  const point = () => ({ x: random() * 12 - 6, z: 1 + random() * 5.5 });
  const state = {
    x: 0, z: 4, bossX: 0, tick: 0, clock: 0, phase: 0, intro: 144,
    hp: HEALTH[0] + level * 90, lives: startingLives, orbs: 0, weapon: 1,
    invuln: 0, pickup: point(), shots: [], enemies: [], energy: [], outcome: null
  };
  let fireTimer = 0, enemyTimer = 0, specialTimer = 0, orbTimer = 0;
  const events = [];
  function finish(outcome) {
    state.outcome = outcome;
    events.push({ type: 'sparkd-3d-result', outcome, lives: state.lives });
  }
  function collectOrbs() {
    orbTimer += STEP;
    if (orbTimer >= 5) {
      orbTimer -= 5;
      if (state.energy.length < 4) state.energy.push({ ...point(), age: 0 });
    }
    for (let i = state.energy.length - 1; i >= 0; i--) {
      const orb = state.energy[i];
      orb.age += STEP;
      if (Math.abs(state.x - orb.x) < .8 && Math.abs(state.z - orb.z) < .9) {
        state.orbs++;
        if ((startingOrbs + state.orbs) % 5 === 0) state.lives++;
        state.energy.splice(i, 1);
        events.push({ type: 'sparkd-arena-orb', lives: state.lives });
      } else if (orb.age > 20) {
        state.energy.splice(i, 1);
      }
    }
  }
  function fireAtBoss() {
    fireTimer = .28 - state.weapon * .045;
    state.shots.push({
      x: state.x, y: 1.2, z: state.z - .8, radius: .13 + state.weapon * .08, life: 5
    });
  }
  function updateShots() {
    for (const shot of state.shots) {
      const previousZ = shot.z;
      shot.z -= 15 * STEP;
      shot.life -= STEP;
      if (previousZ < -6 || shot.z > -6 ||
          Math.abs(shot.x - state.bossX) >= 1.15 + state.phase * .24 + shot.radius) continue;
      state.hp -= 5 + state.weapon * 2;
      shot.life = 0;
      events.push({ type: 'sparkd-arena-sfx', kind: 'boss', x: shot.x });
      if (state.hp > 0) continue;
      if (state.phase === HEALTH.length - 1) {
        finish('victory');
        break;
      }
      state.phase++;
      state.hp = HEALTH[state.phase] + level * 90;
      state.intro = 90;
      state.pickup = point();
      enemyTimer = -2;
      specialTimer = -4;
      break;
    }
    state.shots = state.shots.filter(shot => shot.life > 0);
  }
  function hitsHero(shot, x, y, z) {
    const dx = shot.x - x, dy = shot.y - y, dz = shot.z - z;
    const length = dx * dx + dy * dy + dz * dz;
    const fraction = length > 1e-8 ?
      clamp(((state.x - x) * dx + (1.4 - y) * dy + (state.z - z) * dz) / length, 0, 1) : 0;
    const closestY = y + dy * fraction;
    const vertical = closestY - clamp(closestY, .35, 2.35);
    return Math.hypot(x + dx * fraction - state.x, vertical, z + dz * fraction - state.z) < .58 + shot.radius;
  }
  function updateEnemies() {
    for (const shot of state.enemies) {
      const { x, y, z } = shot;
      shot.age += STEP;
      if (shot.kind === 'blood') shot.vx += clamp((state.x - x) * .9 - shot.vx, -2 * STEP, 2 * STEP);
      if (shot.kind === 'thunder') shot.x += Math.sin(shot.age * 19) * STEP * 3.5;
      if (shot.kind === 'void') shot.x += Math.sin(shot.age * 6 + shot.baseX) * STEP * 3;
      if (shot.kind === 'meteor') shot.y = Math.max(1.35, shot.baseY - shot.age * 1.6);
      shot.x += shot.vx * STEP;
      shot.y += shot.vy * STEP;
      shot.z += shot.vz * STEP;
      shot.life -= STEP;
      if (hitsHero(shot, x, y, z)) {
        shot.life = 0;
        if (state.invuln > 0) continue;
        state.lives--;
        state.invuln = 3;
        events.push({ type: 'sparkd-arena-lives', lives: state.lives },
          { type: 'sparkd-arena-sfx', kind: 'hero', x: state.x, z: state.z });
        if (state.lives === 0) { finish('defeat'); break; }
      } else if (shot.z > state.z + 1.8) {
        shot.life = 0;
      }
    }
    state.enemies = state.enemies.filter(shot => shot.life > 0);
  }
  function launch(x, y, vx, vy, vz, color, radius, kind = 'normal') {
    state.enemies.push({ x, y, z: -6, vx, vy, vz, color, radius, kind, life: 5, age: 0, baseX: x, baseY: y });
  }
  function spawnAttacks() {
    enemyTimer += STEP;
    specialTimer += STEP;
    const aim = state.x - state.bossX;
    if (enemyTimer > Math.max(2.2, 3.8 - state.phase * .25)) {
      enemyTimer = 0;
      launch(state.bossX, 2, aim * .65, -.1, 7 + state.phase * 1.3, 0xff5966, .23);
    }
    if (specialTimer <= Math.max(10, 15 - level * .7 - state.phase * .65)) return;
    specialTimer = 0;
    const special = SPECIALS[level];
    const count = special.count ?? 2;
    events.push({ type: 'boss-special' });
    for (let spread = -count; spread <= count; spread++) {
      launch(state.bossX + spread * special.spacing, special.height ?? 2,
        aim * special.aim + spread * special.drift, 0, special.speed, special.color, special.radius, special.kind);
    }
  }
  return {
    step(controls) {
      if (state.outcome) return [];
      state.tick++;
      if (state.intro > 0 && --state.intro > 0) return [];
      state.clock += STEP;
      collectOrbs();
      fireTimer = Math.max(0, fireTimer - STEP);
      state.invuln = Math.max(0, state.invuln - STEP);
      state.x = clamp(state.x + (Number(controls.right === true) - Number(controls.left === true)) * 6 * STEP, -7, 7);
      state.z = clamp(state.z + (Number(controls.down === true) - Number(controls.up === true)) * 6 * STEP, -2, 8);
      if (controls.fire && fireTimer === 0) fireAtBoss();
      state.bossX = Math.sin(state.clock * (.65 + state.phase * .2 + level * .08)) * (3 + level * .22);
      if (state.pickup && Math.abs(state.x - state.pickup.x) < 1.45 && Math.abs(state.z - state.pickup.z) < 1.7) {
        state.weapon = Math.min(3, Math.max(state.weapon, state.phase + 2));
        state.pickup = null;
        events.push({ type: 'boss-upgrade' });
      }
      updateShots();
      if (!state.outcome && state.intro === 0) updateEnemies();
      if (!state.outcome && state.intro === 0) spawnAttacks();
      return events.splice(0);
    },
    snapshot() { return state; }
  };
}
