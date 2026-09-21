const { fetchYahoo, toSeries } = require("./fetchYahoo");
const { sma, computeQuantStrategies, isSevereBreakdownBar } = require("./analyze");

const QUANT_DEFAULT_CAPITAL = 10000;
const ENTRY_SIZE_USD = 1000;

// bump this whenever strategy logic changes meaningfully (new gate, new
// strategy, changed thresholds) — every campaign records the version that
// was active when it opened, so win rate can be compared version-to-version
// even though individual swing trades take days/weeks to resolve and old and
// new campaigns are inevitably open side by side.
const STRATEGY_VERSION = "v31-2026-09-21-price-aware-cooldown-plus-replay-regime-fix";

// simulated orders are market orders, and market orders only fill during
// regular trading hours — don't let the LIVE (today) engine open/manage
// positions outside 9:30am-4:00pm ET on weekdays. A historical replay day
// isn't "right now" though, so this check is skipped entirely when a
// targetDate is passed in (see runQuantEngine below).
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

// ---------- simulated quant trading engine ----------
// targetDate（可选，"YYYY-MM-DD"）：不传就是正常的"今天"实盘扫描（cron每天
// 调一次）；传了就是把整个引擎"当成那天"重新跑一遍——用那天的价格数据、那天
// 的大盘环境、那天的日期作为所有时间戳，而不是真实的"现在"。这是"从固定
// 起始日回放"功能的核心：由调用方（quant.js的replayDay action）按交易日
// 顺序，从起始日一天一天调用到今天，就能把整段历史按当前代码逻辑重新模拟
// 一遍，得到"如果从那天开始用现在这版策略交易，会是什么样"的持仓/交易记录。
async function runQuantEngine(client, targetDate) {
  const isReplay = !!targetDate;

  if (!isReplay && !isMarketOpenNowET()) {
    return { skipped: true, reason: "当前不在美股交易时段（美东9:30-16:00，工作日），跳过本次量化扫描", executed: [] };
  }

  // market regime check — swing setups don't exist in a vacuum. In a weak/
  // downtrending market, even a textbook pattern is fighting the tape, so
  // only relative-strength ("uptrend"-bucket) setups are allowed through;
  // counter-trend reversal buys are paused until the market itself stabilizes.
  // 回放模式下，这个判断也要按targetDate那天的SPY状态算，不是"现在"的SPY状态。
  let marketRegime = "unknown";
  try {
    const spyResult = await fetchYahoo("SPY", isReplay ? "3y" : "6mo", "1d");
    const spySeries = toSeries(spyResult);
    if (spySeries.close && spySeries.close.length >= 50) {
      const spyC = spySeries.close;
      const spyMa50 = sma(spyC, 50);
      const spyIdx = isReplay ? spySeries.dates.findIndex((d) => d.slice(0, 10) === targetDate) : spyC.length - 1;
      if (spyIdx !== -1 && spyMa50[spyIdx] !== null) {
        marketRegime = spyC[spyIdx] >= spyMa50[spyIdx] ? "healthy" : "weak";
      }
    }
  } catch (e) {
    marketRegime = "unknown"; // if SPY fetch fails, don't block trading on it
  }
  // 之前这里有一条"回放模式下，SPY状态算不出来就直接跳过整天（所有股票都不
  // 处理）"——这是一个真实的bug：真实实盘从来不会因为SPY状态是"unknown"就
  // 暂停一切（下面marketRegime==="weak"才会过滤，"unknown"本来就正常放行），
  // 回放模式却更严格，只要两次独立的SPY请求之间日期字符串没有精确对上
  // （哪怕只是数据源的极小差异），就会把那一整天所有股票都跳过不处理——
  // 极有可能就是"清空并回放"跑完了但一笔仓位都没开出来的真正原因。现在统一
  // 成跟实盘一样的行为：算不出regime就当"unknown"处理，不筛选任何策略，
  // 照常继续跑，不再因为这个原因整天空跑。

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
  // 诊断用计数器——回放模式下会原样返回给前端，这样"回放完成但没有仓位"
  // 的时候，一眼就能看出是"根本没处理到几支票"还是"处理了但真的没信号"。
  let symbolsWithNoDataThisDay = 0;
  let symbolsProcessed = 0;
  const symbolErrors = [];

  for (const symbol of symbolsToCheck) {
    try {
      const dailyResult = await fetchYahoo(symbol, isReplay ? "5y" : "2y", "1d");
      const dailySeries = toSeries(dailyResult);
      const c = dailySeries.close, h = dailySeries.high, l = dailySeries.low, v = dailySeries.volume, o = dailySeries.open, dates = dailySeries.dates;
      if (!c || c.length < 90) continue;
      const idx = isReplay ? dates.findIndex((d) => d.slice(0, 10) === targetDate) : c.length - 1;
      if (idx === -1) { symbolsWithNoDataThisDay++; continue; } // 这支票在targetDate那天没有交易数据（比如还没上市），跳过
      symbolsProcessed++;
      const price = c[idx];
      const asOfDate = dates[idx]; // 回放模式下所有时间戳都用这个，不用真实的"现在"
      const todayDate = asOfDate.slice(0, 10); // 提到这里，整个per-symbol作用域都能用——之前只在下面管理已有仓位那个循环里声明，新开仓那段代码在循环外面用到它时其实是undefined，这就是"todayDate is not defined"报错的真正原因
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
              pendingStopThisRun = { period: trailPeriod, level: evalR.pendingLevel, flaggedAt: asOfDate };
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
              pendingStopThisRun = { period: trailPeriod, level: evalR.pendingLevel, flaggedAt: asOfDate };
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
            date: asOfDate,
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
      // Same strategy: MAX_CONCURRENT_PER_STRATEGY = 2 per (symbol, strategy)
      // — an initial entry plus one add-on if the same setup re-confirms
      // shortly after, then nothing further until one of the two closes and
      // frees a slot. ----
      const MAX_CONCURRENT_PER_STRATEGY = 2;
      // 现金储备下限——强制留住至少20%的起始本金作为现金储备，新开仓不能把
      // 现金打穿这条线。
      const MIN_CASH_RESERVE_PCT = 0.2;
      const minCashReserve = capitalBase * MIN_CASH_RESERVE_PCT;
      // 冷却期——之前是纯粹按天数：同一支票同一策略N天内不再开新的。这个
      // 太粗暴了，会把"同一个理由被反复计数"（比如W底的候选组合太多，同一段
      // 缓慢爬升几天就能凑出一个技术上全新的左底/右底/颈线组合）和"结构上
      // 真的不一样，只是恰好也是这个策略"（比如10/1-10/5一个小W底，10/15
      // 又出现一个从7/1开始的大得多的W底，颈线完全不是一个价位）混为一谈,
      // 后者不该被挡。现在改成：天数够短（同一天，防的是接口被重复调用）
      // 一定挡；天数在窗口内但没超出，只有当新信号的买入价跟上一笔买入价
      // 足够接近（同一个价位附近，像是同一个结构在反复触发）才挡，价位差
      // 得够多（换了一个明显不同的结构/价位）就放行，不管隔了几天。
      const COOLDOWN_WINDOW_DAYS = 10; // 超过这个天数，不管价位多接近都不再当"同一个理由"
      const SAME_LEVEL_PCT = 0.05; // 买入价差在5%以内，算"同一个价位"（同一个结构在反复触发）
      const todayDateOnly = new Date(asOfDate);
      const allCampaignsForSymbol = campaigns.filter((camp) => camp.symbol === symbol);
      const lastEntryByStrategy = {}; // strategy -> { date, buy }
      allCampaignsForSymbol.forEach((camp) => {
        const d = camp.openedAt.slice(0, 10);
        const entryExec = camp.executions.find((e) => e.type === "entry");
        const buy = entryExec ? entryExec.price : null;
        const existing = lastEntryByStrategy[camp.strategy];
        if (!existing || d > existing.date) {
          lastEntryByStrategy[camp.strategy] = { date: d, buy };
        }
      });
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
          const lastEntry = lastEntryByStrategy[setup.strategy];
          if (lastEntry) {
            const daysSince = Math.round((todayDateOnly - new Date(lastEntry.date)) / (24 * 3600 * 1000));
            const samePriceLevel = lastEntry.buy && Math.abs(setup.buy - lastEntry.buy) / lastEntry.buy < SAME_LEVEL_PCT;
            if (daysSince <= 0 || (daysSince < COOLDOWN_WINDOW_DAYS && samePriceLevel)) continue; // 同一天，或者窗口内且价位跟上一笔太接近——当成同一个理由，不重复开
          }
          const shares = Math.floor(ENTRY_SIZE_USD / price);
          if (shares > 0 && cash >= price * shares && cash - price * shares >= minCashReserve) {
            openCountByStrategy[setup.strategy] = currentCount + 1; // 防止同一天setups里出现两条一样的策略名把上限撑爆
            lastEntryByStrategy[setup.strategy] = { date: todayDate, buy: setup.buy }; // 同一次运行里也不能连开两笔
            const newCampaign = {
              id: Date.now() + "-" + Math.random().toString(36).slice(2, 5),
              symbol,
              strategy: setup.strategy,
              bucket: setup.bucket,
              rewardRiskRatio: setup.rewardRiskRatio || null,
              marketRegimeAtEntry: marketRegime,
              strategyVersion: STRATEGY_VERSION,
              status: "open",
              openedAt: asOfDate,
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
                  date: asOfDate,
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
      // 之前这里完全静默吞掉——一支票算炸了就当没这支票，继续下一支，这个
      // 设计本身没问题（不该因为一支票的问题拖垮整次扫描），但完全不留痕迹
      // 排查起来就是黑箱。现在把报错记下来一起返回，不改变"跳过继续"这个
      // 行为本身。
      symbolErrors.push({ symbol, error: e.message });
    }
  }

  await client.set("quant:campaigns", JSON.stringify(campaigns));
  await client.set("quant:cash", String(cash));
  return { skipped: false, marketRegime, executed: results, asOfDate: targetDate || null, symbolsProcessed, symbolsWithNoDataThisDay, symbolErrors };
}

module.exports = { runQuantEngine, STRATEGY_VERSION };
