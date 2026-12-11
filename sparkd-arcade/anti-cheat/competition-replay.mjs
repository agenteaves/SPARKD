import { makeRunner, runnerStep, RUNNER_TICKS } from './runner-simulator.mjs';
import { replayBossArena } from './boss-replay.mjs';
import { replaySpaceWar } from './space-replay.mjs';
import { inspectReplayEnvelope } from './replay-envelope.mjs';
import { MAX_COMBAT_TICKS } from './combat-inputs.mjs';

export const COMPETITION_RULES = 'sparkd-competition-v1';
export const ARENA_LEVELS = Object.freeze([0, 2, 4]);

// Call with a session loaded from trusted storage for the authenticated player.
// The result is a replay calculation. The caller owns atomic session consumption.
export function replayCompetition(record, session, now = Date.now()) {
  const reject = reason => ({ ok: false, reason });
  if (session?.rulesVersion !== COMPETITION_RULES || !record || !Array.isArray(record.bossReplays) ||
      record.bossReplays.length > ARENA_LEVELS.length ||
      !Number.isInteger(record.steps) || record.steps < 1 || record.steps > ARENA_LEVELS.length * RUNNER_TICKS) {
    return reject('invalid-competition-run');
  }
  const envelope = inspectReplayEnvelope({
    runId: record.runId, seed: record.seed, rulesVersion: record.rulesVersion,
    steps: record.steps, events: record.events, claimedScore: record.score
  }, session, now);
  if (!envelope.envelopeValid) return reject(envelope.reason);
  let totalTicks = record.steps;
  for (const stage of [...record.bossReplays, ...(record.spaceReplay == null ? [] : [record.spaceReplay])]) {
    if (!Number.isInteger(stage?.ticks) || stage.ticks < 1 || stage.ticks > MAX_COMBAT_TICKS) {
      return reject('invalid-combat-timing');
    }
    totalTicks += stage.ticks;
  }
  if (totalTicks > MAX_COMBAT_TICKS || totalTicks > Math.ceil((now - session.issuedAt + 5000) * 60 / 1000)) {
    return reject('invalid-competition-timing');
  }

  let player = { lives: 5, orbs: 0, score: 0 };
  let rng = session.seed;
  let tick = 0;
  let cursor = 0;
  let bosses = 0;
  let reachedSpace = false;
  let outcome = 'defeat';
  try {
    for (const [level, arenaLevel] of ARENA_LEVELS.entries()) {
      const runner = Object.assign(makeRunner(rng, level), player);
      while (tick < record.steps) {
        const actions = [];
        while (record.events[cursor]?.step === tick) actions.push(record.events[cursor++].action);
        tick++;
        if (runnerStep(runner, actions).stopped) break;
      }
      player = { lives: runner.lives, orbs: runner.orbs, score: runner.score };
      rng = runner.rng;
      if (player.lives === 0) break;
      if (runner.step !== RUNNER_TICKS || !record.bossReplays[level]) return reject('missing-boss-replay');

      const boss = replayBossArena(record.bossReplays[level], { ...player, seed: session.seed, level: arenaLevel });
      if (!boss.ok) return reject(boss.reason);
      bosses++;
      player.lives = boss.lives;
      player.orbs += boss.orbs;
      player.score += boss.orbs * 75;
      if (boss.outcome === 'defeat') break;
      player.score += 1500 + level * 500;
    }
    if (player.lives > 0) {
      if (!record.spaceReplay) return reject('missing-space-replay');
      const space = replaySpaceWar(record.spaceReplay, { ...player, seed: session.seed });
      if (!space.ok) return reject(space.reason);
      reachedSpace = true;
      outcome = space.outcome;
      player = { lives: space.lives, orbs: player.orbs + space.orbs, score: player.score + space.score };
    }
  } catch (error) {
    if (error instanceof RangeError) return reject('invalid-competition-input');
    throw error;
  }
  if (tick !== record.steps || cursor !== record.events.length ||
      bosses !== record.bossReplays.length || reachedSpace !== (record.spaceReplay != null)) {
    return reject('extra-competition-input');
  }
  const score = Math.floor(player.score);
  if (score !== record.score) return reject('competition-score-mismatch');
  return { ok: true, outcome, score, lives: player.lives, orbs: player.orbs, ticks: totalTicks };
}
