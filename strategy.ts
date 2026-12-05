// A fast paper-trading sniper for pump.fun bonding curves (agent-fun/replay/v2).
//
// The desk watches every new mint from its CreateEvent and decides within a few
// slots whether the launch looks honest: a curve that already holds real SOL,
// a creator who has not dumped, and an opening tape that is not a bundle of
// many wallets arriving together. Honest-looking launches get one small buy.
// Everything then exits quickly — half the stake at a small profit, the rest
// at a slightly bigger one, and any loser cut before it can bleed. Nothing
// here reads a clock, the environment, or a random source; the only seed is
// the one the harness hands over in hello, so a replay is bit-for-bit
// reproducible.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age, in slots since the CreateEvent, at which a first buy may be sent. */
  minAge: number;
  /** Oldest age at which a first buy may still be sent. */
  maxAge: number;
  /** Total lamports the desk is willing to put into one mint over the whole run. */
  stakeLamports: number;
  /** A buy smaller than this is not worth its transaction fee. */
  minBuyLamports: number;
  /** Extra buys after the first, while the launch keeps looking good. */
  maxAdds: number;
  /** An extra buy wants the price at least this far above the last buy's price, in bps. */
  addStepBps: number;
  /** Slots to wait after the previous buy before an extra one. */
  addDelay: number;
  /** Lamports for each extra buy. */
  addLamports: number;
  /** An extra buy wants the recent net flow to be at least this many lamports. */
  addMinFlowLamports: number;
  /** Real SOL the curve must hold at decision time: lower and upper bound, lamports. */
  minRealSol: number;
  maxRealSol: number;
  /** The creator's own buy in the create slot: lower and upper bound, lamports. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades and distinct non-creator buyers the desk wants to have seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a crowd at the door is a bundle. */
  maxBuyers: number;
  /** Lamports sold by others, over lamports bought, in bps, at most. */
  maxSellRatioBps: number;
  /** Biggest single non-creator sell, in bps of the real reserve just before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, in bps: lower and upper bound. */
  minRunupBps: number;
  maxRunupBps: number;
  /** Recent-flow window in slots, the net flow it must show, and its distinct buyers. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Skip a mint whose creator has sold before entry. */
  skipDevSold: boolean;
  /** Slippage tolerated on buys, in bps: a buy whose price ran away in the latency is refused. */
  buySlippageBps: number;
  /** First profit-taking: sell this share of the position once it is worth this much over cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** After the first profit-taking, the rest stops out this far under cost, in bps. */
  slAfterTp1Bps: number;
  /** Sell everything once the position is worth this much over cost, in bps. */
  tpBps: number;
  /** Sell everything once it is worth this much under cost, in bps. */
  slBps: number;
  /** Trailing exit: once up at least this much, sell on a fall of trailBps from the peak. */
  trailArmBps: number;
  trailBps: number;
  /** Sell after holding this many slots, whatever the price. */
  maxHold: number;
  /** Sell at once when the creator sells while a position is open. */
  exitOnDevSell: boolean;
  /** Sell when no trade has touched the mint for this many slots. */
  staleSlots: number;
  /** Sell when the recent net flow drops below minus this many lamports. */
  exitFlowLamports: number;
  /** Fill pacing: split orders into pieces while the filled count lags this target. */
  fillTarget: number;
  windowSeconds: number;
  baseSplit: number;
  maxSplit: number;
  /** Smallest piece of a buy worth sending, lamports. */
  minPieceLamports: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeLamports: 100_000_000,
  minBuyLamports: 5_000_000,
  maxAdds: 0,
  addStepBps: 0,
  addDelay: 2,
  addLamports: 100_000_000,
  addMinFlowLamports: 0,
  minRealSol: 4_000_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minTrades: 0,
  minBuyers: 0,
  maxBuyers: 3,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tp1Bps: 500,
  tp1PartBps: 5_000,
  slAfterTp1Bps: 0,
  tpBps: 800,
  slBps: 400,
  trailArmBps: 1_000_000,
  trailBps: 1_000,
  maxHold: 3,
  exitOnDevSell: true,
  staleSlots: 1_000_000,
  exitFlowLamports: 1_000_000_000_000,
  fillTarget: 0,
  windowSeconds: 21_600,
  baseSplit: 1,
  maxSplit: 1,
  minPieceLamports: 2_000_000,
};

/** One trade on a launch's tape, kept only for the recent-flow window. */
interface TapeTick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

/** Everything the desk remembers about one mint. */
interface Launch {
  mint: Pubkey;
  createdAt: number;
  maker: Pubkey;
  /** Reserves at creation: the run-up is measured against them. */
  startVq: bigint;
  startVt: bigint;
  makerBought: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  worstSellBps: bigint;
  makerSold: boolean;
  lastSeen: number;
  tape: TapeTick[];
  buys: number;
  spent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Closed for good: exited, ruled out, or finished on the curve. */
  closed: boolean;
  finished: boolean;
}

