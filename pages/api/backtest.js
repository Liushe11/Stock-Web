const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { computeQuantStrategies, sma, isSevereBreakdownBar } = require("../../lib/analyze");

export const config = { maxDuration: 60 };

const MAX_HOLD_DAYS = 60; // applies only to strategies WITHOUT a trailing MA stop (VCP, platform breakout, cup&handle, W底, checklist) — these have real measured/gap targets that should resolve in reasonable time. 均线反转上穿 (skipRRGate) has no cap: the whole point is riding the trend until the anchor MA breaks, however long that takes.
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

// Day-by-day simulation — mirrors how the live engine (scan.js) actually
// works, for two reasons you pointed out:
//
// 1) MULTIPLE INDEPENDENT POSITIONS PER SYMBOL. The old version used a
//    single shared "cursor" per symbol: once ANY strategy opened a trade, no
//    OTHER strategy's signal on that same symbol was even evaluated until
//    that one trade closed — which could be months later for a strong trend
//    riding on a trailing stop. Live trading was never actually built that
//    way (scan.js tracks one open campaign PER (symbol, strategy) pair, not
//    per symbol), so the backtest was diverging from what actually happens
//    live and silently swallowing real opportunities. Now: one open position
//    per (symbol, strategy) — a bottom-reversal position and a VCP breakout
//    on the same symbol can be open at the same time, each managed on its
//    own, exactly like live.
//
// 2) PARTIAL EXITS ARE SIMULATED, not collapsed into "one full exit at
//    whichever of stop/target comes first". For 均线反转上穿 (skipRRGate),
//    hitting target1 (+20%) now actually sells half and lets the other half
//    keep riding the trailing MA stop — same as live — instead of closing
//    the whole position at target1 and understating what the remainder
//    would have gone on to make.
function backtestSymbol(dates, o, c, h, l, v, strategyFilter) {
  const n = c.length;
  if (n < 260) return null;
  const maCache = { 20: sma(c, 20), 50: sma(c, 50), 200: sma(c, 200) };
  const avgVol20Series = rollingAvg(v, 20);
  const trades = [];
  const open = {}; // strategy name -> position, at most one open position per (symbol, strategy) since backtestSymbol is already scoped to a single symbol

  function closePosition(pos, exitIdx, exitPrice, exitReason, stillOpen) {
    pos.legs.push({ idx: exitIdx, price: exitPrice, shares: pos.sharesRemaining, type: "final" });
    const totalCost = pos.entryPrice * pos.shares;
    const proceeds = pos.legs.reduce((a, leg) => a + leg.price * leg.shares, 0);
    const pnlDollar = proceeds - totalCost;
    trades.push({
      strategy: pos.strategy,
      bucket: pos.bucket,
      entryDate: dates[pos.entryIdx].slice(0, 10),
      entryPrice: pos.entryPrice,
      exitDate: dates[exitIdx].slice(0, 10),
      exitPrice,
      exitReason,
      stillOpen: !!stillOpen,
      partialExits: pos.legs.length - 1, // 0 = 一次性全部平仓；1+ = 中途有减仓（比如目标1减半仓）
      returnPct: (pnlDollar / totalCost) * 100,
      holdDays: exitIdx - pos.entryIdx,
      win: pnlDollar > 0,
      shares: pos.shares,
      pnlDollar,
      bothMAFired: !!pos.bothMAFired,
      secondaryMAStrategy: pos.secondaryMAStrategy || null,
      confluenceWith: pos.confluenceWith || [],
    });
  }

  for (let idx = 220; idx < n; idx++) {
    const price = c[idx];

    // ---- 1) 先管理所有已经开着的仓位——同一支票、同一个策略也可能同时有
    // 好几笔（每次触发都是在不同的价格结构上，各自是独立的一笔，不因为
    // 已经有一笔同策略仓位在持仓就不管后面新开的），所以每个策略名下存的
    // 是一个数组，不是单个仓位 ----
    for (const stratName of Object.keys(open)) {
      const list = open[stratName];
      for (let pIdx = list.length - 1; pIdx >= 0; pIdx--) {
        const pos = list[pIdx];
        let exitAll = false, exitReason = null;

        if (pos.trailSeries) {
          // 均线反转上穿：止损是每天重算的锚点均线，跌破当天不立即离场，
          // 连续两天收盘都跌破才确认；除非当天是放量大阴线，直接当天离场
          const level = pos.trailSeries[idx];
          if (level !== null && price < level) {
            const severe = isSevereBreakdownBar(o[idx], c[idx], v[idx], avgVol20Series[idx]);
            if (severe || pos.pendingBreakSince !== null) {
              exitAll = true;
              exitReason = severe ? "大阴线放量急跌（当天止损）" : `连续两日收盘跌破MA${pos.trailAnchorPeriod}`;
            } else {
              pos.pendingBreakSince = idx;
            }
          } else {
            pos.pendingBreakSince = null;
          }
        } else if (pos.stop !== null && price < pos.stop) {
          exitAll = true; exitReason = "止损";
        }

        if (!exitAll && !pos.target1Hit && pos.target && price >= pos.target) {
          if (pos.skipRRGate) {
            // 目标1只是部分止盈的检查点（不管止损是均线动态的还是固定的）：
            // 减半仓，剩下一半继续持有，不整笔平仓
            const sellShares = Math.max(1, Math.floor(pos.sharesRemaining / 2));
            pos.legs.push({ idx, price, shares: sellShares, type: "target1_partial" });
            pos.sharesRemaining -= sellShares;
            pos.target1Hit = true;
            if (pos.stopAfterTarget1) {
              // W底反转/圆弧底反转专属：减仓之后止损从原来那个远在底部的
              // 固定止损，抬到颈线与目标1的中间点——不是直接顶到目标1本身
              // （怕正常回调假跌破就被踢出局），也不再是那个可能已经涨了
              // 几倍都追不上的原始止损
              pos.stop = pos.stopAfterTarget1;
            }
          } else {
            exitAll = true; exitReason = "目标1";
          }
        }

        // 真正的60个交易日超时——只对没有跟踪止损/没有RR门槛豁免的形态类策略
        // 生效（VCP/平台突破/杯柄）；均线反转上穿、W底反转、圆弧底反转都是
        // "持有到止损位被跌破为止"，没有人为的持有期上限
        if (!exitAll && !pos.skipRRGate && idx - pos.entryIdx >= MAX_HOLD_DAYS) {
          exitAll = true; exitReason = "超时平仓";
        }

        if (exitAll) {
          closePosition(pos, idx, price, exitReason, false);
          list.splice(pIdx, 1);
        }
      }
      if (list.length === 0) delete open[stratName];
    }

    // ---- 2) 检查今天有没有新信号——同一策略即使已经有仓位在持仓，新触发
    // 的也照样开自己的一笔（每次触发的价格结构都不一样，各自独立）；不同
    // 策略之间本来就互不影响 ----
    let setups = computeQuantStrategies(dates, o, c, h, l, v, idx);
    if (strategyFilter) setups = setups.filter((s) => s.strategy === strategyFilter);
    for (const s of setups) {
      const shares = Math.floor(ENTRY_SIZE_USD / price) || 0;
      if (shares <= 0) continue;
      if (!open[s.strategy]) open[s.strategy] = [];
      open[s.strategy].push({
        strategy: s.strategy,
        bucket: s.bucket,
        entryIdx: idx,
        entryPrice: price,
        shares,
        sharesRemaining: shares,
        stop: s.stop,
        target: s.target,
        stopAfterTarget1: s.stopAfterTarget1 || null,
        skipRRGate: !!s.skipRRGate,
        trailAnchorPeriod: s.trailAnchorPeriod,
        trailSeries: s.skipRRGate && maCache[s.trailAnchorPeriod] ? maCache[s.trailAnchorPeriod] : null,
        pendingBreakSince: null,
        target1Hit: false,
        legs: [],
        bothMAFired: !!s.bothMAFired,
        secondaryMAStrategy: s.secondaryMAStrategy || null,
        confluenceWith: s.confluenceWith || [],
      });
    }
  }

  // ---- 扫到数据结尾还开着的仓位——不是超时，是这笔到"今天"为止还有效，
  // 只是数据到这就没了，标注清楚，不计入胜负统计 ----
  for (const stratName of Object.keys(open)) {
    for (const pos of open[stratName]) {
      closePosition(pos, n - 1, c[n - 1], "仍持仓（数据截至今日，尚未分出胜负）", true);
    }
  }

  trades.sort((a, b) => (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0));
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
    //
    // 这里额外把stillOpen那部分的浮盈浮亏单独加总出来（openPositionsUnrealizedPnlDollar）
    // ——均线反转上穿/W底反转/圆弧底反转都没有60天持有期上限了，很容易出现
    // 大量仓位一直挂着不平仓，它们的浮盈完全不会算进totalPnlDollar。如果
    // 只看totalPnlDollar，两次跑同一个候选池可能因为"这次多了几笔还没解决
    // 的浮盈仓位"而看起来差很多，容易被误以为是策略逻辑变差了——加上这个
    // 字段之后，"总数字掉了"和"钱去哪了（还在浮盈里，没消失）"能分清楚。
    const resolvedTrades = trades.filter((t) => !t.stillOpen);
    const openTrades = trades.filter((t) => t.stillOpen);
    const openPositionsCount = openTrades.length;
    const openPositionsUnrealizedPnlDollar = openTrades.reduce((a, t) => a + t.pnlDollar, 0);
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
        openPositionsUnrealizedPnlDollar,
        wins,
        winRate,
        avgReturn,
        avgHoldDays,
        avgWin,
        avgLoss,
        startingCapital: STARTING_CAPITAL,
        totalPnlDollar,
        totalPnlDollarIncludingOpen: totalPnlDollar + openPositionsUnrealizedPnlDollar,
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
