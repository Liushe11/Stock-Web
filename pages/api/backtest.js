const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { computeQuantStrategies, sma } = require("../../lib/analyze");

export const config = { maxDuration: 60 };

const MAX_HOLD_DAYS = 60; // if neither target nor stop is hit within this many trading days, close the simulated trade at whatever the price is then (counted as a win/loss by sign, tagged "timeout")
const ENTRY_SIZE_USD = 1000; // matches the live quant engine's $1000 entry size, so backtest $ figures stay directly comparable
const STARTING_CAPITAL = 10000;

// Simplified backtest: replays the exact same entry detector used live
// (computeQuantStrategies) day by day. Each simulated trade closes fully and
// cleanly at whichever comes first — stop hit (loss) or target1 hit (win) —
// rather than trying to replicate the live partial-exit/trailing-stop
// machinery. This trades some realism for a clean, unambiguous win/loss
// count, which is what "what's my win rate" actually needs.
//
// EXCEPTION: strategies flagged noTarget (均线反转上穿 A1/A2) don't have a
// target at all — comparing c[j] >= s.target with a null target would
// silently coerce to c[j] >= 0 and "win" on the very next bar. For these,
// simulate the real exit rule instead: recompute the actual anchor MA
// (s.trailAnchorPeriod) for each future day and exit the day price closes
// below THAT day's MA value — not a value frozen at entry. This still
// doesn't replicate live's day-1-vs-later dynamicStop nuance, but it's a much
// closer approximation than "no target = instant win" would have been.
function backtestSymbol(dates, o, c, h, l, v, strategyFilter) {
  const n = c.length;
  if (n < 260) return null;
  const trades = [];
  const maCache = { 20: sma(c, 20), 50: sma(c, 50), 200: sma(c, 200) };
  let idx = 220; // needs enough history for the longest-lookback strategy (长期三角收敛突破)
  while (idx < n - 1) {
    let setups = computeQuantStrategies(dates, o, c, h, l, v, idx);
    if (strategyFilter) setups = setups.filter((s) => s.strategy === strategyFilter);
    if (setups.length) {
      const s = setups[0];
      const entryPrice = c[idx];
      let exitIdx = null, exitPrice = null, exitReason = null;
      const scanEnd = Math.min(n, idx + 1 + MAX_HOLD_DAYS);
      const trailSeries = s.noTarget && maCache[s.trailAnchorPeriod] ? maCache[s.trailAnchorPeriod] : null;
      for (let j = idx + 1; j < scanEnd; j++) {
        if (trailSeries) {
          // 无目标价的纯趋势跟随策略：止损用当天(j)的锚点均线实际值判断，不是入场那天冻结的价位
          if (trailSeries[j] !== null && c[j] < trailSeries[j]) { exitIdx = j; exitPrice = c[j]; exitReason = `跌破MA${s.trailAnchorPeriod}`; break; }
        } else {
          if (c[j] < s.stop) { exitIdx = j; exitPrice = c[j]; exitReason = "止损"; break; }
          if (c[j] >= s.target) { exitIdx = j; exitPrice = c[j]; exitReason = "目标1"; break; }
        }
      }
      if (exitIdx === null) {
        exitIdx = Math.min(n - 1, idx + MAX_HOLD_DAYS);
        exitPrice = c[exitIdx];
        exitReason = "超时平仓";
      }
      const shares = Math.floor(ENTRY_SIZE_USD / entryPrice) || 0;
      const pnlDollar = (exitPrice - entryPrice) * shares;
      trades.push({
        strategy: s.strategy,
        bucket: s.bucket,
        entryDate: dates[idx].slice(0, 10),
        entryPrice,
        exitDate: dates[exitIdx].slice(0, 10),
        exitPrice,
        exitReason,
        returnPct: ((exitPrice - entryPrice) / entryPrice) * 100,
        holdDays: exitIdx - idx,
        win: exitPrice > entryPrice,
        shares,
        pnlDollar,
      });
      idx = exitIdx + 1; // no overlapping trades on the same symbol, matching live behavior
    } else {
      idx += 1;
    }
  }
  return trades;
}

export default async function handler(req, res) {
  const symbol = (req.query.symbol || "").toString().trim().toUpperCase();
  if (!symbol) return res.status(400).json({ error: "请提供股票代码，例如 ?symbol=AAPL" });
  const yearsParam = ["1", "2", "3", "5"].includes((req.query.years || "").toString()) ? req.query.years.toString() : "5";
  const range = yearsParam + "y";
  const strategyFilter = req.query.strategy && req.query.strategy !== "all" ? req.query.strategy.toString() : null;

  try {
    const dailyResult = await fetchYahoo(symbol, range, "1d");
    const s = toSeries(dailyResult);
    if (!s.close || s.close.length < 260) {
      return res.status(200).json({ ok: false, error: "历史数据不足（需要至少1年以上），无法回测" });
    }
    const trades = backtestSymbol(s.dates, s.open, s.close, s.high, s.low, s.volume, strategyFilter);
    if (!trades || trades.length === 0) {
      return res.status(200).json({ ok: true, symbol, trades: [], summary: { count: 0 } });
    }
    const wins = trades.filter((t) => t.win).length;
    const winRate = (wins / trades.length) * 100;
    const avgReturn = trades.reduce((a, t) => a + t.returnPct, 0) / trades.length;
    const avgHoldDays = trades.reduce((a, t) => a + t.holdDays, 0) / trades.length;
    const avgWin = trades.filter((t) => t.win).reduce((a, t) => a + t.returnPct, 0) / (wins || 1);
    const losses = trades.length - wins;
    const avgLoss = trades.filter((t) => !t.win).reduce((a, t) => a + t.returnPct, 0) / (losses || 1);
    const totalPnlDollar = trades.reduce((a, t) => a + t.pnlDollar, 0);
    const avgWinDollar = trades.filter((t) => t.win).reduce((a, t) => a + t.pnlDollar, 0) / (wins || 1);
    const avgLossDollar = trades.filter((t) => !t.win).reduce((a, t) => a + t.pnlDollar, 0) / (losses || 1);

    const byStrategy = {};
    trades.forEach((t) => {
      if (!byStrategy[t.strategy]) byStrategy[t.strategy] = { count: 0, wins: 0 };
      byStrategy[t.strategy].count += 1;
      if (t.win) byStrategy[t.strategy].wins += 1;
    });

    return res.status(200).json({
      ok: true,
      symbol,
      trades: trades.slice(-30), // most recent 30 for display; summary stats use the full set
      summary: {
        count: trades.length,
        wins,
        winRate,
        avgReturn,
        avgHoldDays,
        avgWin,
        avgLoss,
        startingCapital: STARTING_CAPITAL,
        totalPnlDollar,
        endingCapital: STARTING_CAPITAL + totalPnlDollar,
        avgWinDollar,
        avgLossDollar,
      },
      byStrategy,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.message || "回测失败" });
  }
}
