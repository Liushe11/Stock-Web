const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { computeQuantStrategies, sma, isSevereBreakdownBar } = require("../../lib/analyze");

export const config = { maxDuration: 60 };

const MAX_HOLD_DAYS = 60; // applies only to strategies with a real measured/gap target (VCP, platform breakout, cup&handle, W底, checklist) — if neither target nor stop is hit within this many trading days, force-close and tag "超时平仓"
const ENTRY_SIZE_USD = 1000; // matches the live quant engine's $1000 entry size, so backtest $ figures stay directly comparable
const STARTING_CAPITAL = 10000;

function rollingAvg(arr, period) {
  const out = new Array(arr.length).fill(null);
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - period + 1);
    let sum = 0, count = 0;
    for (let k = start; k <= i; k++) { sum += arr[k]; count++; }
    out[i] = count > 0 ? sum / count : null;
  }
  return out;
}

// Simplified backtest: replays the exact same entry detector used live
// (computeQuantStrategies) day by day. Each simulated trade closes fully and
// cleanly at whichever comes first — stop hit (loss) or target1 hit (win) —
// rather than trying to replicate the live partial-exit machinery. This
// trades some realism for a clean, unambiguous win/loss count.
//
// EXCEPTION for strategies flagged skipRRGate (均线反转上穿 A1/A2): these
// don't have a real "stop" — the stop IS the anchor MA (s.trailAnchorPeriod),
// recomputed day by day, with the same "breach one day -> confirm the next
// day, unless it's a severe breakdown bar -> exit same day" rule used live
// (see evaluateMAStop-equivalent logic below). They also have NO artificial
// hold-period cap: the entire point of this strategy is "ride the trend
// until the anchor MA breaks" — capping it at 60 trading days would
// prematurely chop off a trend that's still working and corrupt the win-rate
// numbers exactly the way it did for INTC's 2026-04-01 trade (that "+174.25%
// 超时平仓" wasn't really a timeout at all — see below).
//
// ANOTHER FIX: a trade opened near the END of the available price history
// (e.g. within the last ~60 trading days) will run out of future bars to
// check before it can resolve. The old code lumped this together with a
// genuine 60-day timeout and called both "超时平仓" — but "ran out of data
// because today is today" is NOT the same thing as "held 60 days and neither
// stop nor target fired". These are now tagged separately (stillOpen: true,
// exitReason "仍持仓（数据截至今日，尚未分出胜负）") and excluded from the
// win/loss statistics in the handler below, since an unresolved position's
// current paper P&L isn't a settled win or loss.
function backtestSymbol(dates, o, c, h, l, v, strategyFilter) {
  const n = c.length;
  if (n < 260) return null;
  const trades = [];
  const maCache = { 20: sma(c, 20), 50: sma(c, 50), 200: sma(c, 200) };
  const avgVol20Series = rollingAvg(v, 20);
  let idx = 220; // needs enough history for the longest-lookback strategy (长期三角收敛突破)
  while (idx < n - 1) {
    let setups = computeQuantStrategies(dates, o, c, h, l, v, idx);
    if (strategyFilter) setups = setups.filter((s) => s.strategy === strategyFilter);
    if (setups.length) {
      const s = setups[0];
      const entryPrice = c[idx];
      let exitIdx = null, exitPrice = null, exitReason = null;
      const trailSeries = s.skipRRGate && maCache[s.trailAnchorPeriod] ? maCache[s.trailAnchorPeriod] : null;
      const scanEnd = trailSeries ? n : Math.min(n, idx + 1 + MAX_HOLD_DAYS); // 无持有期上限：纯趋势跟随策略扫到数据结尾为止
      let pendingBreakSince = null; // 跌破锚点均线的"待确认"标记，和scan.js的pendingStop是同一套规则
      for (let j = idx + 1; j < scanEnd; j++) {
        if (trailSeries) {
          const level = trailSeries[j];
          if (level !== null && c[j] < level) {
            const severe = isSevereBreakdownBar(o[j], c[j], v[j], avgVol20Series[j]);
            if (severe || pendingBreakSince !== null) {
              exitIdx = j; exitPrice = c[j];
              exitReason = severe ? "大阴线放量急跌（当天止损，不等确认）" : `连续两日收盘跌破MA${s.trailAnchorPeriod}（确认离场）`;
              break;
            }
            pendingBreakSince = j; // 第一天跌破，先标记，不出场，等明天确认
          } else {
            pendingBreakSince = null; // 收回到线上方了，解除标记
          }
        } else if (c[j] < s.stop) {
          exitIdx = j; exitPrice = c[j]; exitReason = "止损"; break;
        }
        if (s.target && c[j] >= s.target) {
          exitIdx = j; exitPrice = c[j];
          exitReason = trailSeries ? "目标1（+20%，简化模型按全部平仓处理；实盘是减半仓，剩余继续跟踪止损锚点）" : "目标1";
          break;
        }
      }
      let stillOpen = false;
      if (exitIdx === null) {
        if (trailSeries) {
          // 没有持有期上限的策略，扫到数据结尾都没有触发止损/目标——不是超时，
          // 是这笔模拟持仓到"今天"为止还有效，只是数据到这就没了
          exitIdx = n - 1;
          exitPrice = c[exitIdx];
          exitReason = "仍持仓（数据截至今日，尚未分出胜负）";
          stillOpen = true;
        } else {
          const genuineTimeout = idx + MAX_HOLD_DAYS < n; // 真的撑满60个交易日了，不是数据不够
          exitIdx = Math.min(n - 1, idx + MAX_HOLD_DAYS);
          exitPrice = c[exitIdx];
          exitReason = genuineTimeout ? "超时平仓" : "仍持仓（数据截至今日，尚未分出胜负）";
          stillOpen = !genuineTimeout;
        }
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
        stillOpen,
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

    // 仍未分出胜负的持仓（stillOpen）不计入胜率/收益统计——它现在的浮盈浮亏
    // 不是一笔已经结束的交易，混进胜率里会失真。展示层面（trades.slice(-30)）
    // 仍然会看到它，标注着"仍持仓"，但汇总数字只算已经真正分出胜负的交易。
    const resolvedTrades = trades.filter((t) => !t.stillOpen);
    const openPositionsCount = trades.length - resolvedTrades.length;
    const wins = resolvedTrades.filter((t) => t.win).length;
    const winRate = resolvedTrades.length ? (wins / resolvedTrades.length) * 100 : 0;
    const avgReturn = resolvedTrades.length ? resolvedTrades.reduce((a, t) => a + t.returnPct, 0) / resolvedTrades.length : 0;
    const avgHoldDays = resolvedTrades.length ? resolvedTrades.reduce((a, t) => a + t.holdDays, 0) / resolvedTrades.length : 0;
    const avgWin = resolvedTrades.filter((t) => t.win).reduce((a, t) => a + t.returnPct, 0) / (wins || 1);
    const losses = resolvedTrades.length - wins;
    const avgLoss = resolvedTrades.filter((t) => !t.win).reduce((a, t) => a + t.returnPct, 0) / (losses || 1);
    const totalPnlDollar = resolvedTrades.reduce((a, t) => a + t.pnlDollar, 0);
    const avgWinDollar = resolvedTrades.filter((t) => t.win).reduce((a, t) => a + t.pnlDollar, 0) / (wins || 1);
    const avgLossDollar = resolvedTrades.filter((t) => !t.win).reduce((a, t) => a + t.pnlDollar, 0) / (losses || 1);

    const byStrategy = {};
    resolvedTrades.forEach((t) => {
      if (!byStrategy[t.strategy]) byStrategy[t.strategy] = { count: 0, wins: 0 };
      byStrategy[t.strategy].count += 1;
      if (t.win) byStrategy[t.strategy].wins += 1;
    });

    return res.status(200).json({
      ok: true,
      symbol,
      trades: trades.slice(-30), // most recent 30 for display (includes any stillOpen ones, clearly labeled); summary stats use only resolved trades
      summary: {
        count: resolvedTrades.length,
        openPositions: openPositionsCount,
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