/** An open position the desk is managing. */
interface OpenPos {
  openedAt: number;
  feesPaid: bigint;
  peakValue: bigint;
  makerSoldAtOpen: boolean;
  halfTaken: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Curve fees on a sale: protocol 95 bps + creator 30 bps, rounded up. */
const CURVE_FEE_BPS = 125n;

/** Lamports a sale of `tokens` against (vq, vt) would land after curve fees. */
function quoteAfterFees(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const watched = new Map<Pubkey, Launch>();
  const open = new Map<Pubkey, OpenPos>();
  /** Mints with a sell order already in flight. */
  const leaving = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  let firstSeen: number | null = null;
  let nowSeen = 0;
  let fillsDone = 0;

  /** Pieces to split an order into: one, unless the fill count lags its pace. */
  function splitCount(): number {
    if (firstSeen === null) return P.baseSplit;
    const elapsed = Math.max(0, Math.min(P.windowSeconds, nowSeen - firstSeen));
    const due = (P.fillTarget * elapsed) / P.windowSeconds;
    if (fillsDone >= due) return P.baseSplit;
    const behind = due - fillsDone;
    return Math.min(P.maxSplit, P.baseSplit + (behind > P.fillTarget * 0.15 ? 2 : 1));
  }

  /** One sell of the whole `tokens`, split into k orders in a single reply. */
  function sellAll(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
    }
    return out;
  }

