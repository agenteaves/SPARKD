import { STEP } from './runner-simulator.mjs';

export const SPACE_ACTIONS = Object.freeze([
  'left',
  'right',
  'up',
  'down',
  'fire',
  'roll',
]);

// Inputs are sampled at fixed tick boundaries. Score and lives are derived
// from the simulation, including extra lives earned across earlier stages.
export function createSpaceWar(initialSeed, startingLives, startingOrbs = 0) {
  if (
    !Number.isInteger(initialSeed) ||
    initialSeed < 1 ||
    initialSeed > 0xffffffff ||
    !Number.isSafeInteger(startingLives) ||
    startingLives < 1 ||
    !Number.isSafeInteger(startingOrbs) ||
    startingOrbs < 0
  )
    throw new RangeError('space initial state');
  const events = [];
  let tick = 0;
  const controls = {
    left: false,
    right: false,
    up: false,
    down: false,
    fire: false,
    roll: false,
  };
  const ship = {
    x: 480,
    y: 438,
    r: 23,
    roll: 0,
    rollCooldown: 0,
    rollDirection: 1,
    rollLatch: false,
  };
  let lives = startingLives,
    time = 0,
    fireTimer = 0,
    spawnTimer = 0,
    orbTimer = 2.5,
    orbCount = 0,
    energyOrbs = [],
    enemyShots = [],
    shots = [],
    enemies = [],
    kills = 0,
    mothership = null,
    motherIndex = 0,
    nextMotherAt = 90,
    mothersDefeated = 0,
    pendingMothers = 0,
    ended = false,
    invuln = 0;
  let seed = initialSeed;
  function rnd() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  let blackHole = null,
    nextHoleAt = 180,
    gravityAlert = false;
  function spawnBlackHole() {
    blackHole = {
      x: 160 + rnd() * 640,
      y: 130 + rnd() * 280,
      age: 0,
      r: 225,
      core: 48,
      hit: false,
    };
  }
  function updateGravity(dt) {
    gravityAlert = false;
    if (!blackHole && !mothership && pendingMothers === 0 && time >= nextHoleAt)
      spawnBlackHole();
    if (!blackHole) return;
    const h = blackHole;
    h.age += dt;
    if (h.age >= 14) {
      blackHole = null;
      nextHoleAt = time + 12 + rnd() * 13;
      return;
    }
    const dx = h.x - ship.x,
      dy = h.y - ship.y,
      d = Math.hypot(dx, dy);
    if (h.age < 2 || d >= h.r || ship.roll > 0) return;
    gravityAlert = true;
    const pull = 180 + 460 * (1 - d / h.r);
    ship.x = Math.max(
      35,
      Math.min(925, ship.x + (dx / Math.max(1, d)) * pull * dt),
    );
    ship.y = Math.max(
      45,
      Math.min(505, ship.y + (dy / Math.max(1, d)) * pull * dt),
    );
    if (d < h.core + 8 && !h.hit && invuln === 0) {
      h.hit = true;
      lives = Math.max(0, lives - 3);
      notify('sparkd-space-lives', { lives });
      invuln = 1.5;
      if (lives === 0) finish('defeat');
    }
  }
  let mines = [],
    nextMineAt = 420,
    mineBursts = [];
  function updateMines(dt) {
    if (time >= nextMineAt) {
      nextMineAt = time + 3 + rnd() * 4;
      if (mines.length < 8) {
        let x, y;
        for (let i = 0; i < 12; i++) {
          x = 65 + rnd() * 830;
          y = 65 + rnd() * 410;
          if (
            Math.hypot(x - ship.x, y - ship.y) > 110 &&
            mines.every((m) => Math.hypot(x - m.x, y - m.y) > 65)
          )
            break;
        }
        if (Math.hypot(x - ship.x, y - ship.y) > 110)
          mines.push({ x, y, age: 0 });
      }
    }
    for (const m of mines) {
      m.age += dt;
      if (
        m.age >= 1.5 &&
        m.age < 18 &&
        Math.hypot(m.x - ship.x, m.y - ship.y) < 37 &&
        invuln <= 0 &&
        ship.roll <= 0
      ) {
        m.age = 18;
        mineBursts.push({ x: m.x, y: m.y, age: 0 });
        damageShip();
      }
    }
    mines = mines.filter((m) => m.age < 18);
    for (const b of mineBursts) b.age += dt;
    mineBursts = mineBursts.filter((b) => b.age < 0.5);
  }
  const stars = Array.from({ length: 120 }, () => ({
    x: rnd() * 960,
    y: rnd() * 540,
    z: 0.4 + rnd() * 2,
  }));
  function notify(type, extra = {}) {
    events.push({ type, ...extra });
  }
  function finish(outcome) {
    if (ended) return;
    ended = true;
    notify('sparkd-space-result', { outcome, lives });
  }
  function spawn() {
    const difficulty = 1 + Math.min(4, time / 150);
    enemies.push({
      x: 45 + rnd() * 870,
      y: -35,
      hp: 2 + Math.floor(time / 240),
      r: 19,
      v: (125 + rnd() * 65) * Math.min(2.8, 1 + time / 450),
      phase: rnd() * 6.28,
      id: kills + enemies.length + 1 + Math.floor(time * 1000),
      fire: (1 + rnd() * 2) / Math.min(2.2, difficulty),
    });
  }
  const motherTypes = [
    { name: 'VORTEX CROWN', color: '#a56cff', attack: 'GRAVITY LANCE' },
    { name: 'EMBER HALO', color: '#ff9a47', attack: 'SOLAR SWEEP' },
    { name: 'NULL BLOOM', color: '#4cebdc', attack: 'VOID PULSE' },
  ];
  function spawnMother() {
    const type = motherTypes[motherIndex % motherTypes.length];
    mothership = {
      ...type,
      x: 480,
      y: 90,
      hp: 260 + motherIndex * 60,
      maxHp: 260 + motherIndex * 60,
      clock: 0,
      attackClock: 2,
      warning: 0,
      blast: 0,
      target: 480,
      side: 1,
    };
    motherIndex++;
  }
  function damageShip() {
    if (invuln > 0 || ended) return;
    lives--;
    notify('sparkd-space-lives', { lives });
    invuln = 1.5;
    if (lives <= 0) {
      lives = 0;
      finish('defeat');
    }
  }
  function hit(a, b, r) {
    return Math.hypot(a.x - b.x, a.y - b.y) < r;
  }
  function update(dt) {
    if (ended) return;
    time += dt;
    while (time >= nextMotherAt) {
      pendingMothers++;
      nextMotherAt += 90;
    }
    if (!mothership && !blackHole && pendingMothers > 0) {
      spawnMother();
      pendingMothers--;
    }
    invuln = Math.max(0, invuln - dt);
    ship.rollCooldown = Math.max(0, ship.rollCooldown - dt);
    ship.roll = Math.max(0, ship.roll - dt);
    if (!controls.roll) ship.rollLatch = false;
    if (controls.roll && !ship.rollLatch) {
      ship.rollLatch = true;
      if (ship.rollCooldown === 0) {
        ship.roll = 0.52;
        ship.rollCooldown = 1.7;
        ship.rollDirection =
          blackHole &&
          Math.hypot(ship.x - blackHole.x, ship.y - blackHole.y) < blackHole.r
            ? ship.x >= blackHole.x
              ? 1
              : -1
            : controls.left
              ? -1
              : controls.right
                ? 1
                : ship.x > 480
                  ? -1
                  : 1;
        invuln = Math.max(invuln, 0.52);
      }
    }
    const dx = Number(controls.right) - Number(controls.left),
      dy = Number(controls.down) - Number(controls.up),
      norm = Math.hypot(dx, dy) || 1;
    ship.x = Math.max(
      35,
      Math.min(
        925,
        ship.x +
          ((dx / norm) * 360 + (ship.roll > 0 ? ship.rollDirection * 590 : 0)) *
            dt,
      ),
    );
    ship.y = Math.max(45, Math.min(505, ship.y + (dy / norm) * 360 * dt));
    updateGravity(dt);
    if (ended) return;
    updateMines(dt);
    if (ended) return;
    fireTimer -= dt;
    if (controls.fire && fireTimer <= 0) {
      fireTimer = 0.16;
      for (const off of [-24, -9, 9, 24])
        shots.push({
          x: ship.x + off,
          y: ship.y - 24,
          v: 650 + (Math.abs(off) === 24 ? 35 : 0),
        });
    }
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawn();
      spawnTimer = Math.max(0.22, 1.15 / (1 + time / 180));
    }
    orbTimer -= dt;
    if (orbTimer <= 0) {
      energyOrbs.push({
        x: 70 + rnd() * 820,
        y: 75 + rnd() * 375,
        age: 0,
        phase: rnd() * 6.28,
      });
      orbTimer = 2.8 + rnd() * 2.5;
    }
    for (const s of stars) {
      s.y += dt * 35 * s.z;
      if (s.y > 540) {
        s.y = 0;
        s.x = rnd() * 960;
      }
    }
    for (const orb of energyOrbs) {
      orb.age += dt;
      if (hit(ship, orb, ship.r + 16)) {
        orb.collected = true;
        orbCount++;
        if ((startingOrbs + orbCount) % 5 === 0) lives++;
        notify('sparkd-space-orb', { count: orbCount, lives });
      }
    }
    energyOrbs = energyOrbs.filter((o) => !o.collected && o.age < 15);
    for (const b of shots) b.y -= b.v * dt;
    for (const b of enemyShots) b.y += b.v * dt;
    for (const e of enemies) {
      if (blackHole && blackHole.age >= 2) {
        const h = blackHole,
          dx = h.x - e.x,
          dy = h.y - e.y,
          d = Math.hypot(dx, dy);
        if (d < h.r) {
          const pull = 240 + 650 * (1 - d / h.r);
          e.x += (dx / Math.max(1, d)) * pull * dt;
          e.y += (dy / Math.max(1, d)) * pull * dt;
          e.gravityScale = Math.max(0.12, Math.min(1, d / 125));
          e.gravitySpin = (e.gravitySpin || 0) + dt * 8;
          if (d < h.core) {
            e.hp = 0;
            continue;
          }
          continue;
        }
      }
      e.gravityScale = 1;
      e.gravitySpin = 0;
      e.y += e.v * dt;
      e.x += Math.sin(time * 2 + e.phase) * 30 * dt;
      e.fire -= dt;
      if (e.fire <= 0 && e.y > 0 && e.y < 410) {
        enemyShots.push({
          owner: e.id,
          x: e.x,
          y: e.y + 18,
          v: Math.min(520, 190 + time * 0.35),
        });
        e.fire = (1.2 + rnd() * 1.5) / Math.min(2.5, 1 + time / 240);
      }
    }
    if (mothership) {
      const m = mothership;
      m.clock += dt;
      m.x = 480 + Math.sin(m.clock * 0.7) * 170;
      m.attackClock -= dt;
      if (m.warning > 0) {
        m.warning = Math.max(0, m.warning - dt);
        if (m.warning === 0) m.blast = 0.72;
      } else if (m.blast > 0) {
        m.blast = Math.max(0, m.blast - dt);
        const danger =
          m.attack === 'GRAVITY LANCE'
            ? Math.abs(ship.x - m.target) < 105
            : m.attack === 'SOLAR SWEEP'
              ? m.side === 1
                ? ship.x > 460
                : ship.x < 500
              : Math.hypot(ship.x - 480, ship.y - 330) < 235;
        if (danger) damageShip();
      } else if (m.attackClock <= 0) {
        m.warning = 1.5;
        m.attackClock = 5.2;
        m.target = ship.x;
        m.side = ship.x >= 480 ? 1 : -1;
      }
      for (const b of shots) {
        if (
          b.y > -30 &&
          Math.abs(b.x - m.x) < 105 &&
          Math.abs(b.y - m.y) < 54
        ) {
          b.y = -100;
          m.hp--;
        }
      }
      if (m.hp <= 0) {
        mothership = null;
        mothersDefeated++;
        notify('sparkd-space-mother-defeated', { count: mothersDefeated });
      }
    }
    for (const b of shots) {
      for (const e of enemies) {
        if (e.hp > 0 && hit(b, e, e.r)) {
          b.y = -100;
          e.hp--;
          if (e.hp <= 0) {
            enemyShots = enemyShots.filter(
              (projectile) => projectile.owner !== e.id,
            );
            kills++;
            notify('sparkd-space-kill', { count: kills });
          }
          break;
        }
      }
    }
    for (const b of enemyShots) {
      if (invuln === 0 && hit(b, ship, ship.r)) {
        b.y = 700;
        damageShip();
      }
    }
    for (const e of enemies) {
      if (e.hp > 0 && invuln === 0 && hit(e, ship, e.r + ship.r)) {
        e.hp = 0;
        damageShip();
      }
    }
    shots = shots.filter((b) => b.y > -30);
    enemyShots = enemyShots.filter((b) => b.y < 580);
    enemies = enemies.filter((e) => e.hp > 0 && e.y < 580);
  }

  return {
    step(inputs) {
      if (ended) return [];
      for (const action of SPACE_ACTIONS)
        controls[action] = inputs[action] === true;
      tick++;
      update(STEP);
      return events.splice(0);
    },
    snapshot() {
      return {
        tick,
        ship,
        lives,
        time,
        kills,
        orbCount,
        mothersDefeated,
        invuln,
        ended,
        stars,
        shots,
        enemyShots,
        enemies,
        energyOrbs,
        mothership,
        blackHole,
        gravityAlert,
        mines,
        mineBursts,
      };
    },
  };
}
