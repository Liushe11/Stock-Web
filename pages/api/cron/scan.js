const { getClient } = require("../../../lib/store");
const { fetchYahoo, toSeries } = require("../../../lib/fetchYahoo");
const { analyzeStock, sma, computeQuantStrategies, isSevereBreakdownBar } = require("../../../lib/analyze");

export const config = { maxDuration: 60 };

const QUANT_DEFAULT_CAPITAL = 10000;

// ---------- simulated quant trading engine: scans quant:list using the full
// 6-strategy taxonomy (VCP / cup-with-handle / pullback-continuation for
// uptrends; double-bottom / bottom-reversal-checklist / spring for downtrend
// reversals), sizes each entry by RISK not by a flat %, and manages existing
// open campaigns daily per the exit plan: first target -> sell half, +20%
// gain from entry -> sell half of what's left, close below MA20 (after first
// target taken) or below the planned stop -> exit all. ----------
// bump this whenever strategy logic changes meaningfully (new gate, new
// strategy, changed thresholds) — every campaign records the version that
// was active when it opened, so win rate can be compared version-to-version
// even though individual swing trades take days/weeks to resolve and old and
// new campaigns are inevitably open side by side.
const STRATEGY_VERSION = "v28-2026-09-15-guardrails-cash-reserve-ma-slope-bucket-fix";

const RISK_PCT_PER_TRADE = 0.01; // kept for reference, no longer used for sizing
const MAX_POSITION_PCT = 0.25; // kept for reference, no longer used for sizing
const ENTRY_SIZE_USD = 1000; // fixed dollar size per entry — a $1000 entry means a half-position exit lands at ~$500, which is the cleaner mental model you wanted (was $500 entry / $500 "half" exit, which was really a full exit in disguise)
const MIN_HOLD_DAYS_FOR_PROFIT_EXIT = 1; // profit-taking (target / +20% / MA20 trail) can't fire the same calendar day a position was opened — only the hard stop can act same-day. This is what keeps this a swing system instead of turning into day-trading.

// simulated orders are market orders, and market orders only fill during
// regular trading hours — don't let the engine open/manage positions outside
// 9:30am-4:00pm ET on weekdays, even though the scan itself may run any time.
function isMarketOpenNowET() {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });
  const parts = fmt.formatToParts(new Date());
  const weekday = parts.find((p) => p.type === "weekday").value;
  const hour = parseInt(parts.find((p) => p.type === "hour").value, 10);
  const minute = parseInt(parts.find((p) => p.type === "minute").value, 10);
  if (weekday === "Sat" || weekday === "Sun") return false;
  const minutesSinceMidnight = hour * 60 + minute;
  return minutesSinceMidnight >= 9 * 60 + 30 && minutesSinceMidnight < 16 * 60;
}

// ---------- MA跌破止损：跌破当天先别急着卖，等第二天确认（除非严重走坏）----------
// 之前跌破锚点均线的当天立刻清仓，容易被单日插针骗出局。现在改成：
//   第一天跌破 -> 不动作，只在campaign上标记"待确认"（pendingStop），继续持有
//   第二天还在跌破线下方 -> 确认，清仓
//   任何一天价格收回到线上方 -> 解除标记，警报解除
//   例外：跌破当天如果是放量大阴线（isSevereBreakdownBar），说明趋势可能已经
//     彻底破坏，不等确认，当天直接清仓
// 这个规则同时用于两处：①均线反转上穿从开仓第一天就在盯的动态止损，
// ②任何策略止盈过一次之后，剩余仓位跟随均线的移动止损。
function evaluateMAStop(openCampaign, trailPeriod, trailLevel, price, todayBar, avgVol20) {
  if (trailLevel === null || trailLevel === undefined || price >= trailLevel) {
    return { breached: false };
  }
  const severe = isSevereBreakdownBar(todayBar.open, todayBar.close, todayBar.volume, avgVol20);
  if (severe) {
    return { breached: true, exitNow: true, reason: `跌破MA${trailPeriod}（$${trailLevel.toFixed(2)}）当天是放量大阴线，判定严重走坏，不等确认直接止损` };
  }
  const alreadyPending = openCampaign.pendingStop && openCampaign.pendingStop.period === trailPeriod;
  if (alreadyPending) {
    return { breached: true, exitNow: true, reason: `连续两个交易日收盘跌破MA${trailPeriod}（当前$${trailLevel.toFixed(2)}），确认离场` };
  }
  return { breached: true, exitNow: false, pendingLevel: trailLevel };
}

