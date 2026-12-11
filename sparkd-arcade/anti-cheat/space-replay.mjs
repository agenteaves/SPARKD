import { createSpaceWar, SPACE_ACTIONS } from './space-simulator.mjs';
import { replayCombat } from './combat-inputs.mjs';

export const SPACE_RULES = 'space-v1';

export function replaySpaceWar(record, { seed, lives, orbs }) {
  const result = replayCombat(record, SPACE_RULES, SPACE_ACTIONS, () => createSpaceWar(seed, lives, orbs));
  if (!result.ok) return result;
  const { lives: remaining, orbCount, kills, mothersDefeated } = result.state;
  return {
    ok: true,
    outcome: result.outcome,
    lives: remaining,
    orbs: orbCount,
    score: kills * 100 + orbCount * 75 + mothersDefeated * 1500
  };
}
