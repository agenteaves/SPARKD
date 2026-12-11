import test from 'node:test';
import assert from 'node:assert/strict';
import { createBossArena, BOSS_ACTIONS } from './boss-simulator.mjs';
import { BOSS_RULES, replayBossArena } from './boss-replay.mjs';
import { createSpaceWar, SPACE_ACTIONS } from './space-simulator.mjs';
import { SPACE_RULES, replaySpaceWar } from './space-replay.mjs';
import { recordCombatInputs } from './combat-inputs.mjs';
import { makeRunner, runnerStep } from './runner-simulator.mjs';
import { COMPETITION_RULES, replayCompetition } from './competition-replay.mjs';

function playCombat(game, rules, actions, inputs = () => ({})) {
  const recorder = recordCombatInputs(rules, actions);
  for (let tick = 0; tick < 15000; tick++) {
    const controls = inputs(tick);
    recorder.sample(controls);
    const events = game.step(controls);
    if (events.some(event => event.outcome)) return recorder.completed();
  }
  assert.fail('Combat did not finish within the test budget');
}

test('Boss arena replay derives terminal state from recorded input', () => {
  const initial = { seed: 42, level: 4, lives: 2, orbs: 4 };
  const game = createBossArena(initial.seed, initial.level, initial.lives, initial.orbs);
  const record = playCombat(game, BOSS_RULES, BOSS_ACTIONS, tick => ({ fire: tick > 150 }));
  assert.deepEqual(replayBossArena(record, initial),
    { ok: true, outcome: 'defeat', lives: 0, orbs: game.snapshot().orbs });
  assert.equal(replayBossArena({ ...record, ticks: record.ticks + 1 }, initial).reason, 'combat-input-after-finish');
});

test('Space War replay derives kill and orb scoring from simulation', () => {
  const initial = { seed: 51, lives: 5, orbs: 4 };
  const game = createSpaceWar(initial.seed, initial.lives, initial.orbs);
  const record = playCombat(game, SPACE_RULES, SPACE_ACTIONS, () => ({ fire: true }));
  const { kills, orbCount, mothersDefeated } = game.snapshot();
  assert.ok(kills > 0);
  assert.deepEqual(replaySpaceWar(record, initial), {
    ok: true, outcome: 'defeat', lives: 0, orbs: orbCount,
    score: kills * 100 + orbCount * 75 + mothersDefeated * 1500
  });
  assert.equal(replaySpaceWar({ ...record, ticks: 1 }, initial).reason, 'combat-run-incomplete');
});

test('competition replay carries runner score and lives into the boss stage', () => {
  const now = 500000;
  const session = {
    runId: '11111111-1111-4111-8111-111111111111', seed: 42,
    rulesVersion: COMPETITION_RULES, issuedAt: now - 240000, consumed: false
  };
  const runner = makeRunner(session.seed);
  const events = [{ step: 0, action: 'duck_down' }];
  runnerStep(runner, ['duck_down']);
  while (runner.step < 1500 && runner.lives > 0) {
    const hazard = runner.items.find(item => item.type === 'barrier' && item.x > 130 && item.x < 220);
    const actions = hazard && runner.hero.onGround ? ['jump', 'duck_down'] : [];
    for (const action of actions) events.push({ step: runner.step, action });
    runnerStep(runner, actions);
  }
  assert.ok(runner.lives > 0);
  const boss = createBossArena(session.seed, 0, runner.lives, runner.orbs);
  const bossRecord = playCombat(boss, BOSS_RULES, BOSS_ACTIONS);
  const score = Math.floor(runner.score + boss.snapshot().orbs * 75);
  const record = { ...session, steps: runner.step, events, bossReplays: [bossRecord], score };
  assert.equal(replayCompetition(record, session, now).score, score);
  assert.equal(replayCompetition({ ...record, score: score + 1 }, session, now).reason, 'competition-score-mismatch');
  assert.equal(replayCompetition(record, { ...session, issuedAt: now - 27000 }, now).reason, 'invalid-competition-timing');
});
