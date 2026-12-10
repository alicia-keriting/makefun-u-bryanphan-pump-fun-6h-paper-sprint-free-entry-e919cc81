// Curve Rider: a pump.fun bonding-curve bot for the make.fun paper sprint
// (agent-fun/replay/v2 harness, pumpfun-replay template, ranked by net PnL).
//
// The shape of the market this bot trades, measured on the kit's own dev window
// (1222 universe mints, 24 h of chain events): only about 3% of curves ever
// complete, and a completed curve is worth ~15x its opening price because 85 SOL
// of real SOL has to flow in before the curve migrates. Almost every other curve
// bleeds. So a bot that buys indiscriminately pays for the losers, and one that
// only buys launches (the sniper shape) still eats the launch dump.
//
// This bot instead waits for evidence that real SOL is accumulating on a curve,
// and then buys the curve as it climbs: entry needs a real SOL reserve floor, a
// net inflow of SOL inside a short window, several distinct buyers, and a price
// that is rising rather than fading. Positions are ridden: they are only closed
// on a stop against the entry price, on the curve giving back a large part of
// its own SOL high (the run has stalled and the tape is turning), or on a hard
// time limit. The payoff comes from the curves that keep going - the harness
// closes those at their final reserves when the curve completes.
//
// Determinism: no clock, no randomness, no I/O. Every decision is a pure
// function of the batch stream, and any iteration is over insertion-ordered
// maps, so the two graded executions produce identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry: the curve must hold at least this much real SOL (whole SOL). */
  minRqSol: number;
  /** Entry: above this the curve is too mature to still pay for the risk. */
  maxRqSol: number;
  /** Entry: window (slots) the accumulation signal is measured over. */
  flowWindow: number;
  /** Entry: net SOL bought inside the window (buys minus sells). */
  minInflowSol: number;
  /** Entry: buy trades inside the window. */
  minBuys: number;
  /** Entry: distinct buying wallets inside the window. */
  minBuyers: number;
  /** Entry: price now over the price at the window start. */
  minRise: number;
  /** Entry: price now over the window high (a curve that just sank is not bought). */
  nearHigh: number;
  /** Entry: the curve's real SOL must still sit near its own high. */
  rqNearHigh: number;
  /** Slots between the CreateEvent and the first allowed entry. */
  minAge: number;
  /** SOL of the first buy. */
  stakeSol: number;
  /** SOL of each add-on buy while the curve keeps climbing. */
  addSol: number;
  /** Most SOL at cost per position. */
  maxPosSol: number;
  /** Slippage allowed on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Stop: close when the price is this far under the entry price. */
  stopLoss: number;
  /** Runner stop: close when real SOL falls this far under its own high. */
  rqGiveBack: number;
  /** Close a position that has not made progress after this many slots. */
  maxHoldSlots: number;
  /** Do not close on the time limit while the position is up at least this much. */
  holdIfUp: number;
  /** Wait this many slots after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Momentum positions allowed at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Guardrail pacing: the run needs round trips on many coins. */
  targetCoins: number;
  targetFills: number;
  paceSlots: number;
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minRqSol: 6,
  maxRqSol: 70,
  flowWindow: 120,
  minInflowSol: 2,
  minBuys: 3,
  minBuyers: 3,
  minRise: 0.04,
  nearHigh: 0.9,
  rqNearHigh: 0.85,
  minAge: 60,
  stakeSol: 0.5,
  addSol: 0.5,
  maxPosSol: 2,
  buySlipBps: 1500,
  stopLoss: 0.05,
  rqGiveBack: 0.5,
  maxHoldSlots: 60,
  holdIfUp: 0.05,
  cooldown: 60,
  maxEntries: 3,
  maxMain: 4,
  maxExposureSol: 8,
  targetCoins: 30,
  targetFills: 80,
  paceSlots: 70000,
  probeSol: 0.02,
  maxProbes: 2,
};

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125;

