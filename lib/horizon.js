// lib/horizon.js
// 个股分析页的核心：把一段K线（日内5分钟 / 日线 / 周线）按 M→V→P 的顺序拆开：
//   M 结构：筑底 / 上升 / 顶部 / 下跌（+ 该用什么模式：趋势 / 恐慌反弹 / 空仓看戏）
//   V 量价：洗盘 / 抢筹 / 获利兑现 / 派发 + 努力vs结果
//   P 价格行为：在哪里动手、在哪里认错、仓位多大
// 同时输出要画在图上的东西：支撑压力位、趋势线、平台整理框、未回补缺口。
// 所有下标(i)都是"本次返回的bars数组"内的下标，前端直接按这个画，不用再换算。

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

function findPivots(high, low, arm) {
  const highs = [], lows = [];
  for (let i = arm; i < high.length - arm; i++) {
    let isH = true, isL = true;
    for (let j = i - arm; j <= i + arm; j++) {
      if (j === i) continue;
      if (high[j] >= high[i]) isH = false;
      if (low[j] <= low[i]) isL = false;
    }
    if (isH) highs.push({ i, val: high[i] });
    if (isL) lows.push({ i, val: low[i] });
  }
  return { highs, lows };
}

function atr(high, low, close, period = 14) {
  const tr = [];
  for (let i = 0; i < close.length; i++) {
    const prev = i > 0 ? close[i - 1] : close[i];
    tr.push(Math.max(high[i] - low[i], Math.abs(high[i] - prev), Math.abs(low[i] - prev)));
  }
  const out = new Array(close.length).fill(null);
  let sum = 0;
  for (let i = 0; i < tr.length; i++) {
    sum += tr[i];
    if (i >= period) sum -= tr[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

// 日线 → 周线（按周一归并）
function toWeekly(s) {
  const keyOf = (d) => {
    const dt = new Date(d);
    const day = dt.getUTCDay() || 7;
    const m = new Date(dt);
    m.setUTCDate(dt.getUTCDate() - day + 1);
    return m.toISOString().slice(0, 10);
  };
  const groups = [];
  let cur = null;
  s.dates.forEach((d, i) => {
    const k = keyOf(d);
    if (k !== cur) { groups.push([i]); cur = k; } else groups[groups.length - 1].push(i);
  });
  const out = { dates: [], open: [], high: [], low: [], close: [], volume: [] };
  groups.forEach((g) => {
    const f = g[0], l = g[g.length - 1];
    out.dates.push(s.dates[l]);
    out.open.push(s.open[f]);
    out.high.push(Math.max(...g.map((i) => s.high[i])));
    out.low.push(Math.min(...g.map((i) => s.low[i])));
    out.close.push(s.close[l]);
    out.volume.push(g.reduce((a, i) => a + (s.volume[i] || 0), 0));
  });
  return out;
}

// 价位聚类：相近的pivot高低点合并成一条水平位，被碰的次数越多越重要
function clusterLevels(pivots, tol) {
  const sorted = [...pivots].sort((a, b) => a.val - b.val);
  const clusters = [];
  sorted.forEach((p) => {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(p.val - last.level) / last.level <= tol) {
      last.vals.push(p.val);
      last.level = last.vals.reduce((a, b) => a + b, 0) / last.vals.length;
      last.touches++;
      last.lastI = Math.max(last.lastI, p.i);
    } else clusters.push({ level: p.val, vals: [p.val], touches: 1, lastI: p.i });
  });
  return clusters;
}

function detectPlatform(high, low, close, cfg) {
  const n = close.length;
  // 允许平台在最近几根之内刚刚结束（刚突破）
  for (let k = 4; k >= 0; k--) { // 先试"平台在几根之前结束"（刚突破），再试平台延续到现在
    const end = n - 1 - k;
    if (end < cfg.platformMinBars) break;
    let top = -Infinity, bot = Infinity, start = end;
    for (let i = end; i >= 0 && end - i + 1 <= cfg.platformMaxBars; i--) {
      const t = Math.max(top, high[i]), b = Math.min(bot, low[i]);
      if ((t - b) / b > cfg.platformMaxRange) break;
      if (Math.abs(close[end] - close[i]) / close[end] > cfg.platformMaxRange * 0.6) break; // 单边缓涨/缓跌不算平台
      top = t; bot = b; start = i;
    }
    if (end - start + 1 >= cfg.platformMinBars) {
      const price = close[n - 1];
      let status = "inside";
      if (price > top * 1.001) status = "up";
      else if (price < bot * 0.999) status = "down";
      return { start, end: status === "inside" ? n - 1 : end, top, bottom: bot, bars: (status === "inside" ? n - 1 : end) - start + 1, status };
    }
  }
  return null;
}

function detectGaps(open, high, low, close, cfg) {
  const gaps = [];
  for (let i = 1; i < close.length; i++) {
    if (low[i] > high[i - 1] * (1 + cfg.gapMinPct)) {
      gaps.push({ i, dir: "up", top: low[i], bottom: high[i - 1] });
    } else if (high[i] < low[i - 1] * (1 - cfg.gapMinPct)) {
      gaps.push({ i, dir: "down", top: low[i - 1], bottom: high[i] });
    }
  }
  // 只保留还没回补的
  return gaps
    .filter((g) => {
      for (let j = g.i + 1; j < close.length; j++) {
        if (g.dir === "up" && low[j] <= g.bottom) return false;
        if (g.dir === "down" && high[j] >= g.top) return false;
      }
      return true;
    })
    .slice(-3);
}

function trendlines(piv, close, n) {
  const lines = [];
  const L = piv.lows.slice(-3), H = piv.highs.slice(-3);
  if (L.length >= 2) {
    const a = L[L.length - 2], b = L[L.length - 1];
    if (b.val > a.val && b.i - a.i >= 3) {
      const slope = (b.val - a.val) / (b.i - a.i);
      const yEnd = b.val + slope * (n - 1 - b.i);
      let broken = false;
      for (let i = b.i + 1; i < n; i++) if (close[i] < (b.val + slope * (i - b.i)) * 0.99) broken = true;
      lines.push({ type: "up", x1: a.i, y1: a.val, x2: n - 1, y2: yEnd, broken, label: broken ? "上升线(已破)" : "上升趋势线" });
    }
  }
  if (H.length >= 2) {
    const a = H[H.length - 2], b = H[H.length - 1];
    if (b.val < a.val && b.i - a.i >= 3) {
      const slope = (b.val - a.val) / (b.i - a.i);
      const yEnd = b.val + slope * (n - 1 - b.i);
      let broken = false;
      for (let i = b.i + 1; i < n; i++) if (close[i] > (b.val + slope * (i - b.i)) * 1.01) broken = true;
      lines.push({ type: "down", x1: a.i, y1: a.val, x2: n - 1, y2: yEnd, broken, label: broken ? "下降线(已破)" : "下降趋势线" });
    }
  }
  return lines;
}

const STRUCT_META = {
  up: { label: "上升", icon: "↗", tone: "up" },
  base: { label: "筑底", icon: "⎯", tone: "base" },
  top: { label: "顶部震荡", icon: "⌒", tone: "top" },
  down: { label: "下跌", icon: "↘", tone: "down" },
};

function fmt(n, d = 2) { return Number(n).toFixed(d); }

// cfg: { key, label, maFast, maSlow, pivotArm, slopeLookback, flatPct, platformMinBars, platformMaxRange,
//        gapMinPct, volMaPeriod, extendedPct, panicDevPct, levelTol, unit }
function computeHorizonView(series, cfg) {
  const n = series.close.length;
  if (n < 30) return { available: false, key: cfg.key, label: cfg.label, note: "数据不足，无法判断" };

  const { open, high, low, close, volume, dates } = series;
  const price = close[n - 1];
  const nF = "MA" + cfg.maFast + (cfg.unit || ""), nS = "MA" + cfg.maSlow + (cfg.unit || "");
  const maF = series.maF, maS = series.maS;
  const volMa = sma(volume, cfg.volMaPeriod);
  const atrArr = atr(high, low, close, 14);
  const atrNow = atrArr[n - 1] || (Math.max(...high.slice(-14)) - Math.min(...low.slice(-14))) / 14;

  const piv = findPivots(high, low, cfg.pivotArm);

  // ---------- 画线：支撑/压力 ----------
  const clusters = clusterLevels([...piv.highs, ...piv.lows], cfg.levelTol);
  const sups = clusters.filter((c) => c.level < price * 0.998).sort((a, b) => b.level - a.level);
  const ress = clusters.filter((c) => c.level > price * 1.002).sort((a, b) => a.level - b.level);
  // 优先取碰过≥2次的，其次取最近的一个
  const pick = (arr) => {
    const strong = arr.filter((c) => c.touches >= 2).slice(0, 2);
    return strong.length ? strong : arr.slice(0, 1);
  };
  const levels = [
    ...pick(sups).map((c) => ({ kind: "support", price: c.level, touches: c.touches })),
    ...pick(ress).map((c) => ({ kind: "resistance", price: c.level, touches: c.touches })),
  ];

  const lines = trendlines(piv, close, n);
  const platform = detectPlatform(high, low, close, cfg);
  const gaps = detectGaps(open, high, low, close, cfg);

  // ---------- M：结构 ----------
  const slopeL = cfg.slopeLookback;
  const mf = maF[n - 1], mfPrev = maF[n - 1 - slopeL];
  const slopeFast = mf && mfPrev ? (mf - mfPrev) / mfPrev : 0;
  const ms = maS[n - 1], msPrev = maS[n - 1 - slopeL];
  const slopeSlow = ms && msPrev ? (ms - msPrev) / msPrev : 0;
  const flat = cfg.flatPct;
  const lastL = piv.lows.slice(-2), lastH = piv.highs.slice(-2);
  const higherLow = lastL.length === 2 ? lastL[1].val > lastL[0].val : null;
  const lowerHigh = lastH.length === 2 ? lastH[1].val < lastH[0].val : null;
  const higherHigh = lastH.length === 2 ? lastH[1].val > lastH[0].val : null;
  const lowerLow = lastL.length === 2 ? lastL[1].val < lastL[0].val : null;
  const hiAll = Math.max(...high), loAll = Math.min(...low);
  const winPos = hiAll > loAll ? (price - loAll) / (hiAll - loAll) : 0.5;
  // 判断是"顶部"还是"底部"要看更大的背景（日线用最近一年、周线用全部、日内用这两天），不能只看画出来的这一段
  const rangePos = series.ctxPos != null ? series.ctxPos : winPos;
  const loIdx = low.indexOf(loAll);
  const barsSinceLow = n - 1 - loIdx;
  const aboveFast = mf ? price > mf : null;
  const devFast = mf ? ((price - mf) / mf) * 100 : 0;

  let key;
  const atHighs = rangePos >= 0.85 && ms && price > ms && slopeSlow > flat; // 站上两条均线、慢线向上、在区间高位：创新高中的上升，不算顶部
  if (aboveFast && slopeFast > flat && higherLow !== false) key = "up";
  else if (atHighs && aboveFast) key = "up";
  else if (!aboveFast && slopeFast < -flat && (lowerHigh || lowerLow || (ms && price < ms))) key = "down";
  else if (rangePos >= 0.62 && (slopeFast <= flat || lowerHigh || !aboveFast)) key = "top";
  else if (rangePos <= 0.5 && barsSinceLow >= Math.max(8, n * 0.12) && slopeFast > -flat * 2) key = "base";
  else if (aboveFast && slopeFast > 0) key = "up";
  else if (!aboveFast && slopeFast < 0) key = "down";
  else key = rangePos >= 0.5 ? "top" : "base";

  const reasons = [];
  reasons.push(`价格在 ${nF} ${aboveFast ? "上方" : "下方"}（${devFast >= 0 ? "+" : ""}${fmt(devFast, 1)}%），${nF} ${slopeFast > flat ? "向上" : slopeFast < -flat ? "向下" : "走平"}`);
  if (ms) reasons.push(`价格在 ${nS} ${price > ms ? "上方" : "下方"}，${nS} ${slopeSlow > flat ? "向上" : slopeSlow < -flat ? "向下" : "走平"}`);
  if (higherLow !== null) reasons.push(higherLow ? `回调低点抬高（${fmt(lastL[0].val)} → ${fmt(lastL[1].val)}）` : `最近低点下移（${fmt(lastL[0].val)} → ${fmt(lastL[1].val)}）`);
  if (lastH.length === 2) reasons.push(higherHigh ? `高点抬高（${fmt(lastH[0].val)} → ${fmt(lastH[1].val)}）` : `高点下移（${fmt(lastH[0].val)} → ${fmt(lastH[1].val)}）`);
  reasons.push(`处于区间 ${fmt(rangePos * 100, 0)}% 位置（0%=区间最低，100%=最高）`);

  // 模式：趋势 / 恐慌反弹 / 空仓看戏
  let mode = "trend", modeText = "趋势模式：找突破或回踩买点";
  if (key === "down") {
    if (devFast <= -cfg.panicDevPct) { mode = "panic"; modeText = "恐慌出清区：只做快进快出的反弹，吃乖离修复就走"; }
    else { mode = "avoid"; modeText = "下跌中：不接飞刀，等筑底结构出现"; }
  } else if (key === "base") { mode = "watch"; modeText = "筑底观察：等放量突破平台/颈线再动手"; }
  else if (key === "top") { mode = "caution"; modeText = "顶部震荡：不追高，警惕派发，持仓看止损"; }
  if (key === "base" && !platform && Math.abs(slopeFast) <= flat) { mode = "chop"; modeText = "结构混沌：空仓看戏，或只用小仓位提前埋伏"; }

  // ---------- V：量价 ----------
  const vNow = volume[n - 1], vAvg = volMa[n - 1] || (volume.reduce((a, b) => a + b, 0) / n);
  const volRatio = vAvg ? vNow / vAvg : 1;
  const last5 = volume.slice(-5), prev5 = volume.slice(-10, -5);
  const avg5 = last5.reduce((a, b) => a + b, 0) / last5.length;
  const avgPrev5 = prev5.length ? prev5.reduce((a, b) => a + b, 0) / prev5.length : avg5;
  const volTrend = avgPrev5 ? avg5 / avgPrev5 : 1;
  const ratio5 = vAvg ? avg5 / vAvg : 1;
  const move5 = Math.abs(price - close[n - 6]) / (atrNow || 1);
  const retDown3 = close[n - 1] < close[n - 4];

  const volume_read = [];
  let volTag = null;
  const breakout = platform && platform.status === "up";
  const nearRes = ress[0] ? (ress[0].level - price) / price : null;
  if (breakout) {
    if (volRatio >= 1.3 || ratio5 >= 1.2) { volTag = "抢筹"; volume_read.push(`放量突破平台上沿 ${fmt(platform.top)}（量能 ${fmt(Math.max(volRatio, ratio5), 1)}x 均量）：资金抢筹`); }
    else { volTag = "无量突破"; volume_read.push(`突破平台上沿 ${fmt(platform.top)} 但量能只有 ${fmt(Math.max(volRatio, ratio5), 1)}x 均量：无量突破最容易失败，谨慎`); }
  } else if (platform && platform.status === "inside") {
    if (volTrend < 0.9) { volTag = "洗盘"; volume_read.push(`横盘 ${platform.bars} 根、量能逐步萎缩（近5根/前5根=${fmt(volTrend, 2)}）：浮筹洗净`); }
    else volume_read.push(`横盘 ${platform.bars} 根，量能没有明显萎缩（${fmt(volTrend, 2)}），洗盘还不充分`);
  } else if (key === "up" && retDown3 && ratio5 < 0.9) {
    volTag = "获利兑现"; volume_read.push(`上升中回调且缩量（${fmt(ratio5, 2)}x 均量）：获利兑现，主力未走`);
  } else if ((key === "top" || key === "down") && ratio5 >= 1.3 && move5 < 0.8) {
    volTag = "派发"; volume_read.push(`放量（${fmt(ratio5, 1)}x）但价格几乎没动：高位滞涨，借流动性派发的迹象`);
  }
  // 努力 vs 结果
  let effort = null;
  if (ratio5 >= 1.4 && move5 < 0.7) effort = key === "base" || key === "down" ? "放量不跌/不涨：下方有承接（吸收）" : "放量不涨：上方有抛压（吸收或派发）";
  else if (ratio5 <= 0.8 && move5 > 1.5) effort = "缩量大幅移动：缺少资金参与，持续性存疑";
  else if (ratio5 >= 1.2 && move5 > 1.5) effort = "放量且价格大幅推进：努力与结果一致，趋势健康";
  if (effort) volume_read.push("努力vs结果：" + effort);
  // 恐慌天量 → 骤减
  const panicIdx = (() => { for (let i = n - 1; i >= Math.max(0, n - 6); i--) if (volMa[i] && volume[i] >= volMa[i] * 2.5) return i; return -1; })();
  if (mode === "panic" && panicIdx >= 0) {
    const after = volume.slice(panicIdx + 1);
    const dry = after.length && after.every((x) => volMa[n - 1] && x < volMa[n - 1] * 0.7);
    volume_read.push(dry ? "暴跌天量后量能骤减：卖盘趋于枯竭，反弹条件具备" : "出现暴跌天量，但之后量能还没明显枯竭，再等等");
  }
  if (!volume_read.length) volume_read.push(`量能 ${fmt(volRatio, 1)}x 均量，没有明显的洗盘/抢筹/派发特征`);

  // ---------- P：价格行为 ----------
  const lastLowPiv = piv.lows.length ? piv.lows[piv.lows.length - 1].val : Math.min(...low.slice(-10));
  const nextRes = ress[0] ? ress[0].level : null;
  const bullishBar = close[n - 1] > open[n - 1];
  const pullbackMA = key === "up" && mf && Math.abs(price - mf) / mf < 0.015 && bullishBar && ratio5 < 1.0;
  let verdict = "观望", tone = "wait", headline = "", entry = null, stop = null, target = null, trigger = null;

  if (key === "up") {
    if (breakout && volTag === "抢筹") {
      verdict = "可买入（放量突破）"; tone = "buy";
      entry = price; stop = Math.min(platform.bottom, lastLowPiv) * 0.995; target = price + (price - stop) * 1.5;
      headline = `上升结构中放量突破平台 ${fmt(platform.top)}`;
    } else if (pullbackMA) {
      verdict = "可买入（回踩均线）"; tone = "buy";
      entry = price; stop = Math.min(mf, lastLowPiv) * 0.995; target = price + (price - stop) * 1.5;
      headline = `缩量回踩 ${nF} 后收阳`;
    } else if (devFast > cfg.extendedPct) {
      verdict = "持有，不追高"; tone = "hold";
      headline = `股价偏离 ${nF} 已 ${fmt(devFast, 1)}%，等回踩再考虑加仓`;
      stop = mf * 0.99;
    } else {
      verdict = "持有 / 等回踩"; tone = "hold";
      headline = nextRes ? `上升趋势未破，等待缩量回踩 ${nF}（${fmt(mf)}）或放量过 ${fmt(nextRes)}` : `上升趋势未破，等待缩量回踩 ${nF}`;
      stop = Math.min(mf, lastLowPiv) * 0.995;
      trigger = nextRes;
    }
  } else if (key === "base") {
    const neck = platform ? platform.top : nextRes;
    if (breakout && volTag === "抢筹") {
      verdict = "可小仓试仓（筑底突破）"; tone = "buy";
      entry = price; stop = platform.bottom * 0.995; target = price + (price - stop) * 1.5;
      headline = `筑底平台放量突破 ${fmt(platform.top)}，结构可能转为上升`;
    } else {
      verdict = "观望（等突破确认）"; tone = "wait";
      headline = neck ? `筑底中，等放量站上 ${fmt(neck)} 再动手；跌破 ${fmt(platform ? platform.bottom : lastLowPiv)} 则结构失效` : "筑底中，等放量突破近期高点";
      trigger = neck;
      stop = platform ? platform.bottom * 0.995 : lastLowPiv * 0.995;
    }
  } else if (key === "top") {
    if (volTag === "派发" || (platform && platform.status === "down")) { verdict = "减仓 / 不碰"; tone = "reduce"; headline = "高位出现派发迹象或平台已跌破，持仓者收紧止损"; }
    else { verdict = "不追高，持仓看止损"; tone = "reduce"; headline = "顶部震荡区，上方空间有限；跌破 MA" + cfg.maFast + " 且放量则离场"; }
    stop = mf ? mf * 0.99 : lastLowPiv;
  } else { // down
    if (mode === "panic") { verdict = "只做恐慌反弹（快进快出）"; tone = "wait"; headline = "严重偏离均线；等暴跌天量+缩量+长下影/收复阴线一半的阳线再说，赚乖离修复就走"; stop = Math.min(...low.slice(-5)) * 0.995; target = mf; }
    else { verdict = "回避"; tone = "avoid"; headline = "下跌结构：均线下行、高低点下移，不接飞刀"; }
  }

  // 目标价按盈亏比1:1.5从止损反推（盈亏比是算目标的工具，不是买不买的门槛）；目标前面若有压力位就单独提示
  let resistanceAhead = null;
  if (tone === "buy" && target && nextRes && nextRes > price && nextRes < target) resistanceAhead = nextRes;
  let rr = null, riskPct = null, posPct = null;
  if (entry && stop && stop < entry) {
    riskPct = ((entry - stop) / entry) * 100;
    posPct = Math.min(100, 100 / riskPct); // 单笔最大亏损=总资金1% → 仓位=1%/每股风险%
    if (target) rr = (target - entry) / (entry - stop);
  }

  // 缺口读数
  const gapNotes = gaps.map((g) => `${g.dir === "up" ? "向上" : "向下"}缺口未补 ${fmt(g.bottom)}-${fmt(g.top)}（${g.dir === "up" ? "下沿可作支撑，跌破则缺口失效" : "上沿是压力，收回则转强"}）`);

  // 输出的bars：把 ma 一起带上
  const bars = {
    dates, open, high, low, close, volume,
    maFast: maF, maSlow: maS,
  };

  return {
    available: true,
    key: cfg.key,
    label: cfg.label,
    maFastPeriod: cfg.maFast,
    maSlowPeriod: cfg.maSlow,
    bars,
    overlays: { levels, lines, platform, gaps, vwap: series.vwap || null },
    structure: { key, ...STRUCT_META[key], reasons, mode, modeText },
    volume: { ratio: volRatio, tag: volTag, notes: volume_read },
    advice: {
      verdict, tone, headline, entry, stop, target, trigger, rr, riskPct, posPct, resistanceAhead,
      gapNotes,
    },
  };
}


function cleanBars(s) {
  const out = { dates: [], open: [], high: [], low: [], close: [], volume: [] };
  for (let i = 0; i < s.close.length; i++) {
    if ([s.open[i], s.high[i], s.low[i], s.close[i]].some((x) => x === null || x === undefined || isNaN(x))) continue;
    out.dates.push(s.dates[i]); out.open.push(s.open[i]); out.high.push(s.high[i]);
    out.low.push(s.low[i]); out.close.push(s.close[i]); out.volume.push(s.volume[i] || 0);
  }
  return out;
}

function withMAs(s, fast, slow, show, ctx) {
  const maF = sma(s.close, fast), maS = sma(s.close, slow);
  const from = Math.max(0, s.close.length - show);
  const cut = (a) => a.slice(from);
  const ctxN = Math.min(s.close.length, ctx || s.close.length);
  const cHi = Math.max(...s.high.slice(-ctxN)), cLo = Math.min(...s.low.slice(-ctxN));
  const price = s.close[s.close.length - 1];
  const ctxPos = cHi > cLo ? (price - cLo) / (cHi - cLo) : 0.5;
  return { dates: cut(s.dates), open: cut(s.open), high: cut(s.high), low: cut(s.low), close: cut(s.close), volume: cut(s.volume), maF: cut(maF), maS: cut(maS), from, ctxPos };
}

const CFG = {
  day: { key: "day", label: "日内", maFast: 20, maSlow: 50, pivotArm: 3, slopeLookback: 10, flatPct: 0.0008, platformMinBars: 12, platformMaxBars: 60, platformMaxRange: 0.006, gapMinPct: 0.004, volMaPeriod: 20, extendedPct: 1.5, panicDevPct: 3, levelTol: 0.002, unit: "(5分)" },
  swing: { key: "swing", label: "波段", maFast: 20, maSlow: 50, pivotArm: 4, slopeLookback: 10, flatPct: 0.004, platformMinBars: 12, platformMaxBars: 60, platformMaxRange: 0.12, gapMinPct: 0.008, volMaPeriod: 20, extendedPct: 10, panicDevPct: 12, levelTol: 0.012, unit: "" },
  long: { key: "long", label: "长线", maFast: 10, maSlow: 40, pivotArm: 3, slopeLookback: 8, flatPct: 0.01, platformMinBars: 8, platformMaxBars: 40, platformMaxRange: 0.25, gapMinPct: 0.02, volMaPeriod: 20, extendedPct: 25, panicDevPct: 25, levelTol: 0.03, unit: "周" },
};

// daily: {dates,open,high,low,close,volume}（原始，可含null）；intraday: 5分钟线或null
function buildHorizons(daily, intraday) {
  const d = cleanBars(daily);
  const out = {};
  out.swing = computeHorizonView(withMAs(d, 20, 50, 130, 252), CFG.swing);
  out.long = computeHorizonView(withMAs(toWeekly(d), 10, 40, 156, 156), CFG.long);
  if (intraday && intraday.close && intraday.close.length >= 30) {
    const m = cleanBars(intraday);
    const keys = [...new Set(m.dates.map((x) => x.slice(0, 10)))];
    const keep = keys.slice(-2);
    const firstIdx = m.dates.findIndex((x) => keep.includes(x.slice(0, 10)));
    const s = withMAs(m, 20, 50, m.close.length - firstIdx);
    // 按交易日重置的VWAP
    let pv = 0, vs = 0, curDay = null;
    s.vwap = s.close.map((c, i) => {
      const day = s.dates[i].slice(0, 10);
      if (day !== curDay) { pv = 0; vs = 0; curDay = day; }
      const t = (s.high[i] + s.low[i] + c) / 3;
      pv += t * s.volume[i]; vs += s.volume[i];
      return vs > 0 ? pv / vs : c;
    });
    out.day = computeHorizonView(s, CFG.day);
  } else out.day = { available: false, key: "day", label: "日内", note: "暂无可用的日内分钟线数据（休市或数据源未返回）" };
  return out;
}

module.exports = { computeHorizonView, buildHorizons, toWeekly, sma };
