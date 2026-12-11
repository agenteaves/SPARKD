# Boss arena replay status

The 3D Boss arena and competition verifier share `boss-simulator.mjs`. The
renderer consumes simulation state. The replay stores changes to movement and
fire controls at fixed tick boundaries. It derives damage, phase transitions,
weapon pickups, orb pickups, extra lives, and the terminal result.

The Classic Boss fallback has separate rules and remains available for
practice. A run that uses it has no matching 3D Boss replay.

The verifier and its wallet endpoint are prepared for staging. Before enabling
official rankings, verify the deployed database grants and run lifecycle,
collect a complete browser replay through all three bosses and Space War, and
test the same replay against the deployed verifier. Deterministic replay
checks the rules and score. Bot controls are still required before prizes.