async function runQuantEngine(client) {
  if (!isMarketOpenNowET()) {
    return { skipped: true, reason: "当前不在美股交易时段（美东9:30-16:00，工作日），跳过本次量化扫描", executed: [] };
  }

  // market regime check — swing setups don't exist in a vacuum. In a weak/
  // downtrending market, even a textbook pattern is fighting the tape, so
  // only relative-strength ("uptrend"-bucket) setups are allowed through;
  // counter-trend reversal buys are paused until the market itself stabilizes.
  let marketRegime = "unknown";
  try {
    const spyResult = await fetchYahoo("SPY", "6mo", "1d");
    const spySeries = toSeries(spyResult);
    if (spySeries.close && spySeries.close.length >= 50) {
      const spyC = spySeries.close;
      const spyIdx = spyC.length - 1;
      const spyMa50 = sma(spyC, 50)[spyIdx];
      marketRegime = spyMa50 !== null && spyC[spyIdx] >= spyMa50 ? "healthy" : "weak";
    }
  } catch (e) {
    marketRegime = "unknown"; // if SPY fetch fails, don't block trading on it
  }

  const listRaw = await client.get("quant:list");
  const quantList = listRaw ? JSON.parse(listRaw) : [];
  const campaignsRaw = await client.get("quant:campaigns");
  let campaigns = campaignsRaw ? JSON.parse(campaignsRaw) : [];
  const cashRaw = await client.get("quant:cash");
  let cash = cashRaw !== null && cashRaw !== undefined ? Number(cashRaw) : QUANT_DEFAULT_CAPITAL;
  const capitalRaw = await client.get("quant:capitalBase");
  const capitalBase = capitalRaw !== null && capitalRaw !== undefined ? Number(capitalRaw) : QUANT_DEFAULT_CAPITAL;

  const openSymbols = campaigns.filter((c) => c.status === "open").map((c) => c.symbol);
  const symbolsToCheck = [...new Set([...quantList, ...openSymbols])];
  const results = [];

  for (const symbol of symbolsToCheck) {
    try {
      const dailyResult = await fetchYahoo(symbol, "2y", "1d");
      const dailySeries = toSeries(dailyResult);
      const c = dailySeries.close, h = dailySeries.high, l = dailySeries.low, v = dailySeries.volume, o = dailySeries.open, dates = dailySeries.dates;
      if (!c || c.length < 90) continue;
      const idx = c.length - 1;
      const price = c[idx];
      const ma20 = sma(c, 20);
      const ma50 = sma(c, 50);
      const ma200 = sma(c, 200);
      // per-campaign trailing-exit line: use whichever MA the strategy itself
      // said to trail on (one notch faster than whatever MA the entry was
      // based on — e.g. broke MA200 to enter -> trail on MA50; broke MA50 to
      // enter -> trail on MA20). Falls back to MA50 for strategies that don't
      // set this (VCP / cup&handle / W底 / bottom-checklist).
      function trailMASeriesFor(period) {
        if (period === 20) return ma20;
        if (period === 200) return ma200;
        return ma50;
      }

      const openCampaignsForSymbol = campaigns.filter((camp) => camp.symbol === symbol && camp.status === "open");
      for (const openCampaign of openCampaignsForSymbol) {
        if (price === null || price === undefined || isNaN(price)) continue; // never act on a missing/invalid price
        const buys = openCampaign.executions.filter((e) => e.type === "entry" || e.type === "add");
        const sells = openCampaign.executions.filter((e) => e.type === "exit");
        const totalBuyShares = buys.reduce((a, e) => a + e.shares, 0);
        const totalSellShares = sells.reduce((a, e) => a + e.shares, 0);
        const sharesHeld = totalBuyShares - totalSellShares;
        if (sharesHeld <= 0) continue;
        const avgEntry = buys.reduce((a, e) => a + e.price * e.shares, 0) / totalBuyShares;
        const milestones = openCampaign.milestones || {};
        let action = null, reason = "";

        const openedDate = openCampaign.openedAt.slice(0, 10);
        const todayDate = new Date().toISOString().slice(0, 10);
        const heldAtLeastOneDay = openedDate < todayDate;
        const trailPeriod = openCampaign.trailAnchorPeriod || 50;
        const trailMA = trailMASeriesFor(trailPeriod);
        const todayBar = { open: o[idx], close: price, volume: v[idx] };
        const avgVolWindow = v.slice(Math.max(0, idx - 19), idx + 1);
        const avgVol20 = avgVolWindow.reduce((a, b) => a + b, 0) / avgVolWindow.length;
        let pendingStopThisRun = null; // whatever this ends up as gets persisted below — null means "no warning flag right now" (either never breached, or breach resolved/confirmed)

        if (openCampaign.dynamicStop) {
          // this campaign's stop IS the trail-anchor MA, recalculated fresh
          // every day from day one — not a fixed price set once at entry.
          // Whether the original breakout was "clean" or just a hug-the-line
          // reclaim doesn't matter; this is the ongoing test of "is it fake".
          const evalR = evaluateMAStop(openCampaign, trailPeriod, trailMA[idx], price, todayBar, avgVol20);
          if (evalR.breached) {
            if (evalR.exitNow) {
              action = "exit_all";
              reason = evalR.reason;
            } else {
              pendingStopThisRun = { period: trailPeriod, level: evalR.pendingLevel, flaggedAt: new Date().toISOString() };
            }
          }
        } else if (openCampaign.plannedStop && price < openCampaign.plannedStop) {
          // hard stop is a risk-protection exception — allowed to fire the same day
          action = "exit_all";
          reason = `跌破止损位 $${openCampaign.plannedStop.toFixed(2)}`;
        }

        if (!action && !heldAtLeastOneDay) {
          // profit-taking logic below is intentionally disabled until at least
          // the next trading day — a swing setup needs days-to-weeks to play
          // out, and letting it exit for profit the same day it opened was
          // turning this into day-trading.
        } else if (!action && !openCampaign.dynamicStop && !openCampaign.noTrailAfterTarget && milestones.target1 && trailMA[idx]) {
          // trailing exit uses whichever MA this campaign's strategy flagged
          // as its trail-anchor — once the first partial profit is banked,
          // the remainder rides the trend for as long as that line holds.
          // (campaigns with dynamicStop already check this from day one above;
          // campaigns flagged noTrailAfterTarget — W底反转/圆弧底反转 — skip
          // this entirely and just keep checking their original fixed
          // plannedStop below instead, since they were never given an MA
          // anchor to trail in the first place)
          const evalR = evaluateMAStop(openCampaign, trailPeriod, trailMA[idx], price, todayBar, avgVol20);
          if (evalR.breached) {
            if (evalR.exitNow) {
              action = "exit_all";
              reason = `已止盈过一次后，${evalR.reason}，清仓剩余`;
            } else {
              pendingStopThisRun = { period: trailPeriod, level: evalR.pendingLevel, flaggedAt: new Date().toISOString() };
            }
          }
        }

        if (!action && !milestones.target1 && openCampaign.plannedTarget && price >= openCampaign.plannedTarget) {
          action = "exit_partial";
          reason = `到达第一目标价 $${openCampaign.plannedTarget.toFixed(2)}，减仓一半止盈`;
          milestones.target1 = true;
          if (openCampaign.stopAfterTarget1) {
            // W底反转/圆弧底反转专属：减仓之后止损从原来那个远在底部的固定
            // 止损，抬到颈线与目标1的中间点——不是直接顶到目标1本身（怕正常
            // 回调假跌破就被踢出局），但也不再是那个可能已经涨了几倍都追不上
            // 的原始止损。往后每天检查的plannedStop从这里开始就是这个新值了。
            reason += `；止损从 $${openCampaign.plannedStop.toFixed(2)} 抬到颈线/目标1中间点 $${openCampaign.stopAfterTarget1.toFixed(2)}`;
            openCampaign.plannedStop = openCampaign.stopAfterTarget1;
          }
        } else if (!action && !milestones.target2 && openCampaign.plannedTarget2 && price >= openCampaign.plannedTarget2) {
          action = "exit_partial";
          reason = `到达第二目标价 $${openCampaign.plannedTarget2.toFixed(2)}，再减仓一半`;
          milestones.target2 = true;
        }

        // 不管今天有没有动作，都要把"跌破止损待确认"这个标记更新到campaign上，
        // 供明天这次扫描读取——pendingStopThisRun为null就是"解除警报"（价格
        // 收回到线上方了，或者已经因为确认/严重走坏平仓了，无所谓了）。
        openCampaign.pendingStop = pendingStopThisRun;

        if (action) {
          // partial exits are a FRACTION of the current position (half),
          // not another flat $500 — since entries are themselves sized at
          // ~$500, a dollar-based partial exit was accidentally selling the
          // ENTIRE position (500/price ≈ the original share count), which is
          // exactly the bug that turned "sell half, let half ride" into a
          // full exit at the first target.
          const sellQty = action === "exit_all" ? sharesHeld : Math.max(1, Math.floor(sharesHeld / 2));
          const exec = {
            id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
            type: "exit",
            price,
            shares: sellQty,
            date: new Date().toISOString(),
            reason,
          };
          openCampaign.executions.push(exec);
          openCampaign.milestones = milestones;
          cash += price * sellQty;
          const newTotalSell = totalSellShares + sellQty;
          if (newTotalSell >= totalBuyShares - 0.0001) {
            openCampaign.status = "closed";
            openCampaign.closedAt = exec.date;
          }
          results.push({ symbol, action, reason, price, shares: sellQty, strategy: openCampaign.strategy });
        }
      }

      // ---- new-entry check runs independently of the loop above — a symbol
      // already having an OPEN position under one strategy does not block a
      // DIFFERENT strategy from opening its own independent position on the
      // same symbol. Each strategy's signal is its own thesis and its own
      // trade.
      //
      // UPDATE: "same strategy = exactly one slot" was too restrictive (a
      // fresh trigger on a genuinely new structure is its own entity), but
      // fully unlimited stacking turned out to be unrealistic too — MRVL
      // alone accumulated 83 simultaneously-open positions under one
      // strategy in backtesting, which isn't how anyone actually trades.
      // Landed on: MAX_CONCURRENT_PER_STRATEGY = 2 per (symbol, strategy) —
      // an initial entry plus one add-on if the same setup re-confirms
      // shortly after, then nothing further until one of the two closes and
      // frees a slot. ----
      const MAX_CONCURRENT_PER_STRATEGY = 2;
      // 现金储备下限——之前完全没有这道闸，候选池里几十支票、每支票每策略
      // 最多2笔，账户很容易一路加到只剩几百块现金，之后哪怕出现绝佳机会也
      // 开不了仓，等于把所有身家都押在"剩下那堆还没解决的持仓"上，没有任何
      // 余地。现在强制留住至少20%的起始本金作为现金储备，新开仓不能把现金
      // 打穿这条线。
      const MIN_CASH_RESERVE_PCT = 0.2;
      const minCashReserve = capitalBase * MIN_CASH_RESERVE_PCT;
      if (quantList.includes(symbol)) {
        if (price === null || price === undefined || isNaN(price)) continue;
        let setups = computeQuantStrategies(dates, o, c, h, l, v, idx);
        // in a weak/downtrending market, only relative-strength ("uptrend"
        // bucket) setups are allowed — counter-trend reversal buys are paused
        // until the broad market itself stabilizes (too many bears in control
        // to trust a bottom-reversal signal in an individual name).
        if (marketRegime === "weak") setups = setups.filter((s) => s.bucket === "uptrend");
        const openCountByStrategy = {};
        openCampaignsForSymbol.forEach((c) => {
          openCountByStrategy[c.strategy] = (openCountByStrategy[c.strategy] || 0) + 1;
        });
        for (const setup of setups) {
          const currentCount = openCountByStrategy[setup.strategy] || 0;
          if (currentCount >= MAX_CONCURRENT_PER_STRATEGY) continue; // 这个策略在这支票上已经有2笔了，不再加
          const shares = Math.floor(ENTRY_SIZE_USD / price);
          if (shares > 0 && cash >= price * shares && cash - price * shares >= minCashReserve) {
            openCountByStrategy[setup.strategy] = currentCount + 1; // 防止同一天setups里出现两条一样的策略名把上限撑爆
            const newCampaign = {
              id: Date.now() + "-" + Math.random().toString(36).slice(2, 5),
              symbol,
              strategy: setup.strategy,
              bucket: setup.bucket,
              rewardRiskRatio: setup.rewardRiskRatio || null,
              marketRegimeAtEntry: marketRegime,
              strategyVersion: STRATEGY_VERSION,
              status: "open",
              openedAt: new Date().toISOString(),
              closedAt: null,
              plannedStop: setup.stop,
              plannedTarget: setup.target,
              plannedTarget2: setup.target2 || null,
              stopAfterTarget1: setup.stopAfterTarget1 || null,
              trailAnchorPeriod: setup.trailAnchorPeriod || 50,
              dynamicStop: !!setup.dynamicStop,
              noTrailAfterTarget: !!setup.noTrailAfterTarget,
              pendingStop: null,
              bothMAFired: !!setup.bothMAFired,
              secondaryMAStrategy: setup.secondaryMAStrategy || null,
              secondaryMAStop: setup.secondaryMAStop || null,
              confluenceWith: setup.confluenceWith || [],
              // store points by DATE, not raw array index — the daily series
              // window shifts every day, so a raw index captured today won't
              // point at the same bar when re-fetched on a later day.
              points: (setup.points || []).map((p) => ({ date: dates[p.i], price: p.price, label: p.label })),
              milestones: {},
              executions: [
                {
                  id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
                  type: "entry",
                  price,
                  shares,
                  date: new Date().toISOString(),
                  reason: setup.reason,
                },
              ],
            };
            campaigns.push(newCampaign);
            cash -= price * shares;
            results.push({ symbol, action: "entry", price, shares, strategy: setup.strategy, bothMAFired: !!setup.bothMAFired, secondaryMAStrategy: setup.secondaryMAStrategy || null, confluenceWith: setup.confluenceWith || [] });
          }
        }
      }
    } catch (e) {
      // skip this symbol, keep scanning the rest
    }
  }

  await client.set("quant:campaigns", JSON.stringify(campaigns));
  await client.set("quant:cash", String(cash));
  return { skipped: false, marketRegime, executed: results };
}


