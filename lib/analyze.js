const { buildHorizons } = require("./horizon");
// ---------- math helpers ----------
function sma(arr, period) {
  const out = new Array(arr.length).fill(null);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    sum += arr[i];
    if (i >= period) sum -= arr[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function pctChange(a, b) {
  return ((a - b) / b) * 100;
}

function findPivots(highs, lows, left = 4, right = 4) {
  const pivotHighs = [];
  const pivotLows = [];
  for (let i = left; i < highs.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (highs[j] >= highs[i]) isHigh = false;
      if (lows[j] <= lows[i]) isLow = false;
    }
    if (isHigh) pivotHighs.push({ i, val: highs[i] });
    if (isLow) pivotLows.push({ i, val: lows[i] });
  }
  return { pivotHighs, pivotLows };
}

function cleanSeries(arr) {
  let last = null;
  return arr.map((v) => {
    if (v === null || v === undefined) return last;
    last = v;
    return v;
  });
}

const STAGE_META = {
  1: { name: "Stage 1 · 筑底", desc: "横盘整理，均线走平，等待方向选择。" },
  2: { name: "Stage 2 · 上升", desc: "价格站上并推动均线上行，趋势最佳获利阶段。" },
  3: { name: "Stage 3 · 顶部", desc: "涨势钝化，均线转平，警惕派发风险。" },
  4: { name: "Stage 4 · 下跌", desc: "价格跌破均线且均线下行，趋势转弱应回避。" },
};

// generic stage classifier: works for any "reference level" series (a MA, or VWAP)
function classifyStage(price, levelNow, levelPrev) {
  let stage = 1;
  const slope = levelNow !== null && levelPrev !== null && levelNow !== undefined && levelPrev !== undefined ? levelNow - levelPrev : null;
  if (levelNow !== null && levelNow !== undefined && slope !== null) {
    if (price > levelNow && slope > 0) stage = 2;
    else if (price < levelNow && slope < 0) stage = 4;
    else if (Math.abs(slope) / levelNow < 0.01) stage = 1;
    else stage = slope >= 0 ? 1 : 3;
  }
  return { level: stage, ...STAGE_META[stage] };
}
function computeStage(price, ma150, idx) {
  return classifyStage(price, ma150[idx], ma150[idx - 20] ?? null);
}

// ---------- one timeframe's stage/structure/support-resistance/wyckoff/decision ----------
function computeTimeframeView(c, h, l, v, price, volRatio, cfg) {
  const n = c.length;
  const idx = n - 1;
  const maFast = sma(c, cfg.maFastPeriod);
  const maSlow = sma(c, cfg.maSlowPeriod);

  // this tab's own stage read, based on its own (shorter/longer) MA — not the global one
  const stageMa = cfg.stageMaPeriod === cfg.maSlowPeriod ? maSlow : sma(c, cfg.stageMaPeriod);
  const stage = classifyStage(price, stageMa[idx], stageMa[idx - cfg.stageSlopeLookback] ?? null);
  const stageLevel = stage.level;

  const lookback = Math.min(n, cfg.pivotLookback);
  const offset = n - lookback;
  const { pivotHighs, pivotLows } = findPivots(h.slice(offset), l.slice(offset), cfg.pivotArm, cfg.pivotArm);
  const lastPH = pivotHighs.slice(-4).map((p) => ({ ...p, i: p.i + offset }));
  const lastPL = pivotLows.slice(-4).map((p) => ({ ...p, i: p.i + offset }));

  let structTxt = "数据不足";
  if (lastPH.length >= 2 && lastPL.length >= 2) {
    const hhSeq = lastPH[lastPH.length - 1].val > lastPH[lastPH.length - 2].val;
    const llSeq = lastPL[lastPL.length - 1].val > lastPL[lastPL.length - 2].val;
    if (hhSeq && llSeq) structTxt = "Higher High + Higher Low（上升结构）";
    else if (!hhSeq && !llSeq) structTxt = "Lower High + Lower Low（下降结构）";
    else structTxt = "结构分化 / 震荡整理";
  }
  const maAlign =
    maFast[idx] && maSlow[idx]
      ? maFast[idx] > maSlow[idx]
        ? `多头排列 (${cfg.label}MA${cfg.maFastPeriod} > MA${cfg.maSlowPeriod})`
        : `空头排列 (${cfg.label}MA${cfg.maFastPeriod} < MA${cfg.maSlowPeriod})`
      : "历史数据不足";

  const recentHigh = lastPH.length
    ? Math.max(...lastPH.map((p) => p.val))
    : Math.max(...h.slice(-cfg.tightWindow));
  const recentLow = lastPL.length
    ? Math.min(...lastPL.map((p) => p.val))
    : Math.min(...l.slice(-cfg.tightWindow));
  const nearestRes = lastPH.filter((p) => p.val > price).sort((a, b) => a.val - b.val)[0];
  const nearestSup = lastPL.filter((p) => p.val < price).sort((a, b) => b.val - a.val)[0];
  const resVal = nearestRes ? nearestRes.val : recentHigh;
  const supVal = nearestSup ? nearestSup.val : recentLow;
  const isBreakout = price > recentHigh * 0.999 && volRatio !== null && volRatio >= 1.3;
  const isBreakdown = price < recentLow * 1.001;

  const patterns = [];
  if (structTxt.startsWith("Higher")) patterns.push({ name: "Higher High / Higher Low", conf: "高" });
  if (structTxt.startsWith("Lower")) patterns.push({ name: "Lower High / Lower Low", conf: "高" });
  if (lastPH.length >= 2 && lastPL.length >= 2) {
    const p1depth = Math.abs(pctChange(lastPL[lastPL.length - 2]?.val, lastPH[lastPH.length - 2]?.val || lastPH[0]?.val));
    const p2depth = Math.abs(pctChange(lastPL[lastPL.length - 1]?.val, lastPH[lastPH.length - 1]?.val));
    if (!isNaN(p1depth) && !isNaN(p2depth) && p2depth > 0 && p2depth < p1depth * 0.8) {
      patterns.push({ name: "VCP 波动收缩", conf: p2depth < p1depth * 0.6 ? "高" : "中" });
    }
  }
  if (patterns.length === 0) patterns.push({ name: "暂未识别到明确形态", conf: "—" });

  const tightRange = (Math.max(...h.slice(-cfg.tightWindow)) - Math.min(...l.slice(-cfg.tightWindow))) / price < 0.08;
  let wyckoff = "结构过渡期，信号不明确";
  let wyckoffNote = "当前量价结构混合，建议观望等待更清晰信号。";
  if (stageLevel === 1 && tightRange && volRatio !== null) {
    wyckoff = volRatio > 1.4 ? "吸筹（缩量整理中出现放量承接）" : "吸筹初期（区间收窄，观察量能）";
    wyckoffNote = "价格横盘、区间收窄，符合Wyckoff吸筹特征，需放量突破确认。";
  } else if (stageLevel === 2 && isBreakout) {
    wyckoff = "拉升（放量突破前高）";
    wyckoffNote = "价格放量突破压力位，符合拉升阶段特征。";
  } else if (stageLevel === 2 && volRatio !== null && volRatio < 0.8) {
    wyckoff = "洗盘（上升趋势中缩量回调）";
    wyckoffNote = "缩量回调，属于健康的Shakeout测试，非反转信号（需支撑守住为前提）。";
  } else if (stageLevel === 3) {
    wyckoff = volRatio !== null && volRatio > 1.3 ? "派发（高位放量滞涨）" : "顶部震荡（观察是否派发）";
    wyckoffNote = "高位滞涨且量能未推动新高，警惕派发风险。";
  } else if (stageLevel === 4) {
    wyckoff = "下跌趋势中，非吸筹/派发关键窗口";
    wyckoffNote = "均线下行，趋势偏弱，应回避，等待Stage1筑底完成。";
  }

  let verdict = "观望 WAIT";
  let verdictClass = "wait";
  let reason = "";
  let target = null;
  let stop = null;
  if (stageLevel === 2 && isBreakout && volRatio >= 1.3) {
    verdict = "可考虑入场 BUY";
    verdictClass = "buy";
    reason = `${cfg.label}维度处于 Stage2 上升趋势，放量（${volRatio.toFixed(2)}x）突破压力位 ${resVal.toFixed(2)}，符合突破买入条件。`;
    target = resVal + (resVal - supVal);
    stop = Math.min(supVal, maFast[idx] || supVal) * 0.98;
  } else if (stageLevel === 2 && volRatio !== null && volRatio < 0.8 && price > supVal) {
    verdict = "观望（回调测试中）WAIT";
    reason = `${cfg.label}维度仍处上升趋势中的缩量回调，未突破压力位 ${resVal.toFixed(2)}，等待放量突破或回踩支撑 ${supVal.toFixed(2)} 企稳。`;
    target = resVal;
    stop = supVal * 0.98;
  } else if (stageLevel === 4 || (stageLevel === 3 && volRatio !== null && volRatio > 1.3)) {
    verdict = "回避 AVOID";
    verdictClass = "avoid";
    reason =
      stageLevel === 4
        ? `${cfg.label}维度处于下跌趋势，不满足任何买入条件，应回避。`
        : `${cfg.label}维度高位放量滞涨，符合派发特征，追高风险高，建议回避。`;
  } else {
    reason = `${cfg.label}维度尚未出现放量突破或明确Stage2确认信号，暂不满足入场条件。`;
    target = resVal;
    stop = supVal;
  }
  const rr = target && stop && stop < price ? (target - price) / (price - stop) : null;

  return {
    stage,
    structure: { structTxt, maAlign },
    supportResistance: { supVal, resVal, isBreakout, isBreakdown },
    patterns,
    wyckoff: { phase: wyckoff, note: wyckoffNote },
    decision: { verdict, verdictClass, reason, target, stop, rr },
  };
}

// ---------- day-trade view (from intraday 5m series) ----------
function computeDayTradeView(intraday) {
  if (!intraday || !intraday.close || intraday.close.length < 5) {
    return { available: false, note: "暂无可用的日内分钟线数据。" };
  }
  const c = cleanSeries(intraday.close);
  const h = cleanSeries(intraday.high);
  const l = cleanSeries(intraday.low);
  const v = intraday.volume.map((x) => x || 0);
  const n = c.length;

  const dayKeys = intraday.dates.map((d) => d.slice(0, 10));
  const lastDay = dayKeys[dayKeys.length - 1];
  let startIdx = dayKeys.lastIndexOf(lastDay);
  while (startIdx > 0 && dayKeys[startIdx - 1] === lastDay) startIdx--;

  const sc = c.slice(startIdx);
  const sh = h.slice(startIdx);
  const sl = l.slice(startIdx);
  const sv = v.slice(startIdx);
  const price = sc[sc.length - 1];
  const sessionOpen = sc[0];
  const sessionHigh = Math.max(...sh);
  const sessionLow = Math.min(...sl);

  let pvSum = 0;
  let volSum = 0;
  for (let i = 0; i < sc.length; i++) {
    const typical = (sh[i] + sl[i] + sc[i]) / 3;
    pvSum += typical * (sv[i] || 0);
    volSum += sv[i] || 0;
  }
  const vwap = volSum > 0 ? pvSum / volSum : sc[sc.length - 1];
  const priceVsVwapPct = pctChange(price, vwap);

  // VWAP-trend based mini "stage": compare current VWAP to VWAP computed using
  // only the first half of the session, as a proxy for "is the reference level rising".
  const half = Math.max(1, Math.floor(sc.length / 2));
  let pvHalf = 0, volHalf = 0;
  for (let i = 0; i < half; i++) {
    const typical = (sh[i] + sl[i] + sc[i]) / 3;
    pvHalf += typical * (sv[i] || 0);
    volHalf += sv[i] || 0;
  }
  const vwapHalf = volHalf > 0 ? pvHalf / volHalf : vwap;
  const stage = classifyStage(price, vwap, vwapHalf);
  const dayStageDesc = {
    1: "价格贴近VWAP整理，方向未明。",
    2: "价格站上VWAP且VWAP同步走高，日内偏多。",
    3: "价格滞涨、VWAP走平，警惕日内冲高回落。",
    4: "价格跌破VWAP且VWAP走低，日内偏弱应回避追多。",
  };
  stage.desc = dayStageDesc[stage.level];

  const lookN = Math.min(n, 160);
  const { pivotHighs, pivotLows } = findPivots(h.slice(-lookN), l.slice(-lookN), 3, 3);
  const ph = pivotHighs.map((p) => p.val);
  const pl = pivotLows.map((p) => p.val);
  const res = ph.filter((val) => val > price).sort((a, b) => a - b)[0] || sessionHigh;
  const sup = pl.filter((val) => val < price).sort((a, b) => b - a)[0] || sessionLow;

  const structTxt =
    price > vwap ? "现价在 VWAP 上方，日内买方偏强" : price < vwap ? "现价在 VWAP 下方，日内卖方偏强" : "现价贴近 VWAP，方向不明";

  let verdict = "观望 WAIT";
  let verdictClass = "wait";
  let reason = "";
  let target = null;
  let stop = null;
  const nearRes = (res - price) / price < 0.01;
  if (price > vwap && stage.level <= 2 && !nearRes) {
    verdict = "日内可考虑做多 BUY";
    verdictClass = "buy";
    reason = `价格站上VWAP（+${priceVsVwapPct.toFixed(2)}%），且未逼近日内压力位 ${res.toFixed(2)}，短线偏多。`;
    target = res;
    stop = Math.min(sup, vwap) * 0.997;
  } else if (price < vwap) {
    reason = `价格在VWAP下方（${priceVsVwapPct.toFixed(2)}%），日内偏弱，等待重新站上VWAP再考虑。`;
    target = vwap;
    stop = sessionLow * 0.997;
  } else {
    reason = "价格接近日内压力位或方向不明，等待更清晰信号。";
    target = res;
    stop = sup;
  }
  const rr = target && stop && stop < price ? (target - price) / (price - stop) : null;

  return {
    available: true,
    stage,
    sessionOpen,
    sessionHigh,
    sessionLow,
    vwap,
    priceVsVwapPct,
    structure: { structTxt, maAlign: `日内区间 ${sessionLow.toFixed(2)} - ${sessionHigh.toFixed(2)}` },
    supportResistance: { supVal: sup, resVal: res, isBreakout: price > sessionHigh * 0.999, isBreakdown: price < sessionLow * 1.001 },
    wyckoff: { phase: structTxt, note: "日内判断基于延迟分钟线，仅供参考，不适合真正的逐笔剥头皮交易。" },
    decision: { verdict, verdictClass, reason, target, stop, rr },
  };
}

// ---------- classic chart-pattern recognition (quantified): 双底/头肩底/箱体突破/
// 上升三角形/V型反转. Uses a broader, finer-grained pivot scan than the per-tab
// structure logic, since these patterns need to see further back. Each match
// returns concrete price levels (buy/stop/target/support/resistance) plus the
// key points needed to draw the pattern on the chart. ----------
function detectClassicPatterns(dates, o, c, h, l, v, idx) {
  const MAX_PATTERN_AGE = 55; // structural points older than this (~2.5 months) are considered stale, not a "today" opportunity
  const FRESH_BREAKOUT_BARS = 5; // the trigger level must have been crossed within this many recent bars to count as "fired now" — tightened from 15: a breakout from 3 weeks ago isn't "today's" reason to buy
  function breakoutFreshness(level) {
    // bars since price was last below `level`; null if it's been above the whole lookback (stale) or is currently below (not yet fired)
    if (c[idx] < level) return null;
    for (let i = idx; i >= Math.max(0, idx - 60); i--) {
      if (c[i] < level) return idx - i;
    }
    return null;
  }
  const lookback = Math.min(idx + 1, 260);
  const offset = idx + 1 - lookback;
  const hh = h.slice(offset, idx + 1);
  const ll = l.slice(offset, idx + 1);
  const { pivotHighs, pivotLows } = findPivots(hh, ll, 3, 3);
  const PH = pivotHighs.map((p) => ({ i: p.i + offset, val: p.val }));
  const PL = pivotLows.map((p) => ({ i: p.i + offset, val: p.val }));
  const price = c[idx];
  const avgVol20 = v.slice(Math.max(0, idx - 19), idx + 1).reduce((a, b) => a + b, 0) / Math.min(20, idx + 1);
  const volConfirm = avgVol20 > 0 && v[idx] / avgVol20 >= 1.2;
  const results = [];

  // ---- 双底 W底 (Double Bottom) ----
  // 目标价改成"用盈亏比反推"（不是量出高度的测量目标）——量出高度公式
  // （颈线+(颈线-底部)）算出来的盈亏比天生卡在1:1附近（止损到颈线的距离，
  // 跟颈线到测量目标的距离差不多大），几乎永远到不了1.5，等于白设了个
  // 门槛。现在改成：止损位是结构决定的（底部×0.98），目标价直接按盈亏比
  // 1:1.5反推出来（buy+(buy-stop)×1.5）——盈亏比不是用来"判断这笔要不要
  // 做"的过滤条件，而是用来"算这笔应该设多远的目标"的工具，所以不会再出
  // 现"形态很标准但盈亏比不够被拒绝"这种情况。
  const TARGET_RR = 1.5;
  for (let a = 0; a < PL.length; a++) {
    for (let b = a + 1; b < PL.length; b++) {
      const L1 = PL[a], L2 = PL[b];
      if (L2.i - L1.i < 8 || L2.i - L1.i > 140) continue;
      if (idx - L2.i > MAX_PATTERN_AGE) continue; // the right-side bottom must be recent, not ancient history
      if (L2.val < L1.val * 0.94 || L2.val > L1.val * 1.15) continue; // second bottom can be flat, slightly lower, OR meaningfully higher (a "higher low" double bottom is a stronger signal, not a disqualifier) — previously required near-exact symmetry (±5%), which rejected most real-world double bottoms
      const between = PH.filter((p) => p.i > L1.i && p.i < L2.i);
      if (!between.length) continue;
      const neckPt = between.reduce((m, p) => (p.val > m.val ? p : m), between[0]);
      const neckline = neckPt.val;
      const low = Math.min(L1.val, L2.val);
      if (neckline < low * 1.06) continue;
      if (price < neckline * 0.95) continue;
      const buy = neckline * 1.005;
      const stop = low * 0.98;
      const target = buy + (buy - stop) * TARGET_RR;
      const stopAfterTarget1 = (neckline + target) / 2; // 目标1减半仓之后，止损从原来的底部×0.98抬到颈线和目标1的中间点——不是直接抬到目标1本身（怕假跌破正常洗盘就被踢出局），但也不再是那个远在天边、涨了很多倍都追不上的原始止损
      const risk = ((buy - stop) / buy) * 100;
      const rrRatio = TARGET_RR; // 目标价本来就是照这个比例反推出来的，盈亏比恒等于TARGET_RR，不是算出来再检查
      const freshBars = breakoutFreshness(buy);
      results.push({
        type: "双底 W底",
        fired: freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
        confirmed: price >= buy && volConfirm && freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
        buy, stop, target, risk,
        stopAfterTarget1,
        rrRatio,
        meetsRR: true,
        support: low,
        resistance: neckline,
        reason: `两次探底约 $${fmt2(low)} 未破前低，中间颈线 $${fmt2(neckline)}。${price >= buy ? "已放量突破颈线，形态确认。" : "尚未突破颈线，等待放量确认。"}目标1按盈亏比1:${TARGET_RR}反推为 $${fmt2(target)}，到了减仓一半；减仓后止损从 $${fmt2(stop)} 抬到颈线与目标1的中间点 $${fmt2(stopAfterTarget1)}，剩余仓位持有到跌破这个新止损位为止，不设第二个硬性目标。`,
        points: [
          { i: L1.i, price: L1.val, label: "左底" },
          { i: neckPt.i, price: neckline, label: "颈线" },
          { i: L2.i, price: L2.val, label: "右底" },
        ],
      });
    }
  }

  // ---- 圆弧底 (Rounding Bottom) ----
  // 跟W底刻意分开统计：不要求两次探底对称，只要有一个明显的底部低点，之后
  // 走出一段打底/缓慢爬升的过程即可，中途不必形成第二个可辨认的局部低点。
  // 颈线定义按你的选择：打底期间（从这个底到今天）出现过的最高压力位/局部
  // 高点，不是"两底之间"这种局限定义——圆弧底本来就没有第二个底来界定"之间"。
  // 目标价公式跟W底一样，按盈亏比1:1.5反推，理由同上。
  for (let a = 0; a < PL.length; a++) {
    const BOT = PL[a];
    if (idx - BOT.i < 15 || idx - BOT.i > 160) continue; // 打底需要足够时间：太近不算数（还没来得及形成底部结构），太久远不算"今天"的机会
    // 打底期间不能出现明显跌破这个底的收盘价——否则说明真正的底在别处，这个BOT不是"这一段"的底
    let brokenLower = false;
    for (let i = BOT.i + 1; i <= idx; i++) { if (c[i] < BOT.val * 0.98) { brokenLower = true; break; } }
    if (brokenLower) continue;
    const during = PH.filter((p) => p.i > BOT.i && p.i < idx);
    if (!during.length) continue; // 打底期间至少要有过一次像样的反弹高点，才谈得上"压力位"
    const neckPt = during.reduce((m, p) => (p.val > m.val ? p : m), during[0]);
    const neckline = neckPt.val;
    if (neckline < BOT.val * 1.06) continue; // 太浅的坑不算
    if (price < neckline * 0.95) continue;
    const buy = neckline * 1.005;
    const stop = BOT.val * 0.98;
    const target = buy + (buy - stop) * TARGET_RR;
    const stopAfterTarget1 = (neckline + target) / 2;
    const risk = ((buy - stop) / buy) * 100;
    const rrRatio = TARGET_RR;
    const freshBars = breakoutFreshness(buy);
    results.push({
      type: "圆弧底",
      fired: freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
      confirmed: price >= buy && volConfirm && freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
      buy, stop, target, risk,
      stopAfterTarget1,
      rrRatio,
      meetsRR: true,
      support: BOT.val,
      resistance: neckline,
      reason: `$${fmt2(BOT.val)}附近打底后缓慢爬升，期间最高压力位（颈线）$${fmt2(neckline)}。${price >= buy ? "已放量突破颈线，形态确认。" : "尚未突破颈线，等待放量确认。"}目标1按盈亏比1:${TARGET_RR}反推为 $${fmt2(target)}，到了减仓一半；减仓后止损从 $${fmt2(stop)} 抬到颈线与目标1的中间点 $${fmt2(stopAfterTarget1)}，剩余仓位持有到跌破这个新止损位为止，不设第二个硬性目标。`,
      points: [
        { i: BOT.i, price: BOT.val, label: "底部" },
        { i: neckPt.i, price: neckline, label: "颈线" },
      ],
    });
  }

  // ---- 头肩底 (Head & Shoulders Bottom) ----
  for (let a = 0; a < PL.length - 2; a++) {
    const LS = PL[a], HEAD = PL[a + 1], RS = PL[a + 2];
    if (idx - RS.i > MAX_PATTERN_AGE) continue; // right shoulder must be recent
    if (!(HEAD.val < LS.val * 0.97 && HEAD.val < RS.val * 0.97)) continue;
    if (Math.abs(LS.val - RS.val) / LS.val > 0.08) continue;
    const neck1 = PH.filter((p) => p.i > LS.i && p.i < HEAD.i);
    const neck2 = PH.filter((p) => p.i > HEAD.i && p.i < RS.i);
    if (!neck1.length || !neck2.length) continue;
    const necklineVal = (Math.max(...neck1.map((p) => p.val)) + Math.max(...neck2.map((p) => p.val))) / 2;
    if (price < necklineVal * 0.95) continue;
    const buy = necklineVal * 1.005;
    const stop = HEAD.val * 0.98;
    const target = necklineVal + (necklineVal - HEAD.val);
    const risk = ((buy - stop) / buy) * 100;
    const freshBars = breakoutFreshness(buy);
    results.push({
      type: "头肩底",
      fired: freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
      confirmed: price >= buy && volConfirm && freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
      buy, stop, target, risk,
      support: HEAD.val,
      resistance: necklineVal,
      reason: `左肩 $${fmt2(LS.val)} / 头部 $${fmt2(HEAD.val)}（最低）/ 右肩 $${fmt2(RS.val)}，颈线约 $${fmt2(necklineVal)}。${price >= buy ? "已突破颈线确认。" : "等待突破颈线。"}`,
      points: [
        { i: LS.i, price: LS.val, label: "左肩" },
        { i: HEAD.i, price: HEAD.val, label: "头部" },
        { i: RS.i, price: RS.val, label: "右肩" },
      ],
    });
  }

  // ---- 箱体突破 (Box / Range Breakout) ----
  {
    const winBars = Math.min(90, lookback);
    const start = idx - winBars + 1;
    if (start >= offset) {
      const winH = h.slice(start, idx + 1);
      const winL = l.slice(start, idx + 1);
      const boxHighs = PH.filter((p) => p.i >= start && p.i <= idx - 3).map((p) => p.val);
      const boxLows = PL.filter((p) => p.i >= start && p.i <= idx - 3).map((p) => p.val);
      if (boxHighs.length >= 2 && boxLows.length >= 2) {
        const resistance = boxHighs.reduce((a, b) => a + b, 0) / boxHighs.length;
        const support = boxLows.reduce((a, b) => a + b, 0) / boxLows.length;
        const spread = (resistance - support) / support;
        const highsTight = Math.max(...boxHighs) / Math.min(...boxHighs) - 1 < 0.05;
        const lowsTight = Math.max(...boxLows) / Math.min(...boxLows) - 1 < 0.05;
        if (spread > 0.06 && spread < 0.35 && highsTight && lowsTight && price >= resistance * 0.95) {
          const buy = resistance * 1.005;
          const stop = support * 0.98;
          const target = resistance + (resistance - support);
          const risk = ((buy - stop) / buy) * 100;
          results.push({
            type: "箱体突破",
            fired: price >= resistance * 0.998,
            confirmed: price >= buy && volConfirm,
            buy, stop, target, risk,
            support, resistance,
            reason: `价格在 $${fmt2(support)} - $${fmt2(resistance)} 区间震荡了约${winBars}个交易日。${price >= buy ? "已放量突破箱体上轨。" : "等待放量突破上轨。"}`,
            points: [
              { i: start, price: resistance, label: "箱体上轨" },
              { i: start, price: support, label: "箱体下轨" },
            ],
          });
        }
      }
    }
  }

  // ---- 上升三角形 (Ascending Triangle) ----
  {
    const recentPH = PH.slice(-4);
    const recentPL = PL.slice(-4);
    if (recentPH.length >= 2 && recentPL.length >= 2) {
      const highsFlat = Math.max(...recentPH.map((p) => p.val)) / Math.min(...recentPH.map((p) => p.val)) - 1 < 0.04;
      let lowsRising = true;
      for (let i = 1; i < recentPL.length; i++) if (recentPL[i].val <= recentPL[i - 1].val) lowsRising = false;
      if (highsFlat && lowsRising) {
        const resistance = recentPH.reduce((a, p) => a + p.val, 0) / recentPH.length;
        const base = recentPL[0].val;
        if (price >= resistance * 0.95 && idx - recentPL[recentPL.length - 1].i <= MAX_PATTERN_AGE) {
          const buy = resistance * 1.005;
          const stop = recentPL[recentPL.length - 1].val * 0.98;
          const target = resistance + (resistance - base);
          const risk = ((buy - stop) / buy) * 100;
          const freshBars = breakoutFreshness(buy);
          results.push({
            type: "上升三角形",
            fired: freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
            confirmed: price >= buy && volConfirm && freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
            buy, stop, target, risk,
            support: recentPL[recentPL.length - 1].val,
            resistance,
            reason: `水平压力线约 $${fmt2(resistance)}，低点逐步抬高（最近低点 $${fmt2(recentPL[recentPL.length - 1].val)}）。${price >= buy ? "已放量突破压力线。" : "等待突破压力线。"}`,
            points: recentPL.map((p) => ({ i: p.i, price: p.val, label: "低点抬高" })).concat(
              recentPH.map((p) => ({ i: p.i, price: p.val, label: "水平压力" }))
            ),
          });
        }
      }
    }
  }

  // ---- V型反转 ----
  {
    const win = Math.min(30, idx);
    const seg = c.slice(idx - win, idx + 1);
    let lowIdxRel = 0;
    for (let i = 1; i < seg.length; i++) if (seg[i] < seg[lowIdxRel]) lowIdxRel = i;
    const lowIdx = idx - win + lowIdxRel;
    const preDrop = lowIdxRel >= 3 ? pctChange(seg[lowIdxRel], seg[0]) : null;
    const postRally = lowIdxRel <= seg.length - 4 ? pctChange(seg[seg.length - 1], seg[lowIdxRel]) : null;
    if (preDrop !== null && postRally !== null && preDrop <= -12 && postRally >= 10 && lowIdxRel > 2 && lowIdxRel < seg.length - 2) {
      const lowVal = c[lowIdx];
      const buy = price; // already rallying; treat current price zone as the buy area
      const stop = lowVal * 0.98;
      const target = c[idx - win] > price ? c[idx - win] : price * 1.15;
      const risk = ((buy - stop) / buy) * 100;
      if (risk > 0 && risk < 20) {
        results.push({
          type: "V型反转",
          fired: true,
          confirmed: volConfirm,
          buy, stop, target, risk,
          support: lowVal,
          resistance: c[idx - win],
          reason: `急跌约${Math.abs(preDrop).toFixed(1)}%后，在 $${fmt2(lowVal)} 附近快速反弹约${postRally.toFixed(1)}%，情绪逆转迹象明显。`,
          points: [
            { i: idx - win, price: c[idx - win], label: "下跌起点" },
            { i: lowIdx, price: lowVal, label: "V型底" },
          ],
        });
      }
    }
  }

  // ---- Cup with Handle ----
  for (let a = 0; a < PH.length; a++) {
    const A = PH[a];
    const laterLows = PL.filter((p) => p.i > A.i);
    for (const B of laterLows) {
      const depth = (A.val - B.val) / A.val;
      if (depth < 0.12 || depth > 0.5) continue;
      const laterHighs = PH.filter((p) => p.i > B.i && p.val >= A.val * 0.93);
      if (!laterHighs.length) continue;
      const C = laterHighs[0];
      if (C.i - A.i < 20 || C.i - A.i > 220) continue;
      if (idx - C.i < 3 || idx - C.i > 25) continue;
      const handleH = Math.max(...h.slice(C.i, idx + 1));
      const handleL = Math.min(...l.slice(C.i, idx + 1));
      const handleDepth = (handleH - handleL) / handleH;
      if (handleDepth > 0.15) continue;
      const handleVol = v.slice(C.i, idx + 1).reduce((s, x) => s + x, 0) / (idx - C.i + 1);
      if (handleVol > avgVol20 * 1.15) continue;
      const buy = handleH * 1.005;
      if (price < buy * 0.96) continue;
      const stop = handleL * 0.98;
      const target = buy + (A.val - B.val);
      const risk = ((buy - stop) / buy) * 100;
      results.push({
        type: "Cup with Handle",
        fired: price >= handleH * 0.998,
        confirmed: price >= buy && volConfirm,
        buy, stop, target, risk,
        support: handleL,
        resistance: handleH,
        reason: `杯部从 $${fmt2(A.val)} 下探至 $${fmt2(B.val)} 后修复，柄部窄幅缩量回调 $${fmt2(handleL)}-$${fmt2(handleH)}。${price >= buy ? "已突破柄部高点确认。" : "等待突破柄部高点。"}`,
        points: [
          { i: A.i, price: A.val, label: "杯左沿" },
          { i: B.i, price: B.val, label: "杯底" },
          { i: C.i, price: C.val, label: "杯右沿" },
        ],
      });
      break;
    }
  }

  // ---- 老鸭头 (Duck Head: rounding bottom + washout + MA5/10 golden cross MA60) ----
  {
    const ma5 = sma(c, 5), ma10 = sma(c, 10), ma60 = sma(c, 60);
    if (idx >= 60) {
      const win = l.slice(Math.max(0, idx - 90), idx + 1);
      if (win.length >= 60) {
        const t1 = win.slice(0, Math.floor(win.length / 3)).reduce((a, b) => a + b, 0) / Math.floor(win.length / 3);
        const t2seg = win.slice(Math.floor(win.length / 3), Math.floor((2 * win.length) / 3));
        const t2 = t2seg.reduce((a, b) => a + b, 0) / t2seg.length;
        const t3seg = win.slice(Math.floor((2 * win.length) / 3));
        const t3 = t3seg.reduce((a, b) => a + b, 0) / t3seg.length;
        const rounding = t2 < t1 * 0.95 && t3 > t2 * 1.03;
        let goldenCrossRecent = false;
        for (let i = Math.max(1, idx - 5); i <= idx; i++) {
          if (ma5[i] !== null && ma60[i] !== null && ma5[i - 1] !== null && ma60[i - 1] !== null) {
            if (ma5[i] > ma60[i] && ma5[i - 1] <= ma60[i - 1]) goldenCrossRecent = true;
          }
        }
        if (rounding && goldenCrossRecent) {
          const buyPivot = Math.max(...h.slice(idx - 10, idx));
          const buy = buyPivot * 1.005;
          const lowRecent = Math.min(...l.slice(idx - 10, idx + 1));
          const stop = lowRecent * 0.98;
          const target = buy + (buy - stop) * 2;
          const risk = ((buy - stop) / buy) * 100;
          if (price >= buy * 0.95) {
            results.push({
              type: "老鸭头",
              fired: price >= buy * 0.998,
              confirmed: price >= buy && volConfirm,
              buy, stop, target, risk,
              support: lowRecent,
              resistance: buyPivot,
              reason: `圆弧筑底后经历洗盘，MA5/MA10 近期上穿 MA60 形成金叉（"鸭嘴张开"）。${price >= buy ? "已突破近期高点确认。" : "等待突破近期高点。"}`,
              points: [],
            });
          }
        }
      }
    }
  }

  // ---- 黄金坑 (Golden Pit) ----
  {
    const win = Math.min(idx, 40);
    let rimIdx = null, rimVal = null, pitIdx = null, pitVal = Infinity;
    for (let i = idx - win; i <= idx; i++) {
      if (i < 1) continue;
      const drop5 = i >= 5 ? pctChange(c[i], c[i - 5]) : 0;
      if (drop5 <= -15 && c[i - 5] > (rimVal || 0)) { rimIdx = i - 5; rimVal = c[i - 5]; }
      if (c[i] < pitVal) { pitVal = c[i]; pitIdx = i; }
    }
    if (rimIdx !== null && pitIdx !== null && pitIdx > rimIdx && pitVal < rimVal * 0.87) {
      const buy = rimVal * 1.005;
      const stop = pitVal * 0.98;
      const target = buy + (rimVal - pitVal);
      const risk = ((buy - stop) / buy) * 100;
      if (price >= buy * 0.95) {
        results.push({
          type: "黄金坑",
          fired: price >= buy * 0.998,
          confirmed: price >= buy && volConfirm,
          buy, stop, target, risk,
          support: pitVal,
          resistance: rimVal,
          reason: `急跌无量筑坑，坑底约 $${fmt2(pitVal)}，坑沿约 $${fmt2(rimVal)}。${price >= buy ? "已放量突破坑沿站上，坑修复确认。" : "等待放量突破坑沿。"}`,
          points: [
            { i: rimIdx, price: rimVal, label: "坑沿" },
            { i: pitIdx, price: pitVal, label: "坑底" },
          ],
        });
      }
    }
  }

  // ---- 仙人指路 (long upper-wick test, then breakout above it) ----
  {
    const win = Math.min(idx, 20);
    for (let i = idx - win; i < idx; i++) {
      if (i < 1) continue;
      const range = h[i] - l[i];
      if (range <= 0) continue;
      const upperWick = h[i] - Math.max(o[i], c[i]);
      const wickRatio = upperWick / range;
      const isLocalHigh = h[i] === Math.max(...h.slice(Math.max(0, i - 3), Math.min(h.length, i + 4)));
      if (wickRatio >= 0.5 && isLocalHigh && price > h[i]) {
        const buy = h[i] * 1.003;
        const stop = Math.min(l[i], l[idx]) * 0.98;
        const target = buy + (h[i] - Math.min(...l.slice(Math.max(0, i - 10), i)));
        const risk = ((buy - stop) / buy) * 100;
        results.push({
          type: "仙人指路",
          fired: true,
          confirmed: price >= buy && volConfirm,
          buy, stop, target, risk,
          support: stop / 0.98,
          resistance: h[i],
          reason: `上升趋势中出现长上影线试盘（当日测试 $${fmt2(h[i])} 后回落），随后价格突破该高点，主力试盘后确认拉升。`,
          points: [{ i, price: h[i], label: "试盘高点" }],
        });
        break;
      }
    }
  }

  // ---- 红三兵 (Three White Soldiers) ----
  if (idx >= 12) {
    const i0 = idx - 2, i1 = idx - 1, i2 = idx;
    const allUp = [i0, i1, i2].every((i) => c[i] > o[i]);
    const risingCloses = c[i2] > c[i1] && c[i1] > c[i0];
    const nearLow = c[i0] <= Math.min(...c.slice(idx - 12, idx - 2)) * 1.1;
    if (allUp && risingCloses && nearLow) {
      const buy = c[i2] * 1.003;
      const stop = Math.min(l[i0], l[i1], l[i2]) * 0.98;
      const target = buy + (buy - stop) * 2;
      const risk = ((buy - stop) / buy) * 100;
      if (price >= buy * 0.95) {
        results.push({
          type: "红三兵",
          fired: price >= buy * 0.998,
          confirmed: price >= buy && volConfirm,
          buy, stop, target, risk,
          support: stop / 0.98,
          resistance: c[i2],
          reason: `低位连续三根实体递增的阳线（$${fmt2(c[i0])} → $${fmt2(c[i1])} → $${fmt2(c[i2])}），底部确立信号。`,
          points: [{ i: i0, price: l[i0], label: "红三兵起点" }],
        });
      }
    }
  }

  // ---- 均线多头排列 (MA bullish stack) ----
  {
    const ma5 = sma(c, 5), ma10 = sma(c, 10), ma20 = sma(c, 20);
    if (ma5[idx] !== null && ma10[idx] !== null && ma20[idx] !== null && ma5[idx - 5] !== null) {
      const stacked = ma5[idx] > ma10[idx] && ma10[idx] > ma20[idx];
      const allRising = ma5[idx] > ma5[idx - 5] && ma10[idx] > ma10[idx - 5] && ma20[idx] > ma20[idx - 5];
      if (stacked && allRising) {
        const buy = price;
        const stop = ma20[idx] * 0.98;
        const recentLow = Math.min(...l.slice(Math.max(0, idx - 20), idx + 1));
        const target = buy + (buy - recentLow);
        const risk = ((buy - stop) / buy) * 100;
        if (risk > 0 && risk < 15) {
          results.push({
            type: "均线多头排列",
            fired: true,
            confirmed: volConfirm,
            buy, stop, target, risk,
            support: ma20[idx],
            resistance: Math.max(...h.slice(Math.max(0, idx - 10), idx + 1)),
            reason: `短中期均线依次向上排列（MA5>MA10>MA20，且均线本身都在上行），趋势健康。`,
            points: [],
          });
        }
      }
    }
  }

  // ---- 跳空反弹企稳 (Gap-up Stabilization within a prior downtrend) ----
  // e.g. MRVL-style setup: stock was making lower lows, then gapped up hard on
  // a green day, and has held above that gap-day's low since — a defined-risk
  // "is this the low" trade using the gap low (or MA20) as the stop and the
  // next moving average / resistance as the first target.
  {
    const ma20full = sma(c, 20);
    const ma50full = sma(c, 50);
    for (let i = idx; i >= Math.max(11, idx - MAX_PATTERN_AGE); i--) {
      if (c[i - 1] <= 0) continue;
      const gapPct = ((o[i] - c[i - 1]) / c[i - 1]) * 100;
      if (gapPct < 3 || c[i] <= o[i]) continue; // needs a real gap-up on a green day
      const priorLow1 = Math.min(...l.slice(Math.max(0, i - 20), Math.max(1, i - 10)));
      const priorLow2 = Math.min(...l.slice(Math.max(0, i - 10), i));
      const wasDowntrend = priorLow2 <= priorLow1 * 1.01; // was still making lower/equal lows into the gap
      if (!wasDowntrend) continue;
      const gapLow = l[i];
      const heldSince = Math.min(...l.slice(i, idx + 1)) >= gapLow * 0.98; // hasn't been undercut since
      if (!heldSince) continue;
      const ma20now = ma20full[idx];
      const stop = ma20now !== null ? Math.min(gapLow, ma20now) * 0.99 : gapLow * 0.98;
      const target = ma50full[idx] !== null && ma50full[idx] > price ? ma50full[idx] : price * 1.15;
      const buy = price;
      const risk = ((buy - stop) / buy) * 100;
      if (risk > 0 && risk < 15 && target > buy) {
        results.push({
          type: "跳空反弹企稳",
          fired: true,
          confirmed: volConfirm || c[idx] > c[idx - 1],
          buy, stop, target, risk,
          support: gapLow,
          resistance: target,
          reason: `此前持续创新低，${idx - i}个交易日前跳空高开约${gapPct.toFixed(1)}%止跌，此后价格未再跌破跳空低点 $${fmt2(gapLow)}，短期企稳形成小平台。止损参考跳空低点/MA20，目标看向 MA50 附近 $${fmt2(target)}（突破后可看更高）。`,
          points: [{ i, price: gapLow, label: "跳空低点" }],
        });
      }
      break; // only take the most recent qualifying gap
    }
  }

  // ---- 弹簧结构 (Wyckoff Spring: false breakdown below support, quick reclaim) ----
  {
    const supportCandidates = PL.filter((p) => p.i < idx - 5 && p.i > idx - MAX_PATTERN_AGE);
    if (supportCandidates.length) {
      const supportLevel = supportCandidates[supportCandidates.length - 1].val;
      for (let i = idx; i >= Math.max(1, idx - 10); i--) {
        const undercut = l[i] < supportLevel * 0.995 && l[i] > supportLevel * 0.94; // undercut but not a real breakdown
        if (!undercut) continue;
        const closedBackAbove = c[idx] > supportLevel * 1.002;
        if (!closedBackAbove) continue;
        const springLow = Math.min(...l.slice(i, idx + 1));
        const buy = price;
        const stop = springLow * 0.98;
        const nearestRes = PH.filter((p) => p.val > price).sort((a, b) => a.val - b.val)[0];
        const target = nearestRes ? nearestRes.val : buy + (buy - stop) * 2;
        const risk = ((buy - stop) / buy) * 100;
        if (risk > 0 && risk < 12 && target > buy) {
          results.push({
            type: "弹簧结构 Spring",
            fired: true,
            confirmed: volConfirm || c[idx] > c[idx - 1],
            buy, stop, target, risk,
            support: springLow,
            resistance: target,
            reason: `价格短暂跌破支撑位 $${fmt2(supportLevel)}（假跌破，${idx - i}日前），随后迅速收回站上，是典型的洗盘挖坑陷阱反转（Wyckoff Spring）。止损设在假跌破低点下方。`,
            points: [{ i, price: springLow, label: "假跌破低点" }],
          });
        }
        break;
      }
    }
  }

  // ---- 旗形突破 (Flag / Pennant Breakout) ----
  {
    const poleWin = 12, flagWin = 8;
    if (idx >= poleWin + flagWin) {
      const poleStart = idx - flagWin - poleWin;
      const poleGain = pctChange(c[idx - flagWin], c[poleStart]);
      if (poleGain >= 15) {
        const flagH = Math.max(...h.slice(idx - flagWin, idx + 1));
        const flagL = Math.min(...l.slice(idx - flagWin, idx + 1));
        const flagRangePct = ((flagH - flagL) / flagL) * 100;
        const flagVol = v.slice(idx - flagWin, idx + 1).reduce((a, b) => a + b, 0) / (flagWin + 1);
        const poleVol = v.slice(poleStart, idx - flagWin).reduce((a, b) => a + b, 0) / poleWin;
        const tightAndDry = flagRangePct < poleGain * 0.4 && flagVol < poleVol * 0.85;
        if (tightAndDry && price >= flagH * 0.97) {
          const buy = flagH * 1.005;
          const stop = flagL * 0.98;
          const target = buy + (c[idx - flagWin] - c[poleStart]); // measured move = flagpole height
          const risk = ((buy - stop) / buy) * 100;
          const freshBars = breakoutFreshness(buy);
          if (risk > 0 && risk < 12) {
            results.push({
              type: "旗形突破 Flag",
              fired: freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
              confirmed: price >= buy && volConfirm && freshBars !== null && freshBars <= FRESH_BREAKOUT_BARS,
              buy, stop, target, risk,
              support: flagL,
              resistance: flagH,
              reason: `此前约${poleWin}日内急涨 ${poleGain.toFixed(1)}%（旗杆），随后缩量窄幅整理形成旗面（区间 $${fmt2(flagL)}-$${fmt2(flagH)}）。${price >= buy ? "已放量突破旗面延续原趋势。" : "等待放量突破旗面高点。"}`,
              points: [
                { i: poleStart, price: c[poleStart], label: "旗杆起点" },
                { i: idx - flagWin, price: c[idx - flagWin], label: "旗杆顶" },
              ],
            });
          }
        }
      }
    }
  }

  // ---- 回踩确认买点 (Breakout Retest) ----
  {
    const brokenRes = PH.filter((p) => p.i < idx - 3 && p.i > idx - MAX_PATTERN_AGE && p.val < price * 1.15);
    for (const res of brokenRes.slice(-3)) {
      let brokeIdx = -1;
      for (let i = res.i + 1; i <= idx; i++) {
        if (c[i] > res.val * 1.01) { brokeIdx = i; break; }
      }
      if (brokeIdx === -1 || idx - brokeIdx > MAX_PATTERN_AGE) continue;
      const afterBreak = c.slice(brokeIdx, idx + 1);
      const lowAfter = Math.min(...l.slice(brokeIdx, idx + 1));
      const retested = lowAfter <= res.val * 1.03 && lowAfter >= res.val * 0.97;
      const heldOnRetest = Math.min(...afterBreak) >= res.val * 0.97;
      const bouncingNow = c[idx] > c[idx - 1] && c[idx] > res.val;
      if (retested && heldOnRetest && bouncingNow) {
        const buy = price;
        const stop = res.val * 0.97;
        const target = buy + (buy - stop) * 2;
        const risk = ((buy - stop) / buy) * 100;
        if (risk > 0 && risk < 10) {
          results.push({
            type: "回踩确认买点",
            fired: true,
            confirmed: volConfirm || c[idx] > c[idx - 1],
            buy, stop, target, risk,
            support: res.val,
            resistance: target,
            reason: `价格此前放量突破 $${fmt2(res.val)}，随后回踩测试该位置但未有效跌破，现重新转强，压力位转支撑确认，比直接追突破更稳健。`,
            points: [{ i: res.i, price: res.val, label: "原压力位" }],
          });
        }
        break;
      }
    }
  }

  // ---- K线反转确认：锤子线 / 看涨吞没 (at support/MA) ----
  {
    const ma20now = sma(c, 20)[idx];
    const ma50now = sma(c, 50)[idx];
    const nearSupport =
      (ma20now !== null && Math.abs(l[idx] - ma20now) / ma20now < 0.02) ||
      (ma50now !== null && Math.abs(l[idx] - ma50now) / ma50now < 0.02) ||
      PL.some((p) => p.i > idx - 15 && Math.abs(l[idx] - p.val) / p.val < 0.02);
    if (nearSupport) {
      const range = h[idx] - l[idx];
      const body = Math.abs(c[idx] - o[idx]);
      const lowerWick = Math.min(o[idx], c[idx]) - l[idx];
      const isHammer = range > 0 && lowerWick / range > 0.55 && body / range < 0.35 && c[idx] > o[idx];
      const isEngulfing = c[idx] > o[idx] && o[idx] <= c[idx - 1] && c[idx] >= o[idx - 1] && c[idx - 1] < o[idx - 1];
      if ((isHammer || isEngulfing) && v[idx] >= avgVol20 * 0.9) {
        const buy = h[idx] * 1.003;
        const stop = l[idx] * 0.98;
        const target = buy + (buy - stop) * 2;
        const risk = ((buy - stop) / buy) * 100;
        if (risk > 0 && risk < 10 && price >= buy * 0.96) {
          results.push({
            type: isHammer ? "锤子线反转" : "看涨吞没反转",
            fired: price >= buy * 0.998,
            confirmed: price >= buy && volConfirm,
            buy, stop, target, risk,
            support: l[idx],
            resistance: buy / 1.003,
            reason: `在均线/前低支撑附近出现${isHammer ? "长下影线锤子线" : "看涨吞没"}反转信号，且成交量不弱于均量，短线反转确认度较高。`,
            points: [{ i: idx, price: l[idx], label: isHammer ? "锤子线" : "吞没起点" }],
          });
        }
      }
    }
  }

  // ---- 缩量回踩买入法 (volume-dry pullback to rising MA) ----
  {
    const ma20 = sma(c, 20);
    if (ma20[idx] !== null && ma20[idx - 10] !== null && ma20[idx] > ma20[idx - 10]) {
      let pulledBack = false, pullbackLow = Infinity, pullbackVolOk = true;
      for (let i = idx - 5; i <= idx; i++) {
        if (i < 1 || ma20[i] === null) continue;
        if (l[i] <= ma20[i] * 1.02 && l[i] >= ma20[i] * 0.95) {
          pulledBack = true;
          pullbackLow = Math.min(pullbackLow, l[i]);
          if (v[i] > avgVol20 * 0.9) pullbackVolOk = false;
        }
      }
      const reboundToday = c[idx] > o[idx] && c[idx] > c[idx - 1];
      if (pulledBack && pullbackVolOk && reboundToday) {
        const buy = Math.max(...h.slice(idx - 3, idx + 1)) * 1.003;
        const stop = pullbackLow * 0.98;
        const target = buy + (buy - stop) * 2;
        const risk = ((buy - stop) / buy) * 100;
        if (price >= buy * 0.95 && risk > 0 && risk < 12) {
          results.push({
            type: "缩量回踩买入法",
            fired: price >= buy * 0.998,
            confirmed: price >= buy && volConfirm,
            buy, stop, target, risk,
            support: pullbackLow,
            resistance: buy / 1.003,
            reason: `上升趋势中缩量回踩至上升的 MA20 附近（$${fmt2(pullbackLow)}），量能萎缩后今日反弹，健康的洗盘特征。`,
            points: [],
          });
        }
      }
    }
  }

  // ---- M头 / 双顶 (warning, not a buy setup) ----
  const warnResults = [];
  function breakdownFreshness(level) {
    if (c[idx] > level) return null;
    for (let i = idx; i >= Math.max(0, idx - 60); i--) {
      if (c[i] > level) return idx - i;
    }
    return null;
  }
  for (let a = 0; a < PH.length; a++) {
    for (let b = a + 1; b < PH.length; b++) {
      const H1 = PH[a], H2 = PH[b];
      if (H2.i - H1.i < 8 || H2.i - H1.i > 140) continue;
      if (idx - H2.i > MAX_PATTERN_AGE) continue; // right-side top must be recent
      if (Math.abs(H2.val - H1.val) / H1.val > 0.05) continue;
      const between = PL.filter((p) => p.i > H1.i && p.i < H2.i);
      if (!between.length) continue;
      const neckPt = between.reduce((m, p) => (p.val < m.val ? p : m), between[0]);
      const neckline = neckPt.val;
      const top = Math.max(H1.val, H2.val);
      if (neckline > top * 0.94) continue;
      if (price > neckline * 1.06) continue;
      const breakBars = breakdownFreshness(neckline);
      const freshBreakdown = breakBars !== null && breakBars <= FRESH_BREAKOUT_BARS;
      warnResults.push({
        type: "M头 (双顶)",
        fired: freshBreakdown || (price > neckline && price <= neckline * 1.02),
        breakdown: freshBreakdown,
        top,
        neckline,
        reason: `两次冲高至约 $${fmt2(top)} 受阻回落，颈线支撑约 $${fmt2(neckline)}。${freshBreakdown ? "已跌破颈线，顶部形态确认，建议规避或减仓。" : "尚未跌破颈线，留意破位风险，暂不建议追高。"}`,
        points: [
          { i: H1.i, price: H1.val, label: "左顶" },
          { i: neckPt.i, price: neckline, label: "颈线" },
          { i: H2.i, price: H2.val, label: "右顶" },
        ],
      });
    }
  }

  results.sort((a, b) => (a.risk ?? 999) - (b.risk ?? 999));
  return { buyPatterns: results, warnPatterns: warnResults };
}
function fmt2(n) { return Number(n).toFixed(2); }

// ---------- unified quant strategy engine: wraps the 6-strategy taxonomy
// (VCP breakout / cup-with-handle / pullback-continuation for uptrends;
// double-bottom / bottom-reversal-checklist / spring for downtrend reversals)
// into one call the automated scanner uses. Reuses the existing pattern
// detectors rather than re-implementing them — same underlying market
// behavior (convergence -> supply dry-up -> trigger -> expansion), different
// entry point in the trend. ----------
// ---------- gap-aware target refinement: real resistance (an unfilled gap, or
// the prior swing/52-week high) is a more realistic first target than a pure
// measured-move calculation. Returns target1 (nearest real resistance below
// the raw measured target, if any) and target2 (the further one, for the
// second partial exit). ----------
function refineTargetsWithGaps(dates, c, h, l, o, idx, buy, stop, measuredTarget) {
  const price = c[idx];
  const lookback = Math.min(idx, 250);
  const start = idx - lookback;
  const upGaps = [];
  for (let i = Math.max(1, start); i <= idx; i++) {
    if (c[i - 1] <= 0) continue;
    const gapPct = ((o[i] - c[i - 1]) / c[i - 1]) * 100;
    if (gapPct < 2) continue; // only unfilled up-gaps are useful as resistance/target
    const gapBottom = c[i - 1], gapTop = o[i];
    if (gapBottom <= price) continue; // only relevant if the gap sits above current price
    let filled = false;
    for (let j = i + 1; j <= idx; j++) {
      if (l[j] <= gapTop && h[j] >= gapBottom) { filled = true; break; }
    }
    if (!filled) upGaps.push(gapTop);
  }
  upGaps.sort((a, b) => a - b);
  const nearestGap = upGaps.find((g) => g > buy) || null;
  const high52 = Math.max(...h.slice(Math.max(0, idx - 251), idx + 1));
  const risk = buy - stop;

  // only swap in a gap-based target if it STILL clears a sane reward/risk bar
  // — a nearby gap that would gut the trade's reward/risk ratio isn't a
  // better target, it's just a closer number. This is what was quietly
  // causing most non-cup/spring strategies to fail the final R:R gate and
  // never fire at all: the "more realistic" gap target was often so close
  // that almost nothing survived.
  let target1 = measuredTarget;
  if (nearestGap && nearestGap > buy * 1.02 && nearestGap < measuredTarget && risk > 0) {
    const impliedRR = (nearestGap - buy) / risk;
    if (impliedRR >= 1.5) target1 = nearestGap;
  }

  // target2: prefer a SECOND real resistance level above target1 (another
  // unfilled gap further out) over jumping straight to the 52-week high —
  // the 52-week high is only used as a fallback when nothing closer exists,
  // not as an automatic default.
  const secondGap = upGaps.find((g) => g > target1 * 1.02) || null;
  let target2 = measuredTarget;
  if (secondGap && secondGap > target1 * 1.02) target2 = secondGap;
  else if (high52 > target1 * 1.02) target2 = high52;
  if (target2 < target1) target2 = target1 * 1.1;
  return { target1, target2 };
}

// ---------- Quant strategy: 长期三角收敛突破 (Long-horizon triangle
// convergence breakout) — distinct from the tighter/faster VCP strategy: this
// looks for a multi-MONTH consolidation (flattening/descending resistance +
// rising support, i.e. a symmetrical or descending triangle/wedge) where the
// recent trading range has visibly compressed versus a few months back, then
// a volume breakout of that range. This is what a slow, large-cap style
// consolidation (playing out over months, not weeks) looks like. ----------
function computeLongTermConvergenceAt(c, h, l, v, idx, totalLookback) {
  if (idx < totalLookback) return null;
  const lookback = Math.min(idx + 1, totalLookback);
  const offset = idx + 1 - lookback;
  const { pivotHighs, pivotLows } = findPivots(h.slice(offset, idx + 1), l.slice(offset, idx + 1), 5, 5);
  const PH = pivotHighs.map((p) => ({ i: p.i + offset, val: p.val }));
  const PL = pivotLows.map((p) => ({ i: p.i + offset, val: p.val }));
  if (PH.length < 3 || PL.length < 3) return null;
  const recentPH = PH.slice(-4);
  const recentPL = PL.slice(-4);

  let descendingOrFlatRes = true;
  for (let i = 1; i < recentPH.length; i++) if (recentPH[i].val > recentPH[i - 1].val * 1.03) descendingOrFlatRes = false;
  let risingSupport = true;
  for (let i = 1; i < recentPL.length; i++) if (recentPL[i].val < recentPL[i - 1].val * 0.99) risingSupport = false;
  if (!descendingOrFlatRes || !risingSupport) return null;

  // compare a "recent" slice against an "earlier" slice, both scaled to the
  // overall lookback so this works whether the whole consolidation took 6
  // weeks or the better part of a year
  const recentBars = Math.max(15, Math.round(totalLookback * 0.15));
  const earlierStart = Math.round(totalLookback * 0.7);
  const earlierEnd = Math.round(totalLookback * 0.45);
  if (idx - earlierStart < 0) return null;
  const recentRange = Math.max(...h.slice(idx - recentBars + 1, idx + 1)) - Math.min(...l.slice(idx - recentBars + 1, idx + 1));
  const earlierRange = Math.max(...h.slice(idx - earlierStart, idx - earlierEnd)) - Math.min(...l.slice(idx - earlierStart, idx - earlierEnd));
  if (!(earlierRange > 0 && recentRange < earlierRange * 0.65)) return null;

  const pivot = Math.max(...recentPH.map((p) => p.val));
  const base = Math.min(...recentPL.map((p) => p.val));
  const price = c[idx];
  const avgVol50 = v.slice(Math.max(0, idx - 49), idx + 1).reduce((a, b) => a + b, 0) / Math.min(50, idx + 1);
  const volRatio = avgVol50 > 0 ? v[idx] / avgVol50 : null;
  const fired = price >= pivot * 0.998 && volRatio !== null && volRatio >= 1.3;
  const stop = base * 0.97;
  const target = pivot + (pivot - base);
  const compressionPct = (recentRange / earlierRange) * 100;

  return {
    strategy: "长期三角收敛突破",
    fired,
    buy: price,
    lookbackUsed: totalLookback,
    pivot, stop, target, base, volRatio, compressionPct,
    points: [
      ...recentPH.map((p) => ({ i: p.i, price: p.val, label: "压力点" })),
      ...recentPL.map((p) => ({ i: p.i, price: p.val, label: "支撑点" })),
    ],
    reason: `近${totalLookback}日形成大级别收敛结构，近期波动区间收窄至更早期的${compressionPct.toFixed(0)}%。${fired ? `今日放量突破压力位 $${fmt2(pivot)}。` : `等待放量突破压力位 $${fmt2(pivot)}。`}`,
  };
}

// same idea as the VCP adapter: a multi-month consolidation can take
// anywhere from ~6 weeks to the better part of a year to finish tightening,
// so try several overall durations and keep the strongest match.
function computeLongTermConvergence(c, h, l, v, idx) {
  const windows = [90, 150, 220, 320];
  let best = null;
  for (const w of windows) {
    const result = computeLongTermConvergenceAt(c, h, l, v, idx, w);
    if (!result) continue;
    if (!best || (result.fired && !best.fired) || (result.fired === best.fired && result.compressionPct < best.compressionPct)) {
      best = result;
    }
  }
  return best;
}


function computeQuantStrategies(dates, o, c, h, l, v, idx) {
  const results = [];

  const vcp = computeVCPStrategy(c, h, l, v, idx);
  if (vcp && vcp.fired) {
    results.push({ strategy: "VCP波动收敛突破", bucket: "uptrend", buy: c[idx], stop: vcp.stop, target: vcp.target, reason: vcp.reason, points: vcp.points });
  }

  const maReversal = computeMAReversalBreakout(c, h, l, v, idx);
  if (maReversal && maReversal.fired) {
    results.push({ strategy: maReversal.strategy, bucket: "downtrend_reversal", buy: maReversal.buy, stop: maReversal.stop, target: maReversal.target, skipRRGate: true, stopCase: maReversal.stopCase, reason: maReversal.reason, points: maReversal.points, trailAnchorPeriod: maReversal.trailAnchorPeriod, dynamicStop: true, bothMAFired: !!maReversal.bothMAFired, secondaryMAStrategy: maReversal.secondaryMAStrategy || null, secondaryMAStop: maReversal.secondaryMAStop || null });
  }

  const platformBreakout = computeMAPlatformBreakout(c, h, l, v, idx);
  if (platformBreakout && platformBreakout.fired) {
    results.push({ strategy: "平台整理均线多头突破", bucket: "uptrend", buy: platformBreakout.buy, stop: platformBreakout.stop, target: platformBreakout.target, reason: platformBreakout.reason, points: platformBreakout.points, trailAnchorPeriod: platformBreakout.trailAnchorPeriod });
  }

  // ---- deprioritized for now (kept here, commented out, not deleted) ----
  // per your instruction: focus down to the VCP family + cup&handle + W底 +
  // bottom-reversal-checklist while those get validated one at a time. These
  // three can come back into the active roster later.
  // const longConv = computeLongTermConvergence(c, h, l, v, idx);
  // if (longConv && longConv.fired) {
  //   results.push({ strategy: "长期三角收敛突破", bucket: "uptrend", buy: longConv.buy, stop: longConv.stop, target: longConv.target, reason: longConv.reason, points: longConv.points });
  // }

  const patterns = detectClassicPatterns(dates, o, c, h, l, v, idx);
  // note: using "fired" (broke the trigger level recently) rather than the
  // stricter "confirmed" (also requires that exact day's volume to spike) —
  // the market rarely matches every criterion at once, and requiring same-day
  // volume confirmation on top of a real breakout was filtering out too many
  // otherwise-valid setups. "fired" is the ~80-90% match bar we want.
  const cup = patterns.buyPatterns.find((p) => p.type === "Cup with Handle" && p.fired);
  if (cup) results.push({ strategy: "杯柄形态突破", bucket: "uptrend", buy: cup.buy, stop: cup.stop, target: cup.target, reason: cup.reason, points: cup.points });

  // const pullback = patterns.buyPatterns.find((p) => p.type === "缩量回踩买入法" && p.fired);
  // if (pullback) results.push({ strategy: "缩量回踩买点", bucket: "uptrend", buy: pullback.buy, stop: pullback.stop, target: pullback.target, reason: pullback.reason, points: pullback.points });

  // W底 (double bottom reversal) — back to the plain pattern definition: two
  // bottoms, the second one doesn't undercut the first, neckline breakout
  // confirms the reversal. Dropped the MA50-reclaim co-requirement from the
  // previous version — that combo signal is a good idea to test SEPARATELY
  // later, but bolting it onto this strategy wasn't what you described for
  // "W底" and was likely part of why so few of these ever fired.
  const doubleBottom = patterns.buyPatterns.find((p) => p.type === "双底 W底" && p.fired);
  if (doubleBottom) {
    results.push({
      strategy: "W底反转",
      bucket: "downtrend_reversal",
      buy: doubleBottom.buy,
      stop: doubleBottom.stop,
      target: doubleBottom.target,
      stopAfterTarget1: doubleBottom.stopAfterTarget1,
      reason: doubleBottom.reason,
      points: doubleBottom.points,
      skipRRGate: true, // 目标价是按盈亏比1:1.5反推出来的（不是量出高度算出来再检查），不需要也不该再走一遍标准RR门槛或缺口精修
      dynamicStop: false, // 止损是固定的结构性止损，不是逐日重算的均线
      noTrailAfterTarget: true, // 减半仓止盈后，止损从底部×0.98抬到颈线/目标1中间点（见stopAfterTarget1），不切换成MA50移动止损
    });
  }

  // 圆弧底反转 (rounding bottom) — 跟W底分开统计胜率：不要求两次探底，单个
  // 底部+打底期间最高压力位（颈线）突破即可。同一段结构如果恰好两个都满足
  // 条件，两个会分别触发——这本身就是"多重确认"，会被UI标记出来。
  const roundingBottom = patterns.buyPatterns.find((p) => p.type === "圆弧底" && p.fired);
  if (roundingBottom) {
    results.push({
      strategy: "圆弧底反转",
      bucket: "downtrend_reversal",
      buy: roundingBottom.buy,
      stop: roundingBottom.stop,
      target: roundingBottom.target,
      stopAfterTarget1: roundingBottom.stopAfterTarget1,
      reason: roundingBottom.reason,
      points: roundingBottom.points,
      skipRRGate: true,
      dynamicStop: false,
      noTrailAfterTarget: true,
    });
  }

  // const spring = patterns.buyPatterns.find((p) => p.type === "弹簧结构 Spring" && p.fired);
  // if (spring) results.push({ strategy: "弹簧结构反转", bucket: "downtrend_reversal", buy: spring.buy, stop: spring.stop, target: spring.target, reason: spring.reason, points: spring.points });

  const bottomChecklist = computeBottomReversalChecklist(c, h, l, v, o, idx);
  if (bottomChecklist && bottomChecklist.verdictClass === "buy" && bottomChecklist.buy && bottomChecklist.stop) {
    results.push({
      strategy: "底部反转六问清单",
      bucket: "downtrend_reversal",
      buy: bottomChecklist.buy,
      stop: bottomChecklist.stop,
      target: bottomChecklist.target,
      reason: bottomChecklist.verdict,
      points: [
        { i: idx, price: bottomChecklist.recentLow, label: "近期低点" },
        { i: idx, price: bottomChecklist.resistance, label: "压力位" },
      ],
    });
  }

  // gap-aware target refinement: swap in a real unfilled gap / prior 52-week
  // high as target1/target2 instead of a pure measured-move number, for every
  // strategy above (this is the "MU-style" gap target you pointed out).
  // 跳过 skipRRGate 策略（均线反转上穿）——它的目标1是固定的+20%，不是缺口/
  // 测量目标，不应该被这里的缺口逻辑改掉。
  results.forEach((r) => {
    if (r.skipRRGate) return;
    const refined = refineTargetsWithGaps(dates, c, h, l, o, idx, r.buy, r.stop, r.target);
    r.target = refined.target1;
    r.target2 = refined.target2;
  });

  // second line of defense: never let a strategy with broken economics (target
  // not meaningfully above entry, stop not meaningfully below it, OR a
  // reward/risk ratio that isn't actually worth the trade) through to the
  // quant engine, regardless of which detector produced it. A textbook-looking
  // pattern with a bad risk/reward (e.g. $9 of risk for $2 of reward) is not
  // a trade worth taking — "赔率" matters as much as the pattern shape.
  //
  // skipRRGate策略（均线反转上穿）走单独一条门槛：目标1只是部分止盈的检查点
  // （固定+20%），不是这笔交易的"回报"定义——真正的回报来自剩下一半跟着趋势
  // 没有上限地走，所以不适用标准的盈亏比≥1.5检查，只要求止损离现价有实际
  // 意义的距离（不能贴着现价1%以内，那种止损形同虚设）。
  const MIN_REWARD_RISK_RATIO = 1.5;
  const passed = results.filter((r) => {
    if (r.skipRRGate) {
      if (!r.buy || !r.stop || !r.target) return false;
      // 这里不能套用其他策略的"止损至少离现价1%"门槛——均线反转上穿是
      // "K线刚上穿均线的瞬间"触发，止损就是那条均线本身，天然会非常贴近
      // 买入价（触发得越及时，止损天然越紧，这是设计使然，不是异常）。
      // 之前这里复用了下面通用的0.99门槛，把INTC 2025-08-12这种止损距离
      // 只有0.7%的、本该是最优质的即时触发信号系统性地全部挡在外面——
      // 现在只要求止损确实在买入价下方（哪怕只差一分钱也算数）。
      if (r.stop >= r.buy) return false;
      return true;
    }
    if (!r.buy || !r.target || !r.stop) return false;
    if (r.target < r.buy * 1.03 || r.stop > r.buy * 0.99) return false;
    const risk = r.buy - r.stop;
    const reward = r.target - r.buy;
    if (risk <= 0) return false;
    const rrRatio = reward / risk;
    if (rrRatio < MIN_REWARD_RISK_RATIO) return false;
    r.rewardRiskRatio = Math.round(rrRatio * 10) / 10;
    return true;
  });

  // 多重确认 (multi-confirmation)：同一天，同一支股票，不止一个独立策略都
  // 触发了——这比单一形态更有分量，值得在UI里高亮出来，而不是淹没在一堆
  // 普通信号里。每条结果身上挂一个"还有哪些策略也在今天触发了"的列表；
  // 不影响开仓/风控逻辑本身，纯粹是给UI用的标记。
  if (passed.length > 1) {
    passed.forEach((r) => {
      r.confluenceWith = passed.filter((other) => other !== r).map((other) => other.strategy);
    });
  }

  return passed;
}


// ---------- Wyckoff-style bottom-reversal checklist (the 6-question sequence:
// no new lows -> effort/result at the bottom -> rally easier than decline ->
// HH/HL structure -> test of resistance -> acceptance vs rejection after
// breakout). Only meaningful for a stock that's plausibly basing/recovering,
// not one already deep in a confirmed uptrend or downtrend. ----------
// ---------- Livermore trend-trading five-step signal: 突破关键点(轻仓试仓) →
// 回踩不破(趋势确认) → 浮盈加仓(金字塔) → 移动止损(守住利润) → 跌破关键点(清仓离场).
// Produces one clear buy/hold/sell verdict with concrete price levels, meant
// to be the headline read for a trend/swing trader — everything else in the
// tool (structure, volume, Wyckoff, patterns) feeds into finding these same
// key points; this module is where it resolves into a single actionable call. ----------
// ---------- Quant strategy #1: VCP 波动收敛突破 (Volatility Contraction Pattern
// breakout), quantified per the "从收敛到爆发" methodology:
// 1) relative strength: price above MA50/MA200
// 2) volatility convergence: 2-3 successive pullbacks, each shallower than the last
// 3) volume dry-up: last 3 days' volume < 0.5x the 50-day average
// 4) trigger: breakout of the consolidation pivot with volume >= 1.5x 50-day average
// Returns null if the setup isn't present/fired; otherwise the full trade plan
// (pivot, stop, target, riskPct) used to drive the simulated quant engine. ----------
function computeVCPStrategyAt(c, h, l, v, idx, lookbackWindow) {
  if (idx < lookbackWindow) return null;
  const ma50 = sma(c, 50), ma200 = sma(c, 200);
  const price = c[idx];
  if (ma50[idx] === null || price < ma50[idx]) return null;
  if (ma200[idx] !== null && price < ma200[idx] * 0.97) return null;

  const lookback = Math.min(idx + 1, lookbackWindow);
  const offset = idx + 1 - lookback;
  const { pivotHighs, pivotLows } = findPivots(h.slice(offset, idx + 1), l.slice(offset, idx + 1), 3, 3);
  const PH = pivotHighs.map((p) => ({ i: p.i + offset, val: p.val }));
  const PL = pivotLows.map((p) => ({ i: p.i + offset, val: p.val }));
  if (PH.length < 2 || PL.length < 2) return null;

  // build the last up-to-3 "pullback" pairs (peak -> following trough) in time order
  const pulls = [];
  for (let i = 0; i < PH.length; i++) {
    const peak = PH[i];
    const trough = PL.filter((p) => p.i > peak.i).sort((a, b) => a.i - b.i)[0];
    if (trough) pulls.push({ peak, trough, depthPct: ((peak.val - trough.val) / peak.val) * 100 });
  }
  if (pulls.length < 2) return null;
  const recentPulls = pulls.slice(-3);
  const lastPull = recentPulls[recentPulls.length - 1];
  if (lastPull.depthPct > 15) return null; // loose sanity gate only — final pullback still needs to be a real tightening, not a wide-open range

  // Score the setup 0-100 instead of a hard pass/fail — the market rarely
  // matches a textbook pattern exactly, so an 80%+ match is treated as good
  // enough to act on, not just a perfect one.
  let confidence = 0;

  let contractionHits = 0;
  for (let i = 1; i < recentPulls.length; i++) {
    const ratio = recentPulls[i].depthPct / recentPulls[i - 1].depthPct;
    if (ratio <= 0.85) contractionHits += 1;
    else if (ratio <= 1.0) contractionHits += 0.6;
  }
  const maxContraction = recentPulls.length - 1;
  confidence += maxContraction > 0 ? (contractionHits / maxContraction) * 35 : 20;

  if (lastPull.depthPct <= 4) confidence += 20;
  else if (lastPull.depthPct <= 8) confidence += 14;
  else if (lastPull.depthPct <= 12) confidence += 8;
  else confidence += 3;

  const avgVol50 = v.slice(Math.max(0, idx - 49), idx + 1).reduce((a, b) => a + b, 0) / Math.min(50, idx + 1);
  const last3Vol = v.slice(idx - 2, idx + 1).reduce((a, b) => a + b, 0) / 3;
  const dryRatio = avgVol50 > 0 ? last3Vol / avgVol50 : 1;
  if (dryRatio < 0.5) confidence += 25;
  else if (dryRatio < 0.65) confidence += 16;
  else if (dryRatio < 0.8) confidence += 8;

  // the pivot is the peak just before the tightest (last) pullback
  const pivot = lastPull.peak.val;
  const base = Math.min(...recentPulls.map((p) => p.trough.val));
  const volRatio = avgVol50 > 0 ? v[idx] / avgVol50 : null;
  if (volRatio !== null) {
    if (volRatio >= 1.5) confidence += 20;
    else if (volRatio >= 1.3) confidence += 14;
    else if (volRatio >= 1.1) confidence += 8;
  }

  const dryUp = dryRatio < 0.8; // still reported for the UI/reasoning text
  const fired = price >= pivot * 0.998 && confidence >= 65;

  const stop = Math.min(lastPull.trough.val, pivot * 0.975) * 0.995;
  const target = pivot + (pivot - base);
  const riskPct = ((price - stop) / price) * 100;

  return {
    strategy: "VCP波动收敛突破",
    confidence: Math.round(confidence),
    points: [
      ...recentPulls.flatMap((p) => [
        { i: p.peak.i, price: p.peak.val, label: "回撤高点" },
        { i: p.trough.i, price: p.trough.val, label: "回撤低点" },
      ]),
    ],
    ready: confidence >= 60, // convergence is forming, even if not fully fired yet
    fired,
    pivot, stop, target, riskPct, base,
    volRatio,
    pullbacks: recentPulls.map((p) => p.depthPct),
    reason: `连续${recentPulls.length}次回撤幅度递减（${recentPulls.map((p) => p.depthPct.toFixed(1) + "%").join(" → ")}），近3日缩量至50日均量的${avgVol50 > 0 ? ((last3Vol / avgVol50) * 100).toFixed(0) : "—"}%，形态匹配度约${Math.round(confidence)}%。${fired ? `今日放量（${volRatio.toFixed(2)}x）突破拐点 $${fmt2(pivot)}，触发买入。` : `等待放量突破拐点 $${fmt2(pivot)}。`}`,
  };
}

// the market doesn't respect one fixed convergence duration — some setups
// tighten up in 6-8 weeks, others take the better part of a year. Rather than
// hard-coding one lookback, try a handful of window sizes and keep whichever
// one produces the strongest (highest-confidence, ideally fired) read.
function computeVCPStrategy(c, h, l, v, idx) {
  const windows = [60, 90, 130, 180];
  let best = null;
  for (const w of windows) {
    const result = computeVCPStrategyAt(c, h, l, v, idx, w);
    if (!result) continue;
    if (!best || (result.fired && !best.fired) || (result.fired === best.fired && result.confidence > best.confidence)) {
      best = result;
    }
  }
  return best;
}

// ---------- Quant strategy: 均线反转上穿 (MA reversal crossover) — pure
// crossover: today's close crosses above the key MA for the first time, and
// the stop-loss anchor depends on whether the next-faster MA has caught up
// yet. Target1 is a fixed +20% from entry (per your instruction — not a
// gap/measured-move number) — sell half there, then let the remaining half
// ride the trend with no capped final target, exiting only when the anchor
// MA is broken (see the confirm-then-exit + severe-breakdown-exception logic
// in scan.js / backtest.js). ----------
function computeMAReversalBreakoutAt(c, h, l, v, idx, maPeriod) {
  if (idx < maPeriod + 1) return null;
  const ma = sma(c, maPeriod);
  if (ma[idx] === null || ma[idx - 1] === null) return null;
  const price = c[idx];
  const prevPrice = c[idx - 1];

  // 触发 (Trigger): 今天收盘价第一次上穿这条均线——
  // 今日收盘 > 今日MA，且昨日收盘 <= 昨日MA。就是K线上穿MA的那一根。
  const crossedUpToday = price > ma[idx] && prevPrice <= ma[idx - 1];
  if (!crossedUpToday) return null;

  // 新增guardrail：触发均线本身不能还在下跌（净跌幅超过0.3%就算还在跌）——
  // 这条之前被拿掉过，图省事只看"有没有穿"；代价是像SPCE这种长期下跌、
  // MA200还在明显向下压的票，价格只要单日反弹戳一下线就会触发，然后第二天
  // 继续跌回去，反复止损。均线还在下跌时的"上穿"更像是下跌途中的死猫跳，
  // 不是真正的趋势反转——均线本身走平或开始上行，才算数。
  const maLookback = Math.min(15, idx - maPeriod);
  if (maLookback > 0 && ma[idx - maLookback] !== null && ma[idx] < ma[idx - maLookback] * 0.997) return null;

  // 成交量过滤已去掉（v19）——之前"不低于MAVOL20的0.5倍"这道门槛把NBIS
  // 2025年那次MA200上穿、以及2026年那次MA50上穿都过滤掉了，说明缩量也可能
  // 是真突破，不该拿量能一刀切挡在外面。现在只看价格是否真的上穿，不看量。

  // 情况判断 (Case A / Case B): 比较"更快一档的均线"跟触发均线本身的位置——
  // 破MA200看MA50，破MA50看MA20。
  //   情况A：更快的均线还落后（低于触发均线）→ 止损锚点 = 触发均线本身
  //     （MA200 / MA50），因为更快的均线离现价太远，拿它当止损等于放宽风险。
  //   情况B：更快的均线已经追上/反超（≥触发均线）→ 止损锚点收紧到那条更快的
  //     均线（MA50 / MA20），中期趋势也确认转强了，止损可以跟得更紧。
  const fasterPeriod = maPeriod >= 150 ? 50 : 20;
  const fasterMA = sma(c, fasterPeriod);
  const fasterNow = fasterMA[idx];
  const fasterHasCaughtUp = fasterNow !== null && fasterNow >= ma[idx];
  const stopCase = fasterHasCaughtUp ? "B" : "A";
  const trailAnchorPeriod = fasterHasCaughtUp ? fasterPeriod : maPeriod;
  const trailMA = fasterHasCaughtUp ? fasterMA : ma;
  const stopRef = trailMA[idx];
  if (stopRef === null || stopRef >= price) return null; // 止损锚点必须真的在现价下方，否则这个止损没有意义

  const target = price * 1.2; // 固定+20%目标1，不是缺口/测量目标——达到就减仓一半，剩下一半没有目标2，跟着止损锚点一直走

  return {
    strategy: `均线反转上穿（MA${maPeriod}）`,
    fired: true,
    buy: price,
    stop: stopRef,
    target,
    skipRRGate: true, // 这个策略的经济性不是用标准的"目标价/止损"盈亏比来衡量的（目标1只是部分止盈的检查点，真正的回报来自剩下一半跟着趋势不设上限），所以不参与全局盈亏比≥1.5门槛，也不参与缺口目标精修
    maPeriod,
    fasterPeriod,
    trailAnchorPeriod,
    stopCase,
    dynamicStop: true,
    points: [{ i: idx - 1, price: ma[idx - 1], label: `MA${maPeriod}（昨日）` }, { i: idx, price: ma[idx], label: `MA${maPeriod}上穿点` }],
    reason: `今日收盘价 $${price.toFixed(2)} 上穿MA${maPeriod}（今日MA${maPeriod}=$${ma[idx].toFixed(2)}，昨日收盘$${prevPrice.toFixed(2)}仍在昨日MA${maPeriod}=$${ma[idx - 1].toFixed(2)}下方）。情况${stopCase}：MA${fasterPeriod}${fasterHasCaughtUp ? `已追上/站上MA${maPeriod}（$${fasterNow.toFixed(2)} ≥ $${ma[idx].toFixed(2)}），止损收紧到MA${fasterPeriod}` : `仍落后于MA${maPeriod}（${fasterNow !== null ? "$" + fasterNow.toFixed(2) : "—"} < $${ma[idx].toFixed(2)}），止损沿用MA${maPeriod}本身`}。目标1固定为买入价+20%（$${target.toFixed(2)}），到了减仓一半；剩下一半没有目标2，跟随止损锚点均线一直持有，跌破才离场（跌破当天不立即清仓，需连续两天收盘都跌破才确认离场；除非当天是放量大阴线的严重走坏，那就当天直接清仓，不等确认——具体规则见交易引擎）。`,
  };
}

// ---------- 严重走坏判定 (severe breakdown bar) —— 用于止损"跌破当天先别急着卖，
// 等第二天确认"这条规则的例外：如果跌破止损锚点的当天K线本身就是一根放量大阴线，
// 说明趋势很可能已经彻底破坏，不值得等第二天确认，直接当天离场。
// 默认阈值：当天收盘比开盘跌超过7%，且当天成交量至少是20日均量的1.5倍。
// 这两个数字是拍的，不是回测调出来的——如果实际用起来觉得太松/太紧，随时可以改。
function isSevereBreakdownBar(openPrice, closePrice, volume, avgVolume) {
  if (openPrice === null || closePrice === null || openPrice === undefined || closePrice === undefined) return false;
  if (closePrice >= openPrice) return false; // must be a red (down) candle
  const bodyDropPct = (openPrice - closePrice) / openPrice;
  if (bodyDropPct < 0.07) return false;
  if (!avgVolume || volume === null || volume === undefined || volume < avgVolume * 1.5) return false;
  return true;
}



function computeMAReversalBreakout(c, h, l, v, idx) {
  const ma50Result = computeMAReversalBreakoutAt(c, h, l, v, idx, 50);
  const ma200Result = computeMAReversalBreakoutAt(c, h, l, v, idx, 200);
  if (ma50Result && ma200Result) {
    // 两个都触发了（MA50和MA200同一天一起被上穿）——这本身就是一种"多重确认"：
    // 短中期和中长期趋势同时转向。实际开仓只按风险更小的那个（止损更紧的）来，
    // 但把"另一个也触发了"这件事记下来，往上传，好在UI上高亮成"多重确认"。
    const primary = (ma50Result.buy - ma50Result.stop) <= (ma200Result.buy - ma200Result.stop) ? ma50Result : ma200Result;
    const secondary = primary === ma50Result ? ma200Result : ma50Result;
    return { ...primary, bothMAFired: true, secondaryMAStrategy: secondary.strategy, secondaryMAStop: secondary.stop, secondaryMAStopCase: secondary.stopCase };
  }
  return ma50Result || ma200Result || null;
}

// ---------- Quant strategy: 平台整理+均线多头排列突破 (platform consolidation
// breaking out as MA10/20/50 flip into bullish alignment) — a sideways
// platform, then MA10>MA20>MA50 forms fresh and price clears the platform
// high with volume. Whether price was leaning on MA50 or MA200 during the
// platform is treated as a CONFIRMING detail in the reasoning text, not a
// hard requirement — requiring a specific number of touches on one specific
// MA was excluding valid platform breakouts that just didn't happen to touch
// that exact line that many times. ----------
function computeMAPlatformBreakout(c, h, l, v, idx) {
  if (idx < 100) return null;
  const ma10 = sma(c, 10), ma20 = sma(c, 20), ma50 = sma(c, 50), ma200 = sma(c, 200);
  if (ma10[idx] === null || ma20[idx] === null || ma50[idx] === null) return null;
  const price = c[idx];

  // 结构: a platform over the last ~60 bars — tight-ish range, not a wide-open trending range
  const platformWin = 60;
  const start = idx - platformWin;
  if (start < 0) return null;
  const platformHigh = Math.max(...h.slice(start, idx));
  const platformLow = Math.min(...l.slice(start, idx));
  const platformRangePct = ((platformHigh - platformLow) / platformLow) * 100;
  if (platformRangePct > 60) return null;

  // confirming detail only, not a gate: how many times did price lean on a
  // key MA (200 if available, else 50) during the platform?
  const anchorMA = ma200[idx] !== null ? ma200 : ma50;
  let maTouches = 0;
  for (let i = start; i < idx; i++) {
    if (anchorMA[i] !== null && Math.abs(l[i] - anchorMA[i]) / anchorMA[i] < 0.04) maTouches++;
  }

  // 触发: MA10/20/50 freshly aligned bullish (wasn't the case a few bars ago)
  // and price breaks the platform high with volume
  const alignedNow = ma10[idx] > ma20[idx] && ma20[idx] > ma50[idx];
  const alignedRecently = ma10[idx - 15] > ma20[idx - 15] && ma20[idx - 15] > ma50[idx - 15];
  if (!alignedNow || alignedRecently) return null; // must be a reasonably FRESH alignment (formed sometime in the last ~15 days), not one that's been in place for months already — was checking exactly 5 days ago, which is too precise a moment to require

  const avgVol50 = v.slice(Math.max(0, idx - 49), idx + 1).reduce((a, b) => a + b, 0) / Math.min(50, idx + 1);
  const volRatio = avgVol50 > 0 ? v[idx] / avgVol50 : null;
  // volume is confidence/context, not a hard 1.3x gate — the real test of a
  // fake breakout is whether price holds, which the stop already protects
  const fired = price >= platformHigh * 0.998 && (volRatio === null || volRatio >= 0.7);
  if (!fired) return null;

  // trailing-exit anchor: one notch faster than whichever MA the platform
  // was actually leaning on (MA200-anchored platform -> trail on MA50 once
  // in profit; MA50-anchored platform -> trail on MA20)
  const trailAnchorPeriod = ma200[idx] !== null ? 50 : 20;

  const stop = Math.max(platformLow, ma50[idx]) * 0.98;
  const target = platformHigh + (platformHigh - platformLow);
  const confirmText = maTouches >= 2 ? `，期间${maTouches}次测试均线支撑，确定性更高` : "";

  return {
    strategy: "平台整理均线多头突破",
    fired: true,
    buy: price,
    stop, target,
    trailAnchorPeriod,
    points: [
      { i: start, price: platformLow, label: "平台下沿" },
      { i: idx - 1, price: platformHigh, label: "平台上沿" },
    ],
    reason: `近${platformWin}日形成振幅${platformRangePct.toFixed(0)}%的平台整理，MA10/MA20/MA50刚转为多头排列，今日突破平台高点 $${fmt2(platformHigh)}（量比${volRatio !== null ? volRatio.toFixed(2) + "x" : "—"}）${confirmText}。后续以MA${trailAnchorPeriod}作为持仓期间的移动止损基准。`,
  };
}


function computeLivermoreSignal(c, h, l, v, o, idx) {
  if (idx < 40) return null;
  const lookback = Math.min(idx + 1, 150);
  const offset = idx + 1 - lookback;
  const { pivotHighs, pivotLows } = findPivots(h.slice(offset, idx + 1), l.slice(offset, idx + 1), 4, 4);
  const PH = pivotHighs.map((p) => ({ i: p.i + offset, val: p.val }));
  const PL = pivotLows.map((p) => ({ i: p.i + offset, val: p.val }));
  const price = c[idx];
  const avgVol20 = v.slice(Math.max(0, idx - 19), idx + 1).reduce((a, b) => a + b, 0) / Math.min(20, idx + 1);
  const volRatio = avgVol20 > 0 ? v[idx] / avgVol20 : null;
  const ma20 = sma(c, 20);

  const resPoint = PH.filter((p) => p.val > price * 0.97).sort((a, b) => a.val - b.val)[0];
  const supPoint = PL.filter((p) => p.val < price * 1.03).sort((a, b) => b.val - a.val)[0];
  const keyResistance = resPoint ? resPoint.val : Math.max(...h.slice(offset, idx + 1));
  const keySupport = supPoint ? supPoint.val : Math.min(...l.slice(offset, idx + 1));

  // most recent bar where price crossed from below to at/above the key resistance
  let crossIdx = null;
  for (let i = Math.max(1, idx - 30); i <= idx; i++) {
    if (c[i - 1] < keyResistance && c[i] >= keyResistance) crossIdx = i;
  }
  const barsSinceBreak = crossIdx !== null ? idx - crossIdx : null;
  const heldSinceBreak = crossIdx !== null ? Math.min(...c.slice(crossIdx, idx + 1)) >= keyResistance * 0.97 : null;

  let step, stepLabel, verdictClass, buy = null, stop = null, note;
  let keyPointIdx = crossIdx !== null ? crossIdx : idx;

  if (crossIdx === null) {
    step = 0;
    stepLabel = "等待突破关键点";
    verdictClass = "wait";
    buy = keyResistance;
    stop = keySupport;
    note = `关键压力位（最小阻力线）约 $${fmt2(keyResistance)}。等待放量（≥1.3倍均量）突破后再轻仓试仓，现价距关键点 ${fmt2(((price - keyResistance) / keyResistance) * 100)}%。`;
  } else if (barsSinceBreak <= 2) {
    if (volRatio !== null && volRatio >= 1.3) {
      step = 1;
      stepLabel = "第1步 · 放量突破，轻仓试仓（买入信号）";
      verdictClass = "buy";
      buy = price;
      stop = Math.min(keySupport, ma20[idx] || keySupport) * 0.98;
      note = `${barsSinceBreak === 0 ? "今日" : barsSinceBreak + "日前"}放量突破关键点 $${fmt2(keyResistance)}（${volRatio.toFixed(2)}x均量），符合"只顺大势、放量突破"的轻仓试仓条件。`;
    } else {
      step = 0;
      stepLabel = "突破但量能不足，暂不建仓";
      verdictClass = "wait";
      buy = keyResistance;
      stop = keySupport;
      note = `价格已站上关键点 $${fmt2(keyResistance)}，但成交量${volRatio !== null ? volRatio.toFixed(2) + "x均量" : "数据不足"}不够放大，突破有效性存疑，等待放量确认或回踩确认。`;
    }
  } else if (barsSinceBreak <= 15 && !heldSinceBreak) {
    step = -1;
    stepLabel = "突破后回踩失败（假突破）";
    verdictClass = "avoid";
    note = `${barsSinceBreak}日前突破 $${fmt2(keyResistance)} 后又跌回关键点下方，视为假突破，此前若已轻仓试仓应先离场，等待新的关键点形成。`;
  } else if (barsSinceBreak <= 15 && heldSinceBreak) {
    step = 2;
    stepLabel = "第2步 · 回踩不破，趋势确认";
    verdictClass = "buy";
    buy = price;
    stop = keyResistance * 0.98;
    note = `突破 $${fmt2(keyResistance)} 后回踩未有效跌破（原压力转支撑），趋势确认，可维持仓位；若此时缩量回踩不破，也是加仓观察窗口。`;
  } else {
    // established trend beyond the initial breakout window — trailing stop / pyramid phase
    const gainFromBreak = ((price - keyResistance) / keyResistance) * 100;
    const trailingStop = Math.max(keyResistance, ma20[idx] || keyResistance) * 0.98;
    if (price < trailingStop) {
      step = 5;
      stepLabel = "第5步 · 跌破关键点，清仓离场（卖出信号）";
      verdictClass = "avoid";
      stop = trailingStop;
      note = `价格已跌破移动止损位 $${fmt2(trailingStop)}（原关键点/MA20结构），趋势有转弱迹象，按纪律应清仓离场，不恋战。`;
    } else {
      step = 4;
      stepLabel = "第3-4步 · 持有，移动止损守利润";
      verdictClass = "buy";
      stop = trailingStop;
      note = `距突破点 $${fmt2(keyResistance)} 已上涨 ${gainFromBreak.toFixed(1)}%，移动止损上移至 $${fmt2(trailingStop)}。只要价格不跌破此线就维持持有；若缩量回踩至此附近不破，可金字塔式加仓（越加越少）；一旦跌破立即清仓，不要犹豫。`;
    }
  }

  return { step, stepLabel, verdictClass, buy, stop, keyResistance, keySupport, note, keyPointIdx, volRatio };
}

function computeBottomReversalChecklist(c, h, l, v, o, idx) {
  if (idx < 40) return null;
  const price = c[idx];

  // ① no longer making new lows
  const recentLow = Math.min(...l.slice(idx - 9, idx + 1));
  const priorLow = Math.min(...l.slice(idx - 29, idx - 9));
  const q1 = recentLow >= priorLow * 0.995;

  // ② effort vs result: heaviest down-volume day in last 25 bars, did price
  // meaningfully undercut its low afterward?
  let heavyIdx = -1, heavyVol = 0;
  for (let i = idx - 24; i <= idx; i++) {
    if (i < 1) continue;
    if (c[i] < o[i] && v[i] > heavyVol) { heavyVol = v[i]; heavyIdx = i; }
  }
  let q2 = null;
  if (heavyIdx >= 0) {
    const afterLow = heavyIdx < idx ? Math.min(...l.slice(heavyIdx + 1, idx + 1)) : l[heavyIdx];
    q2 = afterLow >= l[heavyIdx] * 0.97;
  }

  // ③ is rallying now easier than declining (sum of up-day % vs down-day % over last 15 bars)
  let sumUp = 0, sumDown = 0;
  for (let i = idx - 14; i <= idx; i++) {
    if (i < 1) continue;
    const ret = pctChange(c[i], c[i - 1]);
    if (ret > 0) sumUp += ret; else sumDown += Math.abs(ret);
  }
  const q3 = sumUp > sumDown;

  // ④ Higher Low / Higher High structure over the last ~120 bars
  const win = Math.min(idx, 120);
  const { pivotHighs, pivotLows } = findPivots(h.slice(idx - win, idx + 1), l.slice(idx - win, idx + 1), 3, 3);
  const offset4 = idx - win;
  const PH = pivotHighs.map((p) => ({ i: p.i + offset4, val: p.val }));
  const PL = pivotLows.map((p) => ({ i: p.i + offset4, val: p.val }));
  let q4 = false;
  if (PH.length >= 2 && PL.length >= 2) {
    q4 = PH[PH.length - 1].val > PH[PH.length - 2].val && PL[PL.length - 1].val > PL[PL.length - 2].val;
  }

  // ⑤ test of the nearest resistance above: did price approach it and hold (not reject hard)?
  // NOTE: this must require a resistance strictly ABOVE the current price — allowing anything
  // down to 0.9x price let a "resistance" get picked below the current price in some cases,
  // which then produced a target LOWER than the entry price (a real bug that let the quant
  // engine open a position and immediately think "target reached" a few minutes later).
  const resistanceCandidates = PH.filter((p) => p.val > price);
  const resistance = resistanceCandidates.length
    ? resistanceCandidates.reduce((m, p) => (p.val < m.val ? p : m), resistanceCandidates[0]).val
    : Math.max(...h.slice(idx - win, idx + 1), price * 1.05);
  let q5 = null;
  for (let i = idx; i >= Math.max(1, idx - win); i--) {
    if (h[i] >= resistance * 0.98) {
      const rangeI = h[i] - l[i];
      const closePos = rangeI > 0 ? (c[i] - l[i]) / rangeI : 0.5;
      q5 = closePos >= 0.45;
      break;
    }
  }

  // ⑥ acceptance vs rejection after breaking the resistance
  let q6 = null;
  if (price >= resistance * 0.998) {
    let heldSinceBreak = true;
    for (let i = idx; i >= Math.max(1, idx - 20); i--) {
      if (c[i] < resistance * 0.985) break; // found where price was still below — stop scanning further back
      if (i < idx && c[i] < resistance * 0.98) heldSinceBreak = false;
    }
    q6 = heldSinceBreak;
  }

  const checklist = [
    { q: "下跌是否已经不再创新低？", pass: q1, detail: q1 ? `近10日最低 $${fmt2(recentLow)} 未跌破前20日最低 $${fmt2(priorLow)}。` : `近10日最低 $${fmt2(recentLow)} 仍比前20日最低 $${fmt2(priorLow)} 更低，跌势未止。` },
    { q: "底部放量后，卖方是否已经没有更多下跌力度？（Effort vs Result）", pass: q2, detail: heavyIdx < 0 ? "近25日没有出现明显的放量下跌日，暂无法判断。" : q2 ? "放量下跌日之后价格没有明显创新低，抛压有衰竭迹象。" : "放量下跌日之后价格仍在创新低，抛压尚未衰竭。" },
    { q: "上涨是否已经比下跌更轻松？（价格进度对比）", pass: q3, detail: `近15日上涨幅度合计 ${sumUp.toFixed(1)}% vs 下跌幅度合计 ${sumDown.toFixed(1)}%。` },
    { q: "是否形成 Higher Low / Higher High？", pass: q4, detail: q4 ? "近期波段结构确认高点、低点同步抬高。" : "尚未形成清晰的抬高结构。" },
    { q: "触及压力位（约 $" + fmt2(resistance) + "）时，量价表现如何？", pass: q5, detail: q5 === null ? "价格尚未测试到压力位。" : q5 ? "测试压力位时收盘位置偏强，未被明显打压回落。" : "测试压力位时收盘偏弱，有被打压迹象。" },
    { q: "突破后市场是接受(Acceptance)还是排斥(Rejection)？", pass: q6, detail: q6 === null ? "价格尚未突破压力位，无法判断。" : q6 ? "突破后价格持续站稳，属于Acceptance。" : "突破后又跌回压力位下方，属于Rejection，需警惕假突破。" },
  ];

  const passCount = checklist.filter((c) => c.pass === true).length;
  const firstFiveOk = checklist.slice(0, 5).filter((c) => c.pass === true).length >= 4;

  let verdict, verdictClass, buy = null, stop = null, target = null, risk = null;
  if (firstFiveOk && q6 === true) {
    verdict = "六项确认通过，时机已到，可考虑买入右侧反转";
    verdictClass = "buy";
    buy = price;
    stop = recentLow * 0.98;
    target = resistance + (resistance - recentLow);
    risk = ((buy - stop) / buy) * 100;
  } else if (firstFiveOk && q6 !== true) {
    verdict = `前五项基本确认，等待放量突破约 $${fmt2(resistance)} 后再确认右侧反转`;
    verdictClass = "wait";
    buy = resistance * 1.005;
    stop = recentLow * 0.98;
    target = resistance + (resistance - recentLow);
    risk = ((buy - stop) / buy) * 100;
  } else {
    verdict = "尚不满足底部反转结构，继续观望";
    verdictClass = "wait";
  }

  // sanity gate: a valid long setup needs the target meaningfully above the
  // buy price and the stop meaningfully below it. If the numbers don't make
  // economic sense (e.g. a "resistance" that ended up too close to price),
  // downgrade to "wait" instead of returning a broken buy signal.
  if (verdictClass === "buy" && buy && (target === null || target < buy * 1.03 || stop === null || stop > buy * 0.99)) {
    verdictClass = "wait";
    verdict = "结构基本成立，但当前目标价空间不足，暂不建议入场，继续观察";
    buy = null; stop = null; target = null; risk = null;
  }

  return { checklist, passCount, verdict, verdictClass, buy, stop, target, risk, resistance, recentLow };
}

// ---------- location classifier: figure out WHERE price currently sits
// (bottom / top / mid-uptrend / mid-downtrend / range) so the right playbook
// gets applied instead of running every checklist on every stock. ----------
function classifyLocation(stageLevel, rangePosition52, structTxt, volRatio) {
  const nearLow = rangePosition52 !== null && rangePosition52 <= 25;
  const nearHigh = rangePosition52 !== null && rangePosition52 >= 80;
  const isRange = structTxt.includes("震荡") || structTxt.includes("分化");

  if (nearHigh && (stageLevel === 2 || stageLevel === 3)) {
    return { key: "top", label: "短线高点区域", desc: "价格处于52周区间高位，靠近或刚创新高，需要验证是否见顶。" };
  }
  if (nearLow && (stageLevel === 1 || stageLevel === 4)) {
    return { key: "bottom", label: "短线底部区域", desc: "价格处于52周区间低位，可能正在筑底或反转，需要验证是否止跌。" };
  }
  if (isRange && !nearHigh && !nearLow) {
    return { key: "range", label: "短线平台整理", desc: "价格既不在明显高位也不在明显低位，处于横盘整理，等待方向选择。" };
  }
  if (stageLevel === 2) {
    return { key: "uptrend", label: "上升趋势中段", desc: "处于Stage2上升趋势中段，非底部也非顶部，趋势跟随为主。" };
  }
  if (stageLevel === 4) {
    return { key: "downtrend", label: "下降趋势中段", desc: "处于Stage4下降趋势中段，非底部也非顶部，趋势偏弱应回避做多。" };
  }
  return { key: "range", label: "结构不明确", desc: "当前结构混合，暂无法归类到明确的位置区间。" };
}

// ---------- top-reversal / distribution checklist (mirror of the bottom
// checklist): confirms whether a rally is stalling into a top, giving a
// short-side rationale with entry/stop/target when confirmed. ----------
function computeTopReversalChecklist(c, h, l, v, o, idx) {
  if (idx < 40) return null;
  const price = c[idx];

  // ① no longer making new highs
  const recentHigh = Math.max(...h.slice(idx - 9, idx + 1));
  const priorHigh = Math.max(...h.slice(idx - 29, idx - 9));
  const q1 = recentHigh <= priorHigh * 1.005;

  // ② effort vs result at the top: heaviest up-volume day in last 25 bars, did price fail to extend afterward?
  let heavyIdx = -1, heavyVol = 0;
  for (let i = idx - 24; i <= idx; i++) {
    if (i < 1) continue;
    if (c[i] > o[i] && v[i] > heavyVol) { heavyVol = v[i]; heavyIdx = i; }
  }
  let q2 = null;
  if (heavyIdx >= 0) {
    const afterHigh = heavyIdx < idx ? Math.max(...h.slice(heavyIdx + 1, idx + 1)) : h[heavyIdx];
    q2 = afterHigh <= h[heavyIdx] * 1.03;
  }

  // ③ is declining now easier than rallying
  let sumUp = 0, sumDown = 0;
  for (let i = idx - 14; i <= idx; i++) {
    if (i < 1) continue;
    const ret = pctChange(c[i], c[i - 1]);
    if (ret > 0) sumUp += ret; else sumDown += Math.abs(ret);
  }
  const q3 = sumDown > sumUp;

  // ④ Lower High / Lower Low structure
  const win = Math.min(idx, 120);
  const { pivotHighs, pivotLows } = findPivots(h.slice(idx - win, idx + 1), l.slice(idx - win, idx + 1), 3, 3);
  const offset4 = idx - win;
  const PH = pivotHighs.map((p) => ({ i: p.i + offset4, val: p.val }));
  const PL = pivotLows.map((p) => ({ i: p.i + offset4, val: p.val }));
  let q4 = false;
  if (PH.length >= 2 && PL.length >= 2) {
    q4 = PH[PH.length - 1].val < PH[PH.length - 2].val && PL[PL.length - 1].val < PL[PL.length - 2].val;
  }

  // ⑤ test of the nearest support below: did price approach it and break down hard, or hold?
  const supportCandidates = PL.filter((p) => p.val < price * 1.1);
  const support = supportCandidates.length
    ? supportCandidates.reduce((m, p) => (p.val > m.val ? p : m), supportCandidates[0]).val
    : Math.min(...l.slice(idx - win, idx + 1));
  let q5 = null;
  for (let i = idx; i >= Math.max(1, idx - win); i--) {
    if (l[i] <= support * 1.02) {
      const rangeI = h[i] - l[i];
      const closePos = rangeI > 0 ? (c[i] - l[i]) / rangeI : 0.5;
      q5 = closePos <= 0.55; // weak close near the low = supply winning at support
      break;
    }
  }

  // ⑥ acceptance vs rejection after breaking support
  let q6 = null;
  if (price <= support * 1.002) {
    let heldBelowSinceBreak = true;
    for (let i = idx; i >= Math.max(1, idx - 20); i--) {
      if (c[i] > support * 1.015) break;
      if (i < idx && c[i] > support * 1.02) heldBelowSinceBreak = false;
    }
    q6 = heldBelowSinceBreak;
  }

  const checklist = [
    { q: "上涨是否已经不再创新高？", pass: q1, detail: q1 ? `近10日最高 $${fmt2(recentHigh)} 未超过前20日最高 $${fmt2(priorHigh)}。` : `近10日最高 $${fmt2(recentHigh)} 仍在刷新前高，涨势未止。` },
    { q: "高位放量后，买方是否已经没有更多推涨力度？（Effort vs Result）", pass: q2, detail: heavyIdx < 0 ? "近25日没有出现明显的放量上涨日，暂无法判断。" : q2 ? "放量上涨日之后价格没有进一步明显创新高，追涨力度有衰竭迹象。" : "放量上涨日之后价格仍在继续走高，追涨力度尚未衰竭。" },
    { q: "下跌是否已经比上涨更轻松？（价格进度对比）", pass: q3, detail: `近15日下跌幅度合计 ${sumDown.toFixed(1)}% vs 上涨幅度合计 ${sumUp.toFixed(1)}%。` },
    { q: "是否形成 Lower High / Lower Low？", pass: q4, detail: q4 ? "近期波段结构确认高点、低点同步走低。" : "尚未形成清晰的走低结构。" },
    { q: "触及支撑位（约 $" + fmt2(support) + "）时，量价表现如何？", pass: q5, detail: q5 === null ? "价格尚未测试到支撑位。" : q5 ? "测试支撑位时收盘位置偏弱，卖方占优。" : "测试支撑位时收盘位置偏强，支撑仍有效。" },
    { q: "跌破后市场是接受(Acceptance)还是排斥(Rejection)？", pass: q6, detail: q6 === null ? "价格尚未跌破支撑位，无法判断。" : q6 ? "跌破后价格持续在支撑下方运行，属于Acceptance。" : "跌破后又拉回支撑上方，属于Rejection，警惕假破位。" },
  ];

  const passCount = checklist.filter((c) => c.pass === true).length;
  const firstFiveOk = checklist.slice(0, 5).filter((c) => c.pass === true).length >= 4;

  let verdict, verdictClass, sellRef = null, stop = null, target = null, risk = null;
  if (firstFiveOk && q6 === true) {
    verdict = "六项确认通过，顶部/派发结构确立，可考虑做空或清仓规避";
    verdictClass = "avoid";
    sellRef = price;
    stop = recentHigh * 1.02;
    target = support - (recentHigh - support);
    risk = ((stop - sellRef) / sellRef) * 100;
  } else if (firstFiveOk && q6 !== true) {
    verdict = `前五项基本确认见顶迹象，等待放量跌破约 $${fmt2(support)} 后再确认`;
    verdictClass = "wait";
    sellRef = support * 0.995;
    stop = recentHigh * 1.02;
    target = support - (recentHigh - support);
    risk = ((stop - sellRef) / sellRef) * 100;
  } else {
    verdict = "尚不满足顶部反转结构，趋势可能仍在延续";
    verdictClass = "wait";
  }

  return { checklist, passCount, verdict, verdictClass, sellRef, stop, target, risk, support, recentHigh };
}

// ---------- distribution (出货/派发) vs shakeout (洗盘) diagnosis ----------
// Core Wyckoff "Effort vs Result" test: find the biggest-volume day recently,
// see WHERE it happened (near highs or near lows) and what followed it.
// Heavy volume near highs with no follow-through = distribution. Heavy volume
// near lows with a quick recovery/hold = shakeout. Note: this only has daily
// OHLCV to work with for past days (no historical intraday/tick data), so it
// approximates the Wyckoff read rather than doing true tape reading.
function computeDistributionVsShakeout(dates, c, h, l, v, o, idx) {
  const win = Math.min(idx, 40);
  const start = idx - win;
  if (start < 1) return null;
  const avgVol = v.slice(start, idx + 1).reduce((a, b) => a + b, 0) / (win + 1);

  let bigIdx = -1, bigVol = 0;
  for (let i = start + 1; i <= idx; i++) {
    if (v[i] > bigVol) { bigVol = v[i]; bigIdx = i; }
  }
  if (bigIdx === -1 || bigVol < avgVol * 1.8) {
    return { verdict: "近期没有出现明显的放量异动日，暂无法判断出货还是洗盘", verdictClass: "wait", evidence: [] };
  }

  const rangeHigh = Math.max(...h.slice(start, idx + 1));
  const rangeLow = Math.min(...l.slice(start, idx + 1));
  const rangeSize = rangeHigh - rangeLow;
  const posInRange = rangeSize > 0 ? (c[bigIdx] - rangeLow) / rangeSize : 0.5;
  const isNearHigh = posInRange > 0.7;
  const isNearLow = posInRange < 0.3;
  const dayRange = h[bigIdx] - l[bigIdx];
  const dayClosePos = dayRange > 0 ? (c[bigIdx] - l[bigIdx]) / dayRange : 0.5;
  const wasUpDay = c[bigIdx] > o[bigIdx];
  const dateLabel = dates[bigIdx] ? dates[bigIdx].slice(0, 10) : "";

  const evidence = [];
  let distScore = 0, shakeScore = 0;

  evidence.push(`近${win}日内最大单日成交量出现在 ${dateLabel}（约${(bigVol / avgVol).toFixed(1)}倍均量），当日${wasUpDay ? "收阳" : "收阴"}，收盘价位于近期区间的第 ${(posInRange * 100).toFixed(0)}% 分位。`);

  if (isNearHigh) {
    const afterHigh = bigIdx < idx ? Math.max(...h.slice(bigIdx + 1, idx + 1)) : h[bigIdx];
    const progressed = afterHigh > h[bigIdx] * 1.01;
    if (!progressed) {
      distScore += 2;
      evidence.push(`该放量日之后 ${idx - bigIdx} 个交易日未能刷新新高，出现滞涨——买盘力竭迹象（类似 Upthrust）。`);
    } else {
      shakeScore += 1;
      evidence.push(`该放量日之后价格仍在继续推进新高，暂未显示出货迹象。`);
    }
    if (dayClosePos < 0.5) {
      distScore += 1;
      evidence.push(`当日收盘价接近当日低点（上影线较长），显示高位有明显抛压。`);
    }
  }

  if (isNearLow) {
    const afterLow = bigIdx < idx ? Math.min(...l.slice(bigIdx + 1, idx + 1)) : l[bigIdx];
    const heldLow = afterLow >= l[bigIdx] * 0.98;
    if (heldLow) {
      shakeScore += 2;
      evidence.push(`该放量日之后 ${idx - bigIdx} 个交易日未再创新低，抛压有衰竭迹象，符合洗盘挖坑后企稳的特征。`);
      if (c[idx] > l[bigIdx] * 1.02) {
        shakeScore += 1;
        evidence.push(`目前价格已从当日低点回升约 ${((c[idx] / l[bigIdx] - 1) * 100).toFixed(1)}%，验证了企稳反弹。`);
      }
    } else {
      distScore += 1;
      evidence.push(`该放量日之后价格继续创新低，下跌尚未止住，暂不宜简单定性为洗盘。`);
    }
  }

  let upVol = 0, downVol = 0;
  for (let i = start + 1; i <= idx; i++) {
    if (c[i] > c[i - 1]) upVol += v[i]; else downVol += v[i];
  }
  if (downVol > upVol * 1.3) {
    distScore += 1;
    evidence.push(`近${win}日整体来看，下跌日的成交量合计明显大于上涨日（净供给偏多）。`);
  } else if (upVol > downVol * 1.3) {
    shakeScore += 1;
    evidence.push(`近${win}日整体来看，上涨日的成交量合计明显大于下跌日（净需求偏多）。`);
  }

  let verdict, verdictClass;
  if (distScore > shakeScore && distScore >= 2) {
    verdict = "证据更偏向【出货 / 派发】，需提高警惕";
    verdictClass = "avoid";
  } else if (shakeScore > distScore && shakeScore >= 2) {
    verdict = "证据更偏向【洗盘】，可能是健康震仓而非见顶";
    verdictClass = "buy";
  } else {
    verdict = "证据不充分，暂无法明确判断，建议继续观察后续量价";
    verdictClass = "wait";
  }

  return { verdict, verdictClass, evidence, distScore, shakeScore };
}

// ---------- gap detection: find recent price gaps (up or down), whether
// they've been filled since, and how far price currently is from filling
// them. Answers "will/did this gap get filled" with concrete levels instead
// of requiring a chart image. ----------
function detectGaps(dates, c, h, l, o, idx, lookback = 60) {
  const start = Math.max(1, idx - lookback);
  const gaps = [];
  for (let i = start; i <= idx; i++) {
    if (c[i - 1] <= 0) continue;
    const gapPct = ((o[i] - c[i - 1]) / c[i - 1]) * 100;
    if (Math.abs(gapPct) < 2) continue; // only count meaningful gaps (>=2%)
    const isUp = gapPct > 0;
    const gapBottom = isUp ? c[i - 1] : o[i];
    const gapTop = isUp ? o[i] : c[i - 1];
    // has price traded back into [gapBottom, gapTop] on any day after the gap?
    let filledAt = null;
    for (let j = i + 1; j <= idx; j++) {
      if (l[j] <= gapTop && h[j] >= gapBottom) { filledAt = j; break; }
    }
    const price = c[idx];
    let distToFillPct = null;
    if (!filledAt) {
      distToFillPct = isUp ? pctChange(gapBottom, price) : pctChange(gapTop, price);
    }
    gaps.push({
      date: dates[i] ? dates[i].slice(0, 10) : "",
      i,
      direction: isUp ? "向上跳空" : "向下跳空",
      gapPct,
      gapBottom,
      gapTop,
      filled: filledAt !== null,
      filledDate: filledAt !== null && dates[filledAt] ? dates[filledAt].slice(0, 10) : null,
      barsAgo: idx - i,
      distToFillPct,
    });
  }
  return gaps.slice(-5); // most recent 5 gaps in the lookback window
}

// ---------- MACD (12,26,9) and RSI (14) — standard technical indicators ----------
function ema(arr, period) {
  const k = 2 / (period + 1);
  const out = new Array(arr.length).fill(null);
  let prev = null;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === null || arr[i] === undefined) { out[i] = prev; continue; }
    prev = prev === null ? arr[i] : arr[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
function computeMACD(c) {
  const ema12 = ema(c, 12), ema26 = ema(c, 26);
  const macdLine = c.map((_, i) => (ema12[i] != null && ema26[i] != null ? ema12[i] - ema26[i] : null));
  const signal = ema(macdLine, 9);
  const hist = c.map((_, i) => (macdLine[i] != null && signal[i] != null ? macdLine[i] - signal[i] : null));
  return { macdLine, signal, hist };
}
function computeRSI(c, period = 14) {
  const n = c.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;
  let gainSum = 0, lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = c[i] - c[i - 1];
    if (diff > 0) gainSum += diff; else lossSum += -diff;
  }
  let avgGain = gainSum / period, avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const diff = c[i] - c[i - 1];
    const gain = diff > 0 ? diff : 0, loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}
function readMACDRSI(c, idx) {
  const { macdLine, signal, hist } = computeMACD(c);
  const rsi = computeRSI(c, 14);
  const macdNow = macdLine[idx], sigNow = signal[idx], histNow = hist[idx], histPrev = hist[idx - 1];
  let macdRead = "数据不足";
  if (macdNow != null && sigNow != null) {
    const cross = histPrev != null && ((histPrev < 0 && histNow >= 0) || (histPrev > 0 && histNow <= 0));
    macdRead = `${macdNow >= sigNow ? "金叉/多头" : "死叉/空头"}${cross ? "（刚交叉）" : ""}，柱状图${histNow >= 0 ? "红" : "绿"}`;
  }
  const rsiNow = rsi[idx];
  let rsiRead = "数据不足";
  if (rsiNow != null) {
    rsiRead = rsiNow >= 70 ? `${rsiNow.toFixed(0)}（超买区）` : rsiNow <= 30 ? `${rsiNow.toFixed(0)}（超卖区）` : `${rsiNow.toFixed(0)}（中性）`;
  }
  return { macdNow, sigNow, histNow, macdRead, rsiNow, rsiRead, macdLine, signal, hist, rsi };
}

// ---------- chip distribution (筹码分布) approximation: bucket historical
// volume by price level over a lookback window to find the price zone with
// the heaviest historical trading (a proxy for where "主力" built cost), and
// what % of that volume sits below the current price (proxy for 获利盘比例).
// This is a static-window approximation (no time-decay weighting like proper
// tick-based chip tools), disclosed as such in the UI. ----------
function computeChipDistribution(c, h, l, v, idx, lookback = 120) {
  const start = Math.max(0, idx - lookback + 1);
  const highs = h.slice(start, idx + 1), lows = l.slice(start, idx + 1), vols = v.slice(start, idx + 1);
  if (!highs.length) return null;
  const maxP = Math.max(...highs), minP = Math.min(...lows);
  if (maxP <= minP) return null;
  const bins = 24;
  const binSize = (maxP - minP) / bins;
  const buckets = new Array(bins).fill(0);
  for (let i = 0; i < highs.length; i++) {
    const lo = lows[i], hi = highs[i], vol = vols[i] || 0;
    const loBin = Math.max(0, Math.min(bins - 1, Math.floor((lo - minP) / binSize)));
    const hiBin = Math.max(0, Math.min(bins - 1, Math.floor((hi - minP) / binSize)));
    const span = Math.max(1, hiBin - loBin + 1);
    for (let b = loBin; b <= hiBin; b++) buckets[b] += vol / span;
  }
  let peakBin = 0;
  for (let b = 1; b < bins; b++) if (buckets[b] > buckets[peakBin]) peakBin = b;
  const peakPrice = minP + (peakBin + 0.5) * binSize;
  const price = c[idx];
  const totalVol = buckets.reduce((a, b) => a + b, 0);
  let volBelow = 0;
  for (let b = 0; b < bins; b++) {
    const binMid = minP + (b + 0.5) * binSize;
    if (binMid < price) volBelow += buckets[b];
  }
  const profitRatio = totalVol > 0 ? (volBelow / totalVol) * 100 : null;
  return { peakPrice, profitRatio, minP, maxP, lookback };
}

// ---------- classic swing buy signals (adapted from the widely-used "XIHU Master"
// style playbook: ID / TR / VCP / momentum / 52-week-high buys, each with a buy
// price, structural stop, risk%, and a 2R partial-profit target). Lower-cost
// signals win over higher ones on the same day, to avoid chasing when a cheaper
// setup already exists. ----------
function computeClassicSignals(c, h, l, v, idx) {
  const avgN = (arr, endIdxExclusive, period) => {
    const start = Math.max(0, endIdxExclusive - period);
    const slice = arr.slice(start, endIdxExclusive);
    return slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : 0;
  };
  const ma10 = sma(c, 10);
  const ma20 = sma(c, 20);
  const ma50 = sma(c, 50);
  const volAvg20 = avgN(v, idx, 20); // avg volume of the 20 bars BEFORE today

  const rangePct = [];
  for (let i = Math.max(1, idx - 19); i <= idx; i++) {
    if (c[i - 1] > 0) rangePct.push(((h[i] - l[i]) / c[i - 1]) * 100);
  }
  const adrAvg = rangePct.length ? rangePct.reduce((a, b) => a + b, 0) / rangePct.length : 2;

  const price = c[idx];
  const prevClose = c[idx - 1] ?? price;
  const dayRet = prevClose > 0 ? ((price / prevClose - 1) * 100) : 0;
  const closePos = h[idx] > l[idx] ? (price - l[idx]) / (h[idx] - l[idx]) : 0.5;

  const ma10Up = ma10[idx] !== null && ma10[idx - 5] !== null && ma10[idx] > ma10[idx - 5];
  const ma20Up = ma20[idx] !== null && ma20[idx - 5] !== null && ma20[idx] > ma20[idx - 5];
  const ma50Up = ma50[idx] !== null && ma50[idx - 10] !== null && ma50[idx] > ma50[idx - 10];
  const maStack = ma10[idx] > ma20[idx] && ma20[idx] > ma50[idx];
  const above50 = ma50[idx] !== null && price >= ma50[idx] * 0.98;
  const near60High = Math.max(...h.slice(Math.max(0, idx - 60), idx + 1));
  const nearHigh = price >= near60High * 0.85;
  const strongTrend = ma10Up && ma20Up && ma50Up && maStack && above50 && nearHigh;
  const pbTrend = ma20Up && ma50Up && ma50[idx] !== null && price >= ma50[idx] * 0.98 && ma20[idx] >= ma50[idx] * 0.97;

  const buyBuf = 1 + (adrAvg * 0.1) / 100;
  const stopBufPct = Math.max(adrAvg * 0.5, 1.5) / 100;

  const candidates = [];

  // --- ID (Inside Day) ---
  if (idx >= 1) {
    const idStruct = h[idx] <= h[idx - 1] && l[idx] >= l[idx - 1];
    const idVol = v[idx] < v[idx - 1] || v[idx] <= volAvg20 * 0.8;
    const idQuality = idStruct && pbTrend && idVol;
    if (idStruct && pbTrend) {
      const buy = h[idx] * buyBuf;
      const stopRaw = l[idx];
      const stop = Math.min(stopRaw, buy * (1 - stopBufPct));
      const risk = buy > 0 ? ((buy - stop) / buy) * 100 : 999;
      candidates.push({ key: "id", label: idQuality ? "ID+买" : "ID买", buy, stop, risk, priority: 1, live: true });
    }
  }

  // --- TR (Tight Range) ---
  if (idx >= 2) {
    const trRangeToday = ((h[idx] - l[idx]) / prevClose) * 100 <= adrAvg * 0.65;
    const trVolToday = v[idx] <= volAvg20 * 0.8 || v[idx] < v[idx - 1];
    const trSafeToday = ma50[idx] !== null && price >= ma50[idx] && l[idx] >= ma50[idx] * 0.97;
    const trDayToday = pbTrend && trRangeToday && trVolToday && trSafeToday;
    // crude 2-3 day tight-range check using the same conditions on the prior bar
    const trRangePrev = c[idx - 2] > 0 && ((h[idx - 1] - l[idx - 1]) / c[idx - 2]) * 100 <= adrAvg * 0.65;
    const tr2 = trDayToday && trRangePrev;
    if (tr2) {
      const win3h = Math.max(h[idx], h[idx - 1], h[idx - 2]);
      const win3l = Math.min(l[idx], l[idx - 1], l[idx - 2]);
      const buy = win3h * buyBuf;
      const stop = Math.min(win3l, buy * (1 - stopBufPct));
      const risk = buy > 0 ? ((buy - stop) / buy) * 100 : 999;
      candidates.push({ key: "tr", label: "TR买（区间整理）", buy, stop, risk, priority: 2, live: true });
    }
  }

  // --- VCP (volatility contraction) ---
  if (idx >= 20) {
    const rangeOf = (period) => {
      const hh = Math.max(...h.slice(idx - period + 1, idx + 1));
      const ll = Math.min(...l.slice(idx - period + 1, idx + 1));
      return ll > 0 ? ((hh - ll) / ll) * 100 : 999;
    };
    const r5 = rangeOf(5), r10 = rangeOf(10), r20 = rangeOf(20);
    const contracting = r5 < r10 * 0.9 && r10 < r20 * 0.9;
    const volDry = avgN(v, idx + 1, 5) <= volAvg20 * 0.9;
    let pullDays = 0;
    for (let i = idx - 9; i <= idx; i++) if (i > 0 && c[i] < c[i - 1]) pullDays++;
    const pivot = Math.max(...h.slice(Math.max(0, idx - 10), idx));
    const nearPivot = prevClose >= pivot * 0.95 && prevClose <= pivot;
    let score = 0;
    if (contracting) score += 2;
    if (volDry) score += 2;
    if (pullDays >= 2) score += 1;
    if (r5 <= 8) score += 1;
    if (nearPivot) score += 1;
    if (strongTrend) score += 2;
    if (closePos >= 0.65) score += 1;
    const buy = pivot * buyBuf;
    if (price > buy && score >= 7) {
      const stop = Math.min(Math.min(...l.slice(idx - 4, idx + 1)), buy * (1 - stopBufPct));
      const risk = buy > 0 ? ((buy - stop) / buy) * 100 : 999;
      candidates.push({ key: "vcp", label: score >= 9 ? "VCP+买" : "VCP买", buy, stop, risk, priority: 3, live: true, score });
    }
  }

  // --- Momentum breakout ---
  if (idx >= 20) {
    const pivot20 = Math.max(...h.slice(idx - 20, idx));
    const buy = pivot20 * buyBuf;
    if (price > buy && dayRet >= 4 && closePos >= 0.6 && ma50[idx] !== null && price > ma50[idx] && ma50Up) {
      const stop = Math.min(Math.min(l[idx], l[idx - 1]), buy * (1 - stopBufPct));
      const risk = buy > 0 ? ((buy - stop) / buy) * 100 : 999;
      candidates.push({ key: "momentum", label: "动量买", buy, stop, risk, priority: 4, live: true });
    }
  }

  // --- 52-week high breakout ---
  if (idx >= 250) {
    const pivotYear = Math.max(...h.slice(idx - 250, idx));
    const buy = pivotYear * buyBuf;
    if (price >= buy && closePos >= 0.5 && strongTrend) {
      const stop = buy * (1 - stopBufPct);
      const risk = buy > 0 ? ((buy - stop) / buy) * 100 : 999;
      candidates.push({ key: "yearhigh", label: "52周新高买", buy, stop, risk, priority: 5, live: true });
    }
  }

  // pick lowest-cost candidate (cheapest buy price wins; priority is the tiebreak)
  let selected = null;
  if (candidates.length) {
    selected = candidates
      .slice()
      .sort((a, b) => (a.buy !== b.buy ? a.buy - b.buy : a.priority - b.priority))[0];
  }
  const validToday = selected && selected.risk <= 7;
  const riskyToday = selected && selected.risk > 7;

  // scan back for the most recent VALID signal (any type) within the last 60 bars,
  // to report live position status (watch / stopped / 2R hit) even if today itself
  // has no fresh signal.
  let liveStatus = null;
  const lookback = Math.min(idx, 60);
  for (let back = 0; back <= lookback; back++) {
    const i = idx - back;
    if (i < 1) break;
    // re-evaluate a cheap pass: only reuse "today's" computed selected signal for i===idx
    if (i === idx && validToday) {
      const target2R = selected.buy + (selected.buy - selected.stop) * 2;
      let status = "运行中";
      for (let j = i + 1; j <= idx; j++) {
        if (c[j] < selected.stop) { status = "止损"; break; }
        if (h[j] >= target2R) { status = "2R止盈提示（建议减半仓）"; break; }
      }
      liveStatus = { ...selected, target2R, barsAgo: back, status };
      break;
    }
  }

  return {
    todaySignal: validToday ? { ...selected, target2R: selected.buy + (selected.buy - selected.stop) * 2 } : null,
    riskyToday: riskyToday ? selected : null,
    liveStatus,
    adrAvg,
  };
}

// ---------- main entry ----------
function analyzeStock(dailySeries, intradaySeries, meta) {
  const dates = dailySeries.dates;
  const h = cleanSeries(dailySeries.high);
  const l = cleanSeries(dailySeries.low);
  const c = cleanSeries(dailySeries.close);
  const o = cleanSeries(dailySeries.open);
  const v = dailySeries.volume.map((x) => x || 0);
  const n = c.length;
  const idx = n - 1;

  const price = meta.price ?? c[idx];
  // Always derive "yesterday's close" from our own series, not from Yahoo's
  // meta fields — see note in pages/api/analyze.js for why.
  const prevClose = c[idx - 1];
  const dayChangePct = pctChange(price, prevClose);

  // month-to-date / year-to-date change, computed from the daily series itself
  function periodReturn(cutoffDateStr) {
    const idxAt = dates.findIndex((d) => d.slice(0, 10) >= cutoffDateStr);
    if (idxAt === -1) return null;
    const baseIdx = Math.max(0, idxAt - 1);
    return pctChange(price, c[baseIdx]);
  }
  const now = new Date(dates[idx]);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const mtdPct = periodReturn(`${y}-${m}-01`);
  const ytdPct = periodReturn(`${y}-01-01`);

  const ma150 = sma(c, 150);

  const window20 = v.slice(Math.max(0, idx - 19), idx + 1);
  const avgVol20 = window20.reduce((a, b) => a + b, 0) / window20.length;
  const todayVol = v[idx];
  const volRatio = avgVol20 > 0 ? todayVol / avgVol20 : null;
  let volState = "正常区间";
  if (volRatio !== null) {
    if (volRatio >= 2) volState = "显著放量";
    else if (volRatio >= 1.5) volState = "温和放量";
    else if (volRatio <= 0.6) volState = "明显缩量";
  }
  let anomDays = 0;
  for (let i = Math.max(0, idx - 9); i <= idx; i++) {
    const base = v.slice(Math.max(0, i - 20), i).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(20, i));
    if (base > 0 && v[i] / base >= 2) anomDays++;
  }
  const avgDollarVol = avgVol20 * price;
  let liquidity = "中等";
  if (avgDollarVol >= 100_000_000) liquidity = "高流动性";
  else if (avgDollarVol < 10_000_000) liquidity = "低流动性（滑点风险需注意）";

  const oneYearBars = Math.min(n, 252);
  const win52 = { h: h.slice(n - oneYearBars), l: l.slice(n - oneYearBars) };
  const high52 = Math.max(...win52.h);
  const low52 = Math.min(...win52.l);
  const pctFromHigh52 = pctChange(price, high52);
  const pctFromLow52 = pctChange(price, low52);
  const rangePosition52 = high52 > low52 ? ((price - low52) / (high52 - low52)) * 100 : null;
  function returnOverBars(bars) {
    const j = idx - bars;
    if (j < 0) return null;
    return pctChange(price, c[j]);
  }
  const location = {
    high52,
    low52,
    pctFromHigh52,
    pctFromLow52,
    rangePosition52,
    ret1M: returnOverBars(21),
    ret3M: returnOverBars(63),
    ret6M: returnOverBars(126),
    ret1Y: returnOverBars(252),
    ret2Y: returnOverBars(504),
    ret3Y: returnOverBars(756),
  };

  const longView = computeTimeframeView(c, h, l, v, price, volRatio, {
    label: "长线",
    maFastPeriod: 50,
    maSlowPeriod: 200,
    stageMaPeriod: 150,
    stageSlopeLookback: 20,
    pivotLookback: Math.min(n, 500),
    pivotArm: 6,
    patternLookback: Math.min(n, 260),
    tightWindow: 60,
  });
  const swingView = computeTimeframeView(c, h, l, v, price, volRatio, {
    label: "中短线",
    maFastPeriod: 20,
    maSlowPeriod: 50,
    stageMaPeriod: 50,
    stageSlopeLookback: 10,
    pivotLookback: Math.min(n, 150),
    pivotArm: 4,
    patternLookback: Math.min(n, 70),
    tightWindow: 20,
  });
  swingView.classicSignals = computeClassicSignals(c, h, l, v, idx);
  swingView.location = classifyLocation(swingView.stage.level, location.rangePosition52, swingView.structure.structTxt, volRatio);
  swingView.bottomReversalChecklist = swingView.location.key === "bottom" ? computeBottomReversalChecklist(c, h, l, v, o, idx) : null;
  swingView.topReversalChecklist = swingView.location.key === "top" ? computeTopReversalChecklist(c, h, l, v, o, idx) : null;
  swingView.distributionCheck = computeDistributionVsShakeout(dates, c, h, l, v, o, idx);
  swingView.gaps = detectGaps(dates, c, h, l, o, idx, 60);
  swingView.macdRsi = readMACDRSI(c, idx);
  longView.macdRsi = readMACDRSI(c, idx);
  swingView.chipDistribution = computeChipDistribution(c, h, l, v, idx, 120);
  swingView.livermore = computeLivermoreSignal(c, h, l, v, o, idx);
  swingView.vcpStrategy = computeVCPStrategy(c, h, l, v, idx);
  const chartPatterns = detectClassicPatterns(dates, o, c, h, l, v, idx);
  const dayView = computeDayTradeView(intradaySeries);

  // 量化引擎当天真实会算出来的信号——跟quant候选池/回测用的是同一个函数，
  // 包括均线反转上穿/VCP/平台突破这几个之前"个股分析"页面完全没有展示过
  // 的策略，以及跨策略的多重确认标记（confluenceWith/bothMAFired）。之前
  // 这个tab只显示detectClassicPatterns那几种经典形态，测试的时候看不到
  // 全貌，容易跟量化引擎实际的判断对不上。
  let quantSignalsToday = [];
  try {
    quantSignalsToday = computeQuantStrategies(dates, o, c, h, l, v, idx);
  } catch (e) {
    quantSignalsToday = [];
  }

  // 新版个股分析页：日内/波段/长线三个维度，每个维度自带要画的线、结构(筑底/上升/顶部/下跌)、量价和建议
  let horizons = null;
  try {
    horizons = buildHorizons({ dates, open: o, high: h, low: l, close: c, volume: v }, intradaySeries);
  } catch (e) {
    horizons = null;
  }

  const chartN = Math.min(n, 756);
  const chart = {
    dates: dates.slice(-chartN),
    open: o.slice(-chartN),
    high: h.slice(-chartN),
    low: l.slice(-chartN),
    close: c.slice(-chartN),
    ma50: sma(c, 50).slice(-chartN),
    ma150: ma150.slice(-chartN),
    ma200: sma(c, 200).slice(-chartN),
    volume: v.slice(-chartN),
    offset: n - chartN, // subtract from a full-series index to get the index within this sliced chart array
  };

  return {
    symbol: meta.symbol,
    name: meta.name,
    exchange: meta.exchange,
    currency: meta.currency,
    price,
    prevClose,
    dayChangePct,
    mtdPct,
    ytdPct,
    marketTime: meta.marketTime,
    dataDelayNote: meta.dataDelayNote,
    volume: { todayVol, avgVol20, volRatio, volState, anomDays },
    liquidity: { avgDollarVol, label: liquidity },
    location,
    timeframes: { long: longView, swing: swingView, day: dayView },
    chartPatterns,
    quantSignalsToday,
    horizons,
    chart,
  };
}

module.exports = { analyzeStock, sma, findPivots, computeVCPStrategy, computeQuantStrategies, isSevereBreakdownBar, detectClassicPatterns };