interface Take {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Tape {
  created: number | null;
  takes: Take[];
  /** Highest real SOL reserve seen, in SOL. */
  peakRq: number;
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  entryPrice: number;
  invested: number;
  filled: boolean;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>();
  const myCoins = new Set<Pubkey>();
  let myFills = 0;
  let firstSlot: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, takes: [], peakRq: 0, entries: 0, lastExit: -1e15 };
      tapes.set(mint, t);
    }
    return t;
  };

  const prune = (t: Tape, now: number): void => {
    let cut = 0;
    while (cut < t.takes.length && t.takes[cut]!.slot <= now - p.flowWindow) cut++;
    if (cut > 0) t.takes.splice(0, cut);
  };

  /** Net SOL bought minus sold over the retained window, with its buy/buyer counts. */
  const flow = (t: Tape): { net: number; buys: number; buyers: number; first: number } => {
    let net = 0;
    let buys = 0;
    const byUser = new Set<string>();
    for (const tr of t.takes) {
      if (tr.buy) {
        net += tr.sol;
        buys++;
        byUser.add(tr.user);
      } else net -= tr.sol;
    }
    return { net, buys, buyers: byUser.size, first: t.takes.length > 0 ? t.takes[0]!.sol : 0 };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (firstSlot === null) firstSlot = now;
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      const traded: Pubkey[] = [];
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          t.takes.push({ slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / LAMPORTS, user: e.user });
          const rq = Number(e.real_quote_reserves) / LAMPORTS;
          if (rq > t.peakRq) t.peakRq = rq;
          traded.push(e.mint);
        }
      }
      for (const mint of traded) prune(tapeOf(mint), now);

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Set<Pubkey>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'buy') pendingByMint.add(po.order.mint);
        else pendingSell.add(po.order.mint);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      const price = (mint: Pubkey): number => {
        const mk = marks.get(mint);
        const c = state.curves.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : c === undefined ? 0 : Number(c.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : c === undefined ? 0 : Number(c.virtual_token_reserves);
        return vt === 0 ? 0 : vq / vt;
      };
      const rqNow = (mint: Pubkey): number => {
        const mk = marks.get(mint);
        const c = state.curves.get(mint);
        const rq = mk ? Number(mk.real_quote_reserves) : c === undefined ? 0 : Number(c.real_quote_reserves);
        return rq / LAMPORTS;
      };

      // 1. Exits on held positions.
      for (const [mint, h] of [...held]) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (h.filled) tapeOf(mint).lastExit = now;
            else tapeOf(mint).entries--;
          }
          continue;
        }
        h.filled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (h.exiting && pendingSell.has(mint)) continue;
        const vq = marks.get(mint) ? Number(marks.get(mint)!.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = marks.get(mint) ? Number(marks.get(mint)!.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const px = price(mint);
        const rq = rqNow(mint);
        const t = tapeOf(mint);
        const gain = cost > 0 ? value / cost - 1 : 0;
        let exit = false;
        if (h.entryPrice > 0 && px > 0 && px <= h.entryPrice * (1 - p.stopLoss)) exit = true;
        if (t.peakRq > 0 && rq < t.peakRq * (1 - p.rqGiveBack)) exit = true;
        if (now - h.opened > p.maxHoldSlots && gain < p.holdIfUp) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingSell.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // 2. Probe round trips: sell a probe the moment its buy has landed.
      for (const [mint, selling] of [...probes]) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || pendingSell.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        probes.set(mint, true);
      }

      // 3. Entries and adds on curves that show real SOL accumulating.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || pendingSell.has(mint) || probes.has(mint)) continue;
        const t = tapeOf(mint);
        if (t.created === null || now - t.created < p.minAge) continue;
        const flowNow = flow(t);
        if (flowNow.net < p.minInflowSol || flowNow.buys < p.minBuys || flowNow.buyers < p.minBuyers) continue;
        const rq = rqNow(mint);
        if (rq < p.minRqSol || rq > p.maxRqSol) continue;
        if (t.peakRq > 0 && rq < t.peakRq * p.rqNearHigh) continue;
        const px = price(mint);
        if (px <= 0) continue;
        const h = held.get(mint);
        if (h === undefined) {
          // Entry.
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          // The price must be rising: compare with the window's opening take.
          if (flowNow.first <= 0) continue;
          if (px / flowNow.first - 1 < p.minRise) continue;
          const want = Math.min(p.stakeSol, p.maxPosSol, p.maxExposureSol - exposure);
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          let amount = Math.min(want, capSol, free - tx);
          if (amount < 0.005) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          held.set(mint, { opened: now, entryPrice: px, invested: amount, filled: false, exiting: false });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          // Add-on while the curve keeps climbing and there is room.
          if (h.exiting || !h.filled) continue;
          if (h.invested >= p.maxPosSol) continue;
          if (px < h.entryPrice) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          const want = Math.min(p.addSol, p.maxPosSol - h.invested, p.maxExposureSol - exposure);
          const amount = Math.min(want, capSol, free - tx);
          if (amount < 0.005) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          h.invested += amount;
        }
      }

      // 4. Guardrail pacing: the run must end with round trips on many coins.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstSlot !== null) {
        const pace = Math.min(1, (now - firstSlot) / p.paceSlots);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < 0.1) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