const BUY_DEDUPE_MS = 1000 * 60 * 60 * 24 * 3; // don't re-alert the same buy signal on the same symbol within 3 days
const SELL_DEDUPE_MS = 1000 * 60 * 60 * 24; // sell/exit alerts on held positions repeat daily while the condition persists — you want to know every day, not just once
const RESEND_FROM = "onboarding@resend.dev"; // Resend's shared test sender; works without a verified domain as long as "to" is your own Resend account email

function netShares(txns) {
  let shares = 0;
  for (const t of txns) {
    if (t.type === "buy") shares += t.shares;
    else shares -= t.shares;
  }
  return shares;
}

function fmt(n) {
  return n === null || n === undefined || isNaN(n) ? "—" : Number(n).toFixed(2);
}

async function sendAlertEmail(email, buyRecords, sellRecords) {
  if (!process.env.RESEND_API_KEY || !email || (!buyRecords.length && !sellRecords.length)) return;
  let html = "";
  if (sellRecords.length) {
    const rows = sellRecords
      .map((r) => `<li><b style="color:#c0392b">${r.symbol}</b> — ${r.type}｜现价 $${fmt(r.price)}｜止损/关键位 $${fmt(r.stop)}</li>`)
      .join("");
    html += `<h2 style="color:#c0392b">⚠️ 持仓卖出信号</h2><ul>${rows}</ul>`;
  }
  if (buyRecords.length) {
    const rows = buyRecords
      .map(
        (r) =>
          `<li><b>${r.symbol}</b> — ${r.type}｜买入价 $${fmt(r.buy)}｜止损 $${fmt(r.stop)}｜目标 $${fmt(r.target)}｜风险 ${fmt(r.risk)}%｜现价 $${fmt(r.price)}</li>`
      )
      .join("");
    html += `<h2>今日新触发的买点信号</h2><ul>${rows}</ul>`;
  }
  html += `<p style="color:#888;font-size:12px">数据延迟，非投资建议，请自行复核。</p>`;
  const allSymbols = [...sellRecords.map((r) => r.symbol), ...buyRecords.map((r) => r.symbol)];
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: email,
        subject: `${sellRecords.length ? "⚠️ 持仓预警 " : ""}股票提醒：${allSymbols.join(", ")}`,
        html,
      }),
    });
  } catch (e) {
    console.error("resend send failed", e);
  }
}

