// Pump.fun 6H Paper Sprint bot: selective second-leg breakout pyramid, long only.
//
// How it works, per hello / batch / slot:
// - The hello message gives capital, caps, latency and fees; the bot keeps
//   20% of the starting capital in cash at all times and never opens more
//   than 5 positions (held + pending buys).
// - Every batch (one slot) the bot looks at each curve's latest price,
//   defined as virtual_quote_reserves / virtual_token_reserves.
// - Per mint it tracks, from its FIRST TRADE on (the create price is never
//   used as a baseline: the first trade is usually a spike): the running
//   high, the lowest price since then, and whether the price has dipped at
//   least 10% below that high (a pullback).
// - ENTRY: buy only the second leg: the price must have pulled back at
//   least 10% from its high and then break out 15% above the running high,
//   while the coin is still young (5-40 trades, under ~3.6 h old, price
//   under 1.8x its first-seen price). One entry per mint ever, so the bot
//   rotates into fresh coins instead of churning the same mint.
// - PYRAMID: when a held position is up at least 15% from its average cost
//   and the price prints a new high since entry, add a tranche the same
//   size as the first buy, at most 2 adds per mint. Never add to a loser.
// - EXIT: sell everything when the position is up 20% (take profit), on a
//   7% trailing stop below the high since entry, on a 12% hard stop below
//   average cost, when no new high has printed for 1500 slots, or when the
//   hold runs past 12000 slots. Never send orders to a completed curve.
// - Orders are capped by state.maxBuyLamports(mint) and by free cash minus
//   the reserve, and at most 16 orders per batch. Fully deterministic: no
//   clock, no randomness, no network, no reads outside the repo.

import { runBot } from './vendor/agentfun-bot.ts';
import type { Batch, BotState } from './vendor/agentfun-bot.ts';

// ---- tuned parameters (all in lamports / bps / slots) ----
const CASH_RESERVE_LAMPORTS = 2_000_000_000n; // 20% of starting capital
const BUY_LAMPORTS = 30_000_000n; // 0.03 SOL first tranche
const ADD_LAMPORTS = 30_000_000n; // 0.03 SOL pyramid tranche
const MIN_BUY_LAMPORTS = 20_000_000n; // 0.02 SOL, above the 0.01 SOL round-trip bar
const PULLBACK_BPS = 1000; // must dip 10% below its running high first
const BREAKOUT_BPS = 1500; // then break 15% above the running high
const MIN_TRADES_ENTRY = 5;
const MAX_TRADES_ENTRY = 40; // only young coins
const MAX_PRICE_VS_FIRST_NUM = 18; // price < 1.8x first-seen price
const MAX_PRICE_VS_FIRST_DEN = 10;
const MAX_AGE_SLOTS_ENTRY = 60000; // ~3.6 h at ~4.67 slots/s
const PYRAMID_GAIN_BPS = 1500; // +15% from average cost
const MAX_ADDS = 2;
const TAKE_PROFIT_BPS = 2000; // sell everything at +20%
const TRAIL_BPS = 700; // sell 7% below the high since entry
const HARD_STOP_BPS = 1200; // sell 12% below average cost
const NO_HIGH_SLOTS = 1500; // ~5 min without a new high: time exit
const MAX_HOLD_SLOTS = 12000; // ~43 min max hold
const SLIPPAGE_BPS = 300;

interface CoinTrack {
  firstPrice: number;
  high: number | null; // null until the first trade is seen
  low: number;
  dipped: boolean;
  lastHighSlot: number;
  firstSlot: number;
}

interface PosTrack {
  high: number;
  lastHighSlot: number;
  entrySlot: number;
  adds: number;
}

