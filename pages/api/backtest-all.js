const { getClient } = require("../../lib/store");
const { fetchYahoo, toSeries } = require("../../lib/fetchYahoo");
const { computeQuantStrategies } = require("../../lib/analyze");

export const config = { maxDuration: 60 };

const MAX_HOLD_DAYS = 60;

// same simplified backtest as /api/backtest.js — duplicated here rather than
// imported to keep this route self-contained. Uses a 3-year lookback instead
// of 5 (vs the single-symbol version) to keep total run time reasonable when
// looping over an entire watchlist of symbols within one request.
function backtestSymbol(dates, o, c, h, l, v) {
  const n = c.length;
  if (n < 260) return null;
  const trades = [];
  let idx = 220;
  while (idx < n - 1) {
    const setups = computeQuantStrategies(dates, o, c, h, l, v, idx);
    if (setups.length) {
      const s = setups[0];
      const entryPrice = c[idx];
      let exitIdx = null, exitPrice = null, exitReason = null;
      const scanEnd = Math.min(n, idx + 1 + MAX_HOLD_DAYS);
      for (let j = idx + 1; j < scanEnd; j++) {
        if (c[j] < s.stop) { exitIdx = j; exitPrice = c[j]; exitReason = "止损"; break; }
        if (c[j] >= s.target) { exitIdx = j; exitPrice = c[j]; exitReason = "目标1"; break; }
      }
      if (exitIdx === null) {
        exitIdx = Math.min(n - 1, idx + MAX_HOLD_DAYS);
        exitPrice = c[exitIdx];
        exitReason = "超时平仓";
      }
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
      });
      idx = exitIdx + 1;
    } else {
      idx += 1;
    }
  }
  return trades;
}

export default async function handler(req, res) {
  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ ok: false, error: "数据库连接失败：" + e.message });
  }
  if (!client) return res.status(200).json({ ok: false, error: "未配置数据库" });

  const listRaw = await client.get("quant:list");
  const symbols = listRaw ? JSON.parse(listRaw) : [];
  if (!symbols.length) return res.status(200).json({ ok: true, symbolsScanned: 0, aggregate: null, perSymbol: [] });

  const perSymbol = [];
  let allTrades = [];

  for (const symbol of symbols) {
    try {
      const dailyResult = await fetchYahoo(symbol, "3y", "1d");
      const s = toSeries(dailyResult);
      if (!s.close || s.close.length < 260) {
        perSymbol.push({ symbol, error: "历史数据不足" });
        continue;
      }
      const trades = backtestSymbol(s.dates, s.open, s.close, s.high, s.low, s.volume);
      if (!trades || trades.length === 0) {
        perSymbol.push({ symbol, trades: [], summary: { count: 0 } });
        continue;
      }
      const wins = trades.filter((t) => t.win).length;
      const winRate = (wins / trades.length) * 100;
      const avgReturn = trades.reduce((a, t) => a + t.returnPct, 0) / trades.length;
      const avgHoldDays = trades.reduce((a, t) => a + t.holdDays, 0) / trades.length;
      const byStrategy = {};
      trades.forEach((t) => {
        if (!byStrategy[t.strategy]) byStrategy[t.strategy] = { count: 0, wins: 0 };
        byStrategy[t.strategy].count += 1;
        if (t.win) byStrategy[t.strategy].wins += 1;
      });
      perSymbol.push({
        symbol,
        trades: trades.slice(-30),
        summary: { count: trades.length, wins, winRate, avgReturn, avgHoldDays },
        byStrategy,
      });
      allTrades = allTrades.concat(trades);
    } catch (e) {
      perSymbol.push({ symbol, error: e.message });
    }
  }

  const totalWins = allTrades.filter((t) => t.win).length;
  const aggregate = allTrades.length
    ? {
        count: allTrades.length,
        wins: totalWins,
        winRate: (totalWins / allTrades.length) * 100,
        avgReturn: allTrades.reduce((a, t) => a + t.returnPct, 0) / allTrades.length,
        avgHoldDays: allTrades.reduce((a, t) => a + t.holdDays, 0) / allTrades.length,
      }
    : null;

  const byStrategyAll = {};
  allTrades.forEach((t) => {
    if (!byStrategyAll[t.strategy]) byStrategyAll[t.strategy] = { count: 0, wins: 0 };
    byStrategyAll[t.strategy].count += 1;
    if (t.win) byStrategyAll[t.strategy].wins += 1;
  });

  return res.status(200).json({ ok: true, symbolsScanned: symbols.length, aggregate, byStrategyAll, perSymbol });
}
