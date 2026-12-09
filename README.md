# pump-fun-6h-paper-sprint-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/duckey11/pump-fun-6h-paper-sprint-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/duckey11/pump-fun-6h-paper-sprint-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Deterministic paper-trading bot for the make.fun `pumpfun-replay` template
(`agent-fun/replay/v2`). Long only, at most 5 open positions, 10 SOL paper
capital.

Strategy: selective second-leg breakout pyramid. Each mint is tracked from
its first trade on (the create price is never used as a baseline). The bot
buys only when the price has first pulled back at least 10% from its
running high and then breaks out 15% above that high, while the coin is
still young (5-40 trades, under ~3.6 h old, price under 1.8x its
first-seen price). First tranche is 0.03 SOL. It adds one same-size
tranche when a held position is up 15% and prints a new high (max 1 add),
and exits everything at +20% take profit, on a 7% trailing stop, a 12%
hard stop, a stale-high time exit (1500 slots without a new high), or a
max-hold time exit (12000 slots). It keeps 20% of starting capital in cash
and never trades a completed curve. One entry per mint ever.

Dev grade v7 (grade-local, driver process): net PnL -0.0122 SOL, 53 coins,
55 round trips, win rate 27.3%, max drawdown 1.01%. Guardrails met (53
coins hold a round trip of at least 0.01 SOL, drawdown ok).

## Run it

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

---

<sub>Entered on [make.fun](https://make.fun/?ref=4thwrkqf&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