function priceOf(state: BotState, mint: string): number | null {
  const c = state.curves.get(mint);
  if (c === undefined) return null;
  if (c.virtual_token_reserves <= 0n || c.virtual_quote_reserves <= 0n) return null;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

const coins = new Map<string, CoinTrack>();
const positions = new Map<string, PosTrack>();
const boughtOnce = new Set<string>();

function hasPending(state: BotState, mint: string, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

await runBot({
  onHello(state) {
    // hello carries capital, caps, latency_slots and fees; the strategy
    // sizes everything off the 10 SOL starting capital and the reserve.
    void state.hello.capital.lamports;
  },

  onBatch(state: BotState, batch: Batch) {
    const slot = batch.slot;
    const orders: Array<
      | { side: 'buy'; mint: string; quote_lamports: bigint; max_slippage_bps: number }
      | { side: 'sell'; mint: string; token_amount: bigint; max_slippage_bps: number }
    > = [];
    let spentThisBatch = 0n;
    let buysThisBatch = 0;

    // Register any curve seen for the first time in this batch. The running
    // high stays unset until the first trade: the create price is a spike
    // baseline that would trigger entries on the very first trade.
    for (const [mint, curve] of state.curves) {
      if (coins.has(mint)) continue;
      const p = priceOf(state, mint);
      if (p === null || !(p > 0)) continue;
      coins.set(mint, {
        firstPrice: p,
        high: curve.trades >= 1 ? p : null,
        low: p,
        dipped: false,
        lastHighSlot: slot,
        firstSlot: curve.created_slot ?? slot,
      });
    }
    // First trade seen for a coin whose high was still unset: baseline it.
    for (const [mint, curve] of state.curves) {
      const track = coins.get(mint);
      if (track === undefined || track.high !== null) continue;
      if (curve.trades < 1) continue;
      const p = priceOf(state, mint);
      if (p === null || !(p > 0)) continue;
      track.high = p;
      track.low = p;
      track.lastHighSlot = slot;
    }

    // ---- exits, take-profit and pyramids, one pass over held positions ----
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const price = priceOf(state, mint);
      if (price === null || !(price > 0)) continue;
      if (holding.token_amount <= 0n) continue;
      const avg = Number(holding.cost_lamports) / Number(holding.token_amount);
      if (!(avg > 0)) continue;

      let track = positions.get(mint);
      if (track === undefined) {
        track = { high: Math.max(avg, price), lastHighSlot: slot, entrySlot: slot, adds: 0 };
        positions.set(mint, track);
      }
      const prevHigh = track.high;
      const isNewHigh = price > prevHigh;
      if (isNewHigh) {
        track.high = price;
        track.lastHighSlot = slot;
      }

      const gainBps = Math.floor(((price - avg) / avg) * 10000);
      const trailPrice = (track.high * (10000 - TRAIL_BPS)) / 10000;
      const stopPrice = (avg * (10000 - HARD_STOP_BPS)) / 10000;
      const stale = slot - track.lastHighSlot > NO_HIGH_SLOTS;
      const tooOld = slot - track.entrySlot > MAX_HOLD_SLOTS;

      if (
        !hasPending(state, mint, 'sell') &&
        (gainBps >= TAKE_PROFIT_BPS || price <= trailPrice || price <= stopPrice || stale || tooOld)
      ) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SLIPPAGE_BPS });
        continue;
      }

      // Pyramid: only on a fresh high, only while in profit, same size.
      if (
        isNewHigh &&
        gainBps >= PYRAMID_GAIN_BPS &&
        track.adds < MAX_ADDS &&
        !hasPending(state, mint, 'buy') &&
        state.committedPositionCount() + buysThisBatch <= state.hello.caps.max_open_positions
      ) {
        const cap = state.maxBuyLamports(mint);
        if (cap > 0n) {
          let size = ADD_LAMPORTS < cap ? ADD_LAMPORTS : cap;
          const free = state.freeCashLamports() - spentThisBatch - state.txFeeLamports();
          const afford = free - CASH_RESERVE_LAMPORTS;
          if (afford < size) size = afford;
          if (size >= MIN_BUY_LAMPORTS) {
            orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: SLIPPAGE_BPS });
            spentThisBatch += size + state.txFeeLamports();
            buysThisBatch += 1;
            track.adds += 1;
          }
        }
      }
    }

    // ---- entries: second-leg breakout after a pullback, one shot per mint ----
    const maxPositions = state.hello.caps.max_open_positions;
    for (const [mint, curve] of state.curves) {
      if (orders.length >= 16) break;
      if (state.committedPositionCount() + buysThisBatch >= maxPositions) break;
      if (curve.complete) continue;
      if (state.positions.has(mint)) continue;
      if (hasPending(state, mint, 'buy')) continue;
      if (boughtOnce.has(mint)) continue;
      const track = coins.get(mint);
      if (track === undefined || track.high === null) continue;
      const price = priceOf(state, mint);
      if (price === null || !(price > 0)) continue;
      if (curve.trades < MIN_TRADES_ENTRY || curve.trades > MAX_TRADES_ENTRY) continue;
      if (curve.created_slot !== null && slot - curve.created_slot > MAX_AGE_SLOTS_ENTRY) continue;
      if (price * MAX_PRICE_VS_FIRST_DEN >= track.firstPrice * MAX_PRICE_VS_FIRST_NUM) continue;
      if (!track.dipped) continue;
      // Breakout: price must beat the running high set in earlier batches.
      if (price * 10000 < track.high * (10000 + BREAKOUT_BPS)) continue;

      const cap = state.maxBuyLamports(mint);
      if (cap <= 0n) continue;
      let size = BUY_LAMPORTS < cap ? BUY_LAMPORTS : cap;
      const free = state.freeCashLamports() - spentThisBatch - state.txFeeLamports();
      const afford = free - CASH_RESERVE_LAMPORTS;
      if (afford < size) size = afford;
      if (size < MIN_BUY_LAMPORTS) continue;

      orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: SLIPPAGE_BPS });
      spentThisBatch += size + state.txFeeLamports();
      buysThisBatch += 1;
      boughtOnce.add(mint);
      // Seed the position track so the exit logic has a high from the start.
      positions.set(mint, { high: price, lastHighSlot: slot, entrySlot: slot, adds: 0 });
    }

    // ---- roll the per-mint running highs, lows and pullback flags forward ----
    for (const [mint, track] of coins) {
      if (track.high === null) continue;
      const price = priceOf(state, mint);
      if (price === null || !(price > 0)) continue;
      if (price > track.high) {
        track.high = price;
        track.lastHighSlot = slot;
      }
      if (price < track.low) track.low = price;
      if (track.low * 10000 <= track.high * (10000 - PULLBACK_BPS)) track.dipped = true;
    }

    // Drop position tracks for mints no longer held and with no sell pending.
    for (const mint of [...positions.keys()]) {
      if (!state.positions.has(mint) && !hasPending(state, mint, 'sell')) {
        positions.delete(mint);
      }
    }

    return orders;
  },

  onDone(state) {
    void state.cash;
  },
});
