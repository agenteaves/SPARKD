export const MAX_COMBAT_TICKS = 30 * 60 * 60;
export const MAX_COMBAT_CHANGES = 12000;

export function recordCombatInputs(rules, actions) {
  let tick = 0;
  let lastMask = 0;
  const changes = [];
  return {
    sample(controls) {
      const mask = actions.reduce((value, action, index) =>
        controls[action] === true ? value | (1 << index) : value, 0);
      if (mask !== lastMask && changes.length <= MAX_COMBAT_CHANGES && tick < MAX_COMBAT_TICKS) {
        changes.push([tick, mask]);
        lastMask = mask;
      }
      tick++;
    },
    completed() {
      return tick <= MAX_COMBAT_TICKS && changes.length <= MAX_COMBAT_CHANGES ?
        { rules, ticks: tick, changes: changes.slice() } : null;
    }
  };
}

export function replayCombat(record, rules, actions, createSimulation) {
  if (record?.rules !== rules || !Number.isInteger(record.ticks) ||
      record.ticks < 1 || record.ticks > MAX_COMBAT_TICKS ||
      !Array.isArray(record.changes) || record.changes.length > MAX_COMBAT_CHANGES) {
    return { ok: false, reason: 'invalid-combat-replay' };
  }
  let previousTick = -1;
  let previousMask = 0;
  for (const change of record.changes) {
    if (!Array.isArray(change) || change.length !== 2) return { ok: false, reason: 'invalid-combat-input' };
    const [tick, mask] = change;
    if (!Number.isInteger(tick) || tick <= previousTick || tick >= record.ticks ||
        !Number.isInteger(mask) || mask < 0 || mask >= (1 << actions.length) ||
        mask === previousMask) return { ok: false, reason: 'invalid-combat-input' };
    previousTick = tick;
    previousMask = mask;
  }

  const game = createSimulation();
  let cursor = 0;
  let outcome;
  const controls = {};
  for (let tick = 0; tick < record.ticks; tick++) {
    if (outcome) return { ok: false, reason: 'combat-input-after-finish' };
    if (record.changes[cursor]?.[0] === tick) {
      const mask = record.changes[cursor++][1];
      actions.forEach((action, index) => { controls[action] = (mask & (1 << index)) !== 0; });
    }
    for (const event of game.step(controls)) {
      if (event.type === 'sparkd-space-result' || event.type === 'sparkd-3d-result') outcome = event.outcome;
    }
  }
  if (!outcome) return { ok: false, reason: 'combat-run-incomplete' };
  return { ok: true, outcome, state: game.snapshot() };
}
