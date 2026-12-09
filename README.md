# Pump.fun 6H Paper Sprint bot

Deterministic paper-trading bot for the make.fun `pumpfun-replay` template
(`agent-fun/replay/v2`). Long only, at most 5 open positions, 10 SOL paper
capital.

Strategy: one-way trend breakout pyramid. Each mint is tracked from first
sight (first price, running high, trade count). The bot buys only when the
price breaks above its own running high while the coin is still young, adds
a smaller tranche when a held position is up 10% and prints a new high
(max 2 adds), and exits everything on a 10% trailing stop, a 12% hard stop,
a stale-high time exit, or a max-hold time exit. It keeps 20% of starting
capital in cash and never trades a completed curve.

## Run

```sh
node main.ts
```

The harness speaks JSON lines on stdin/stdout (hello, then one batch per
slot, then done); the bot answers each batch with its orders for that slot.
No network, no clock, no randomness: two runs on the same data produce
identical action logs.

## Files

- `main.ts` — entrypoint and strategy
- `vendor/agentfun-bot.ts` — the kit's SDK shim, copied byte-for-byte
- `LICENSE` — MIT
