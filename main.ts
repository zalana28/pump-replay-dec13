// pump-replay-dec13 — selective mid-life crowd-momentum bot for pumpfun-replay/v2.
//
// Idea: fresh pump.fun curves are mostly noise and late parabolic tops are exit
// liquidity. The tradable middle is a coin that has already attracted a real
// crowd (a meaningful real SOL reserve, many distinct recent buyers) and is
// still being bought in a sustained way, but has not yet gone vertical.
// We buy that middle in small fixed size, take profit in a ladder, trail the
// rest, and cut losers quickly. One entry per mint, at most 5 concurrent.
//
// Everything is deterministic: decisions use only harness event timestamps,
// reserves and fills. No wall clock, no randomness, no network.

import { runBot, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// ---- horizon / guardrail pacing -------------------------------------------
// The final window is 6 hours. We pace distinct-mint round trips against it
// so the >=20 mint guardrail is met even in a quiet window: if we fall
// behind pace, entry thresholds loosen step by step.
const HORIZON_SEC = 6 * 3600;
const TARGET_MINTS = 26; // buffer above the 20-mint guardrail
const NO_NEW_AFTER_SEC = HORIZON_SEC - 25 * 60; // leave time to round-trip
const FLATTEN_AFTER_SEC = HORIZON_SEC - 8 * 60;

// ---- entry shape ------------------------------------------------------------
const MIN_AGE_SEC = 150; // skip brand-new snipes
const MAX_AGE_SEC = 5 * 3600;
const MIN_REAL_SOL = 7; // crowd already here (also makes the 1% cap usable)
const MAX_REAL_SOL = 62; // not already near completion / extended
const STAKE_SOL = 0.25;
const MIN_STAKE_SOL = 0.06; // comfortably above the 0.01 round-trip floor
const BUY_SLIPPAGE_BPS = 900;
const SELL_SLIPPAGE_BPS = 1800;

// ---- exit shape -------------------------------------------------------------
const STOP_LOSS = -0.12;
const LADDER_AT = 0.25; // sell half here
const LADDER_FRACTION = 0.5;
const TRAIL_ARM = 0.15; // trailing stop arms after this gain
const TRAIL_DROP = 0.12; // ...and exits this far below the peak value
const HARD_TAKE = 1.25;
const TIME_STOP_SEC = 30 * 60;
const FADE_AFTER_SEC = 8 * 60;

interface Bucket {
  idx: number; // 30-second bucket index
  buySol: number;
  sellSol: number;
  trades: number;
  buyers: Set<string>;
  maxBuySol: number;
  closePrice: number;
}

interface MintState {
  mint: string;
  firstTs: number;
  lastTs: number;
  creator: string;
  buckets: Bucket[]; // ascending, pruned to ~35 minutes
  lastPrice: number;
  realSol: number;
  complete: boolean;
}

interface PositionState {
  entryTs: number;
  peakReturn: number;
  ladderDone: boolean;
  urgent: boolean; // opened only to satisfy the mint-count guardrail
}

const mints = new Map<string, MintState>();
const entered = new Set<string>(); // mints we have ever bought (one shot each)
const positions = new Map<string, PositionState>();
let startTs: number | null = null;
let nowTs = 0;
let lastPruneTs = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function bucketFor(m: MintState, ts: number): Bucket {
  const idx = Math.floor(ts / 30);
  let b = m.buckets[m.buckets.length - 1];
  if (!b || b.idx !== idx) {
    b = { idx, buySol: 0, sellSol: 0, trades: 0, buyers: new Set(), maxBuySol: 0, closePrice: m.lastPrice };
    m.buckets.push(b);
    // keep ~35 minutes of buckets
    while (m.buckets.length > 72) m.buckets.shift();
  }
  return b;
}

interface WindowStats {
  buySol: number;
  sellSol: number;
  trades: number;
  buyers: number;
  maxBuyShare: number;
  priceThen: number;
}

function windowStats(m: MintState, seconds: number): WindowStats {
  const minIdx = Math.floor((nowTs - seconds) / 30);
  let buySol = 0;
  let sellSol = 0;
  let trades = 0;
  let maxBuy = 0;
  const buyers = new Set<string>();
  let priceThen = 0;
  for (const b of m.buckets) {
    if (b.idx < minIdx) {
      if (b.closePrice > 0) priceThen = b.closePrice;
      continue;
    }
    if (priceThen === 0 && b.closePrice > 0) priceThen = b.closePrice;
    buySol += b.buySol;
    sellSol += b.sellSol;
    trades += b.trades;
    if (b.maxBuySol > maxBuy) maxBuy = b.maxBuySol;
    for (const u of b.buyers) buyers.add(u);
  }
  return {
    buySol,
    sellSol,
    trades,
    buyers: buyers.size,
    maxBuyShare: buySol > 0 ? maxBuy / buySol : 1,
    priceThen,
  };
}

/** 0 = normal selectivity, higher = we are behind mint pace and must loosen. */
function loosenLevel(): number {
  if (startTs === null) return 0;
  const elapsed = nowTs - startTs;
  if (elapsed < 45 * 60) return 0;
  const expected = (TARGET_MINTS * elapsed) / HORIZON_SEC;
  const behind = expected - entered.size;
  if (elapsed > HORIZON_SEC - 90 * 60 && entered.size < 22) return 3;
  if (behind > 6) return 2;
  if (behind > 2.5) return 1;
  return 0;
}

interface Candidate {
  mint: string;
  score: number;
  stakeLamports: bigint;
  urgent: boolean;
}

function evaluateEntry(state: BotState, m: MintState): Candidate | null {
  const curve = state.curves.get(m.mint);
  if (!curve || curve.complete || m.complete) return null;
  if (entered.has(m.mint) || positions.has(m.mint)) return null;
  const age = nowTs - m.firstTs;
  const loose = loosenLevel();
  const minAge = loose >= 2 ? 60 : MIN_AGE_SEC;
  const minReal = loose >= 3 ? 3.5 : loose >= 1 ? 6 : MIN_REAL_SOL;
  if (age < minAge || age > MAX_AGE_SEC) return null;
  if (m.realSol < minReal || m.realSol > MAX_REAL_SOL) return null;
  if (m.lastPrice <= 0) return null;

  const fast = windowStats(m, 120); // last 2 minutes
  const slow = windowStats(m, 600); // last 10 minutes
  const totalFast = fast.buySol + fast.sellSol;
  if (totalFast <= 0) return null;
  const buyShare = fast.buySol / totalFast;

  const minBuyShare = loose >= 3 ? 0.52 : loose >= 1 ? 0.58 : 0.62;
  const minBuyers = loose >= 3 ? 3 : loose >= 1 ? 5 : 6;
  const minTrades = loose >= 3 ? 5 : loose >= 1 ? 8 : 9;
  if (buyShare < minBuyShare) return null;
  if (fast.buyers < minBuyers || fast.trades < minTrades) return null;
  // One wallet carrying the move is a setup, not a crowd.
  if (fast.maxBuyShare > (loose >= 2 ? 0.55 : 0.42)) return null;
  // Sustained, not a single spike: the 10-minute window must also be net bought.
  if (slow.buySol <= slow.sellSol * (loose >= 2 ? 0.9 : 1.15)) return null;
  if (fast.buySol < (loose >= 3 ? 0.35 : 0.8)) return null;

  // Momentum band: rising over 10 minutes, but not already parabolic.
  if (slow.priceThen > 0) {
    const drift = m.lastPrice / slow.priceThen - 1;
    const minDrift = loose >= 2 ? -0.04 : 0.05;
    const maxDrift = loose >= 1 ? 1.1 : 0.85;
    if (drift < minDrift || drift > maxDrift) return null;
  }
  if (fast.priceThen > 0) {
    const burst = m.lastPrice / fast.priceThen - 1;
    if (burst > 0.55) return null; // chasing a vertical 2-minute candle
    if (burst < (loose >= 2 ? -0.12 : -0.03)) return null; // already rolling over
  }

  const cap = state.maxBuyLamports(m.mint);
  const stakeCap = BigInt(Math.floor((loose >= 3 ? 0.12 : STAKE_SOL) * SOL));
  const stake = cap < stakeCap ? cap : stakeCap;
  if (stake < BigInt(Math.floor(MIN_STAKE_SOL * SOL))) return null;

  // Rank by crowd breadth and buy dominance, penalise how extended it is.
  const extension = slow.priceThen > 0 ? Math.max(0, m.lastPrice / slow.priceThen - 1) : 0;
  const score =
    Math.min(fast.buyers, 30) * 1.0 +
    buyShare * 22 +
    Math.min(fast.buySol, 6) * 2.2 -
    extension * 14 -
    fast.maxBuyShare * 10;
  return { mint: m.mint, score, stakeLamports: stake, urgent: loose >= 3 };
}

/** Estimated sell proceeds (lamports) for the whole holding, fees included. */
function estimatedProceeds(state: BotState, mint: string): number | null {
  const holding = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (!holding || !curve || curve.virtual_token_reserves === 0n) return null;
  const tokens = Number(holding.token_amount);
  const vq = Number(curve.virtual_quote_reserves);
  const vt = Number(curve.virtual_token_reserves);
  // Constant-product sell output, then ~1.25% curve fees.
  const gross = (vq * tokens) / (vt + tokens);
  return gross * 0.9875;
}

function exitOrders(state: BotState): OrderInput[] {
  const orders: OrderInput[] = [];
  const pendingSell = new Set<string>();
  for (const p of state.pending.values()) if (p.order.side === 'sell') pendingSell.add(p.order.mint);
  const elapsed = startTs === null ? 0 : nowTs - startTs;

  for (const [mint, holding] of state.positions) {
    if (pendingSell.has(mint)) continue;
    const pos = positions.get(mint);
    if (!pos) continue;
    const proceeds = estimatedProceeds(state, mint);
    if (proceeds === null) continue;
    const cost = Number(holding.cost_lamports);
    if (cost <= 0) continue;
    const ret = proceeds / cost - 1;
    if (ret > pos.peakReturn) pos.peakReturn = ret;
    const heldSec = nowTs - pos.entryTs;
    const m = mints.get(mint);

    let fraction = 0;
    if (elapsed >= FLATTEN_AFTER_SEC) fraction = 1;
    else if (ret <= STOP_LOSS) fraction = 1;
    else if (ret >= HARD_TAKE) fraction = 1;
    else if (pos.peakReturn >= TRAIL_ARM && ret <= pos.peakReturn - TRAIL_DROP) fraction = 1;
    else if (!pos.ladderDone && ret >= LADDER_AT) fraction = LADDER_FRACTION;
    else if (pos.urgent && (ret >= 0.06 || ret <= -0.09 || heldSec >= 12 * 60)) fraction = 1;
    else if (heldSec >= TIME_STOP_SEC && ret < 0.3) fraction = 1;
    else if (heldSec >= FADE_AFTER_SEC && ret < -0.04 && m) {
      // Momentum died and we are underwater: leave before the slow bleed.
      const fast = windowStats(m, 180);
      const total = fast.buySol + fast.sellSol;
      if (total === 0 || fast.buySol / total < 0.45) fraction = 1;
    } else if (m && nowTs - m.lastTs >= 20 * 60 && ret < 0.05) {
      fraction = 1; // crowd left entirely
    }

    if (fraction > 0) {
      const tokens = (holding.token_amount * BigInt(Math.round(fraction * 1000))) / 1000n;
      if (tokens > 0n) {
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: SELL_SLIPPAGE_BPS });
        if (fraction === LADDER_FRACTION) pos.ladderDone = true;
      }
    }
  }
  return orders;
}