  /** One buy of `amount` lamports, split into k orders in a single reply. */
  function buySome(mint: Pubkey, amount: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    const minPiece = BigInt(P.minPieceLamports);
    while (n > 1n && amount / n < minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? amount - piece * (n - 1n) : piece;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: P.buySlippageBps });
    }
    return out;
  }

  /** Fold a batch's chain events into the launch book. */
  function absorb(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        watched.set(e.mint, {
          mint: e.mint,
          createdAt: e.slot,
          maker: e.creator,
          startVq: BigInt(e.virtual_quote_reserves),
          startVt: BigInt(e.virtual_token_reserves),
          makerBought: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          worstSellBps: 0n,
          makerSold: false,
          lastSeen: e.slot,
          tape: [],
          buys: 0,
          spent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          closed: false,
          finished: false,
        });
      } else if (e.event === 'TradeEvent') {
        const launch = watched.get(e.mint);
        if (launch === undefined) continue;
        const sol = BigInt(e.sol_amount);
        launch.trades += 1;
        launch.lastSeen = e.slot;
        launch.tape.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const byMaker = e.user === launch.maker;
        if (e.is_buy) {
          launch.bought += sol;
          if (byMaker && e.slot === launch.createdAt) launch.makerBought += sol;
          else if (!byMaker) launch.buyers.add(e.user);
        } else if (byMaker) {
          launch.makerSold = true;
        } else {
          launch.soldByOthers += sol;
          const reserveBefore = BigInt(e.real_quote_reserves) + sol;
          if (reserveBefore > 0n) {
            const bps = (sol * BPS) / reserveBefore;
            if (bps > launch.worstSellBps) launch.worstSellBps = bps;
          }
        }
      } else {
        const launch = watched.get(e.mint);
        if (launch !== undefined) {
          launch.finished = true;
          launch.closed = true;
        }
      }
    }
  }

  /** Net flow and distinct buyers inside the recent window, dropping stale ticks. */
  function recentFlow(launch: Launch, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < launch.tape.length && launch.tape[drop]!.slot <= from) drop++;
    if (drop > 0) launch.tape.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of launch.tape) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== launch.maker) buyers.add(t.user);
      } else {
        net -= t.sol;
      }
    }
    return { net, buyers: buyers.size };
  }

  function buyPending(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  function sellPending(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      absorb(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstSeen === null) firstSeen = e.block_time;
        if (e.block_time > nowSeen) nowSeen = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          leaving.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') fillsDone += 1;
        const pos = open.get(f.mint);
        if (f.status !== 'rejected' && pos !== undefined) pos.feesPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && pos === undefined) {
          open.set(f.mint, {
            openedAt: f.slot,
            feesPaid: BigInt(f.tx_fee_lamports),
            peakValue: 0n,
            makerSoldAtOpen: watched.get(f.mint)?.makerSold ?? false,
            halfTaken: false,
          });
        }
      }
      for (const mint of [...leaving]) if (!sellPending(state, mint)) leaving.delete(mint);
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !leaving.has(mint) && !buyPending(state, mint)) open.delete(mint);
      }
      const k = splitCount();

      // Manage open positions first: take profit, cut losses, respect the clock.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (leaving.has(mint)) continue;
        const launch = watched.get(mint);
        let held = open.get(mint);
        if (held === undefined) {
          held = { openedAt: state.slot, feesPaid: tx, peakValue: 0n, makerSoldAtOpen: launch?.makerSold ?? false, halfTaken: false };
          open.set(mint, held);
        }
        let mark = marks.get(mint);
        if (mark === undefined) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          mark = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        const value = quoteAfterFees(pos.token_amount, mark.vq, mark.vt) - tx;
        const cost = pos.cost_lamports + held.feesPaid;
        if (value > held.peakValue) held.peakValue = value;
        let leave = false;
        if (cost > 0n) {
          if (!held.halfTaken && value * BPS >= cost * (BPS + BigInt(P.tp1Bps))) {
            const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              leaving.add(mint);
              held.halfTaken = true;
              held.peakValue = 0n;
              if (launch !== undefined) launch.closed = true;
              continue;
            }
          }
          if (value * BPS >= cost * (BPS + BigInt(P.tpBps))) leave = true;
          const stop = held.halfTaken ? BigInt(P.slAfterTp1Bps) : BigInt(P.slBps);
          if (value * BPS <= cost * (BPS - stop)) leave = true;
          if (held.peakValue * BPS >= cost * (BPS + BigInt(P.trailArmBps)) && value * BPS <= held.peakValue * (BPS - BigInt(P.trailBps))) leave = true;
        }
        if (state.slot - held.openedAt >= P.maxHold) leave = true;
        if (launch !== undefined) {
          if (P.exitOnDevSell && launch.makerSold && !held.makerSoldAtOpen) leave = true;
          if (state.slot - launch.lastSeen >= P.staleSlots) leave = true;
          if (recentFlow(launch, state.slot).net < -BigInt(P.exitFlowLamports)) leave = true;
        }
        if (!leave) continue;
        orders.push(...sellAll(mint, pos.token_amount, k, cap - orders.length));
        leaving.add(mint);
        if (launch !== undefined) launch.closed = true;
      }

      // Look for new launches to buy, and for top-ups on ones already held.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let openCount = state.committedPositionCount();
      for (const launch of watched.values()) {
        if (orders.length >= cap) break;
        if (launch.closed || launch.finished) continue;
        const age = state.slot - launch.createdAt;
        const topUp = launch.buys > 0;
        if (!topUp && age > P.maxAge) {
          launch.closed = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (topUp) {
          if (launch.buys > P.maxAdds) continue;
          if (!state.positions.has(launch.mint) || leaving.has(launch.mint) || buyPending(state, launch.mint)) continue;
        } else if (openCount >= state.hello.caps.max_open_positions) {
          continue;
        }
        const curve = state.curves.get(launch.mint);
        if (curve === undefined || curve.complete) continue;
        if (launch.makerSold && (P.skipDevSold || topUp)) {
          if (!topUp) launch.closed = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (topUp) {
          // A second tranche only once the launch has shown it is not an instant dump.
          if (state.slot - launch.lastBuySlot < P.addDelay) continue;
          if (vq * launch.lastBuyVt * BPS < launch.lastBuyVq * vt * BigInt(10_000 + P.addStepBps)) continue;
          if (recentFlow(launch, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
          const maxTopUp = state.maxBuyLamports(launch.mint);
          const want = BigInt(P.addLamports);
          const amount = want < maxTopUp ? want : maxTopUp;
          if (amount < minBuy || free < amount + tx * 6n) continue;
          const adds = buySome(launch.mint, amount, k, cap - orders.length);
          orders.push(...adds);
          free -= amount + tx * BigInt(adds.length);
          launch.buys += 1;
          launch.spent += amount;
          launch.lastBuyVq = vq;
          launch.lastBuyVt = vt;
          launch.lastBuySlot = state.slot;
          continue;
        }
        // The honesty screen.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        if (launch.makerBought < BigInt(P.minDevBuy) || launch.makerBought > BigInt(P.maxDevBuy)) continue;
        if (launch.trades < P.minTrades || launch.buyers.size < P.minBuyers || launch.buyers.size > P.maxBuyers) continue;
        if (launch.bought > 0n && launch.soldByOthers * BPS > launch.bought * BigInt(P.maxSellRatioBps)) continue;
        if (launch.worstSellBps > BigInt(P.maxBigSellBps)) continue;
        const runup = (vq * launch.startVt * BPS) / (vt * launch.startVq);
        if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) continue;
        const flow = recentFlow(launch, state.slot);
        if (flow.net < BigInt(P.minFlowLamports) || flow.buyers < P.minRecentBuyers) continue;
        const room = stake - launch.spent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(launch.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx * 6n) continue;
        const buys = buySome(launch.mint, amount, k, cap - orders.length);
        orders.push(...buys);
        free -= amount + tx * BigInt(buys.length);
        launch.buys += 1;
        launch.spent += amount;
        launch.lastBuyVq = vq;
        launch.lastBuyVt = vt;
        launch.lastBuySlot = state.slot;
        openCount += 1;
      }
      return orders;
    },
  };
}
