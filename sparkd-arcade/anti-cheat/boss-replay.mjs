import { createBossArena, BOSS_ACTIONS } from './boss-simulator.mjs';
import { replayCombat } from './combat-inputs.mjs';

export const BOSS_RULES = 'boss-v1';

export function replayBossArena(record, { seed, level, lives, orbs }) {
  const result = replayCombat(record, BOSS_RULES, BOSS_ACTIONS, () => createBossArena(seed, level, lives, orbs));
  if (!result.ok) return result;
  return { ok: true, outcome: result.outcome, lives: result.state.lives, orbs: result.state.orbs };
}