function prune(): void {
  if (nowTs - lastPruneTs < 600) return;
  lastPruneTs = nowTs;
  for (const [mint, m] of mints) {
    if (positions.has(mint)) continue;
    if (m.complete || nowTs - m.lastTs > 2 * 3600) mints.delete(mint);
  }
}

await runBot({
  onBatch(state, batch) {
    const touched = new Set<string>();

    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        entered.add(f.mint);
        if (!positions.has(f.mint)) {
          positions.set(f.mint, { entryTs: nowTs, peakReturn: 0, ladderDone: false, urgent: false });
        }
      }
    }
    // Drop bookkeeping for positions the account no longer holds.
    for (const mint of [...positions.keys()]) {
      if (!state.positions.has(mint)) {
        let buyPending = false;
        for (const p of state.pending.values()) if (p.order.side === 'buy' && p.order.mint === mint) buyPending = true;
        if (!buyPending) positions.delete(mint);
      }
    }

    for (const e of batch.events) {
      const ts = Number(e.timestamp);
      if (Number.isFinite(ts) && ts > 0) {
        if (startTs === null) startTs = ts;
        if (ts > nowTs) nowTs = ts;
      }
      if (e.event === 'CreateEvent') {
        if (!mints.has(e.mint)) {
          mints.set(e.mint, {
            mint: e.mint,
            firstTs: ts,
            lastTs: ts,
            creator: e.creator,
            buckets: [],
            lastPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            realSol: 0,
            complete: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let m = mints.get(e.mint);
        if (!m) {
          m = {
            mint: e.mint,
            firstTs: ts,
            lastTs: ts,
            creator: e.creator,
            buckets: [],
            lastPrice: 0,
            realSol: 0,
            complete: false,
          };
          mints.set(e.mint, m);
        }
        m.lastTs = ts;
        m.lastPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        m.realSol = Number(BigInt(e.real_quote_reserves)) / SOL;
        const b = bucketFor(m, ts);
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        b.trades += 1;
        b.closePrice = m.lastPrice;
        if (e.is_buy) {
          b.buySol += sol;
          b.buyers.add(e.user);
          if (sol > b.maxBuySol) b.maxBuySol = sol;
        } else {
          b.sellSol += sol;
        }
        touched.add(e.mint);
      } else if (e.event === 'CompleteEvent') {
        const m = mints.get(e.mint);
        if (m) m.complete = true;
      }
    }
    if (startTs === null) return [];
    prune();

    const orders: OrderInput[] = exitOrders(state);
    const elapsed = nowTs - startTs;
    if (elapsed >= NO_NEW_AFTER_SEC && entered.size >= 21) {
      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    }

    // Entries: only mints that traded in this batch, best score first.
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (slots > 0) {
      const candidates: Candidate[] = [];
      for (const mint of touched) {
        const m = mints.get(mint);
        if (!m) continue;
        const c = evaluateEntry(state, m);
        if (c) candidates.push(c);
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      let free = state.freeCashLamports();
      const tx = state.txFeeLamports();
      for (const c of candidates) {
        if (slots <= 0) break;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (free < c.stakeLamports + tx) continue;
        // Keep a cash buffer so exits/fees never starve; never risk the book.
        if (free - c.stakeLamports < BigInt(Math.floor(1.5 * SOL)) && entered.size >= 21) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: c.stakeLamports,
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        positions.set(c.mint, { entryTs: nowTs, peakReturn: 0, ladderDone: false, urgent: c.urgent });
        free -= c.stakeLamports + tx;
        slots -= 1;
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