export default async function handler(req, res) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.replace("Bearer ", "");
  const validTokens = [process.env.CRON_SECRET, process.env.SCAN_SECRET].filter(Boolean);
  if (!validTokens.length || !validTokens.includes(token)) {
    return res.status(401).json({ error: "unauthorized" });
  }

  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message });
  }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });

  const scanlistRaw = await client.get("scanlist");
  const watchSymbols = scanlistRaw ? JSON.parse(scanlistRaw) : [];
  const posListRaw = await client.get("positions:symbols");
  const posSymbols = posListRaw ? JSON.parse(posListRaw) : [];
  const emailEnabled = (await client.get("alert:enabled")) === "1";
  const email = await client.get("alert:email");

  // union of watchlist symbols and symbols with an open position — held
  // positions get checked for sell signals even if you removed them from
  // the watchlist, since protecting existing risk matters more than tidiness.
  const allSymbols = [...new Set([...watchSymbols, ...posSymbols])];

  const buyFired = [];
  const sellFired = [];
  const errors = [];

  for (const symbol of allSymbols) {
    try {
      const dailyResult = await fetchYahoo(symbol, "3y", "1d");
      const dailySeries = toSeries(dailyResult);
      if (!dailySeries.close || dailySeries.close.length < 60) continue;

      const meta = dailyResult.meta;
      const analysis = analyzeStock(dailySeries, null, {
        symbol,
        name: meta.longName || meta.shortName || symbol,
        exchange: meta.exchangeName || "",
        currency: meta.currency || "USD",
        price: meta.regularMarketPrice,
        marketTime: new Date((meta.regularMarketTime || Date.now() / 1000) * 1000).toISOString(),
        dataDelayNote: "",
      });

      // --- sell-signal check, only for symbols you actually hold shares of ---
      if (posSymbols.includes(symbol)) {
        const posRaw = await client.get(`positions:${symbol}`);
        const txns = posRaw ? JSON.parse(posRaw) : [];
        const shares = netShares(txns);
        const lm = analysis.timeframes.swing.livermore;
        if (shares > 0 && lm && lm.step === 5) {
          const seenKey = `alert:seen:${symbol}:sell-signal`;
          const lastAtRaw = await client.get(seenKey);
          const now = Date.now();
          if (!lastAtRaw || now - Number(lastAtRaw) >= SELL_DEDUPE_MS) {
            await client.set(seenKey, String(now));
            const record = { symbol, type: lm.stepLabel, stop: lm.stop, price: analysis.price, kind: "sell", at: new Date().toISOString() };
            await client.lPush("alert:history", JSON.stringify(record));
            await client.lTrim("alert:history", 0, 49);
            sellFired.push(record);
          }
        }
      }

      // --- buy-signal check, only for symbols on the watchlist ---
      if (watchSymbols.includes(symbol)) {
        const candidates = [];
        const cs = analysis.timeframes.swing.classicSignals;
        if (cs && cs.todaySignal) {
          candidates.push({
            type: cs.todaySignal.label,
            buy: cs.todaySignal.buy,
            stop: cs.todaySignal.stop,
            target: cs.todaySignal.target2R,
            risk: cs.todaySignal.risk,
          });
        }
        (analysis.chartPatterns?.buyPatterns || []).forEach((p) => {
          if (p.confirmed) {
            candidates.push({ type: p.type, buy: p.buy, stop: p.stop, target: p.target, risk: p.risk });
          }
        });

        for (const cand of candidates) {
          const seenKey = `alert:seen:${symbol}:${cand.type}`;
          const lastAtRaw = await client.get(seenKey);
          const now = Date.now();
          if (lastAtRaw && now - Number(lastAtRaw) < BUY_DEDUPE_MS) continue;
          await client.set(seenKey, String(now));
          const record = { symbol, ...cand, price: analysis.price, kind: "buy", at: new Date().toISOString() };
          await client.lPush("alert:history", JSON.stringify(record));
          await client.lTrim("alert:history", 0, 49);
          buyFired.push(record);
        }
      }
    } catch (e) {
      errors.push({ symbol, error: e.message });
    }
  }

  if ((buyFired.length || sellFired.length) && emailEnabled && email) {
    await sendAlertEmail(email, buyFired, sellFired);
  }

  let quantResults = [];
  try {
    quantResults = await runQuantEngine(client);
  } catch (e) {
    console.error("quant engine failed", e);
  }

  return res.status(200).json({
    scanned: allSymbols.length,
    buyFired: buyFired.length,
    sellFired: sellFired.length,
    results: [...sellFired, ...buyFired],
    errors,
    quant: quantResults,
  });
}
