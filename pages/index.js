import { useEffect, useRef, useState, forwardRef, useImperativeHandle } from "react";
import Head from "next/head";

// ---- i18n：设备本地记住的中英文切换，不依赖登录 ----
// 用法：tr(lang, "中文原文", "English text") —— 直接在调用点写两种语言，
// 不用单独维护一个key字典再去对应，改文案的时候两个语言挨在一起改不容易漏。
// 这一批先覆盖：导航、各tab的section标题/按钮/常见行标签/状态词。
// 暂不包含：后端生成的策略触发原因这类长句（reason字段，中文，还没翻）、
// 策略速查表的大段说明文字——这两块文字量大且很多是动态拼接的，留到下一批。
function tr(lang, zh, en) {
  return lang === "en" ? en : zh;
}

function fmt(n, d = 2) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  return Number(n).toFixed(d);
}
function fmtPct(n, d = 2) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  return (n >= 0 ? "+" : "") + Number(n).toFixed(d) + "%";
}
// 多重确认：同一天不止一个策略/均线周期一起触发，数出总共几个，星星数量跟着数量走
// （不是固定一颗星）——count里的1是它自己，再加上bothMAFired（MA50/MA200同时触发，
// 算一个额外确认）和confluenceWith里列出的其他策略个数。
function confluenceCount(item) {
  const count = 1 + (item.bothMAFired ? 1 : 0) + (item.confluenceWith && item.confluenceWith.length ? item.confluenceWith.length : 0);
  if (count <= 1) return null;
  const names = { 2: "双重确认", 3: "三重确认", 4: "四重确认", 5: "五重确认" };
  return { count, stars: "⭐".repeat(Math.min(count, 5)), label: names[count] || `${count}重确认` };
}

function fmtBig(n) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return n.toFixed(0);
}
function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

const TABS = [
  { key: "long", label: { zh: "长线", en: "Long-term" } },
  { key: "swing", label: { zh: "中短线", en: "Swing" } },
  { key: "day", label: { zh: "Day Trade", en: "Day Trade" } },
];

async function loadWatchlistServer() {
  try {
    const res = await fetch("/api/watchlist");
    const d = await res.json();
    if (d.ok && Array.isArray(d.folders)) return d.folders;
  } catch (e) {}
  return null;
}
async function saveWatchlistServer(folders) {
  try {
    await fetch("/api/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders }),
    });
  } catch (e) {}
}

function Watchlist({ folders, onPick, onChange, currentSymbol }) {
  const [expanded, setExpanded] = useState({});
  const [addingTo, setAddingTo] = useState(null);

  function toggle(id) { setExpanded((e) => ({ ...e, [id]: !e[id] })); }
  function removeSymbol(folderId, sym) {
    const next = folders.map((f) => (f.id === folderId ? { ...f, symbols: f.symbols.filter((s) => s !== sym) } : f));
    onChange(next);
  }
  function addSymbolToFolder(folderId) {
    if (!currentSymbol) return;
    const next = folders.map((f) =>
      f.id === folderId && !f.symbols.includes(currentSymbol) ? { ...f, symbols: [...f.symbols, currentSymbol] } : f
    );
    onChange(next);
    setAddingTo(null);
  }
  function createFolder() {
    const name = window.prompt("新分组名称，比如「科技股」「观察中」：");
    if (!name || !name.trim()) return;
    const next = [...folders, { id: "f" + Date.now(), name: name.trim(), symbols: [] }];
    onChange(next);
  }
  function deleteFolder(id) {
    if (folders.length <= 1) return;
    if (!window.confirm("删除这个分组？里面的股票也会一起移除。")) return;
    onChange(folders.filter((f) => f.id !== id));
  }

  return (
    <div className="watchlistBox">
      <div className="watchlistHeader">
        <span>自选股</span>
        <div style={{ display: "flex", gap: 6 }}>
          {currentSymbol && (
            <button className="wlSmallBtn" onClick={() => setAddingTo(addingTo ? null : "pick")}>+ 加入自选</button>
          )}
          <button className="wlSmallBtn" onClick={createFolder}>+ 新分组</button>
        </div>
      </div>
      {addingTo === "pick" && (
        <div className="wlAddPicker">
          {folders.map((f) => (
            <button key={f.id} onClick={() => addSymbolToFolder(f.id)}>{f.name}</button>
          ))}
        </div>
      )}
      {folders.map((f) => (
        <div key={f.id} className="wlFolder">
          <div className="wlFolderHead" onClick={() => toggle(f.id)}>
            <span>{expanded[f.id] === false ? "▸" : "▾"} {f.name} ({f.symbols.length})</span>
            {folders.length > 1 && <span className="wlDelete" onClick={(e) => { e.stopPropagation(); deleteFolder(f.id); }}>删除</span>}
          </div>
          {expanded[f.id] !== false && (
            <div className="wlSymbols">
              {f.symbols.length === 0 && <span className="wlEmpty">空</span>}
              {f.symbols.map((s) => (
                <span key={s} className="wlChip">
                  <span onClick={() => onPick(s)}>{s}</span>
                  <i onClick={() => removeSymbol(f.id, s)}>×</i>
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function StageGauge({ stage }) {
  const colors = { 1: "var(--blue)", 2: "var(--up)", 3: "var(--gold)", 4: "var(--down)" };
  const labels = ["Stage 1\n筑底", "Stage 2\n上升", "Stage 3\n顶部", "Stage 4\n下跌"];
  return (
    <div className="stageGauge">
      <div className="label">Weinstein 阶段结构</div>
      <div className="stageTrack">
        {[1, 2, 3, 4].map((s) => (
          <div key={s} className={"stageSeg" + (s <= stage.level ? " active" : "")} style={{ "--seg-color": colors[stage.level] }} />
        ))}
      </div>
      <div className="stageLabels">
        {labels.map((l, i) => (
          <div key={i} className={i + 1 === stage.level ? "on" : ""}>
            {l.split("\n").map((t, j) => (
              <span key={j}>
                {t}
                {j === 0 && <br />}
              </span>
            ))}
          </div>
        ))}
      </div>
      <div className="stageNow">
        <div className="badge" style={{ color: colors[stage.level] }}>{stage.name}</div>
        <div className="desc">{stage.desc}</div>
      </div>
    </div>
  );
}

function resampleOHLC(chart, offset, mode) {
  const { dates, open, high, low, close, ma50, ma150, ma200, volume } = chart;
  if (mode === "D") return { dates, open, high, low, close, ma50, ma150, ma200, volume, indexMap: dates.map((_, i) => i + offset) };
  const keyOf = (d) => {
    const dt = new Date(d);
    if (mode === "W") {
      const day = dt.getUTCDay() || 7;
      const monday = new Date(dt);
      monday.setUTCDate(dt.getUTCDate() - day + 1);
      return monday.toISOString().slice(0, 10);
    }
    return d.slice(0, 7); // YYYY-MM
  };
  const groups = [];
  let curKey = null;
  dates.forEach((d, i) => {
    const k = keyOf(d);
    if (k !== curKey) {
      groups.push({ key: k, idxs: [i] });
      curKey = k;
    } else {
      groups[groups.length - 1].idxs.push(i);
    }
  });
  const rDates = [], rOpen = [], rHigh = [], rLow = [], rClose = [], rMa50 = [], rMa150 = [], rMa200 = [], rVol = [], indexMap = [];
  groups.forEach((g) => {
    const first = g.idxs[0];
    const last = g.idxs[g.idxs.length - 1];
    rDates.push(dates[last]);
    rOpen.push(open[first]);
    rHigh.push(Math.max(...g.idxs.map((i) => high[i])));
    rLow.push(Math.min(...g.idxs.map((i) => low[i])));
    rClose.push(close[last]);
    rMa50.push(ma50[last]);
    rMa150.push(ma150[last]);
    rMa200.push(ma200[last]);
    rVol.push(g.idxs.reduce((a, i) => a + (volume[i] || 0), 0));
    indexMap.push(last + offset);
  });
  return { dates: rDates, open: rOpen, high: rHigh, low: rLow, close: rClose, ma50: rMa50, ma150: rMa150, ma200: rMa200, volume: rVol, indexMap };
}

const Chart = forwardRef(function Chart({ chart, sup, res, pattern, markers, forceInterval, costLine }, ref) {

  const canvasRef = useRef(null);

  useImperativeHandle(ref, () => ({
    async copyImage() {
      const canvas = canvasRef.current;
      if (!canvas) return { ok: false, error: "图表还没准备好" };
      // draw onto a temp canvas with a solid background, since the chart
      // canvas itself has a transparent background and pasted images look
      // odd on light-background apps otherwise
      const tmp = document.createElement("canvas");
      tmp.width = canvas.width;
      tmp.height = canvas.height;
      const tctx = tmp.getContext("2d");
      tctx.fillStyle = "#0A0C10";
      tctx.fillRect(0, 0, tmp.width, tmp.height);
      tctx.drawImage(canvas, 0, 0);
      return new Promise((resolve) => {
        tmp.toBlob(async (blob) => {
          if (!blob) return resolve({ ok: false, error: "导出图片失败" });
          try {
            if (navigator.clipboard && window.ClipboardItem) {
              await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
              resolve({ ok: true });
            } else {
              // fallback: trigger a download instead
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url; a.download = "chart.png"; a.click();
              URL.revokeObjectURL(url);
              resolve({ ok: true, downloaded: true });
            }
          } catch (e) {
            resolve({ ok: false, error: e.message });
          }
        }, "image/png");
      });
    },
  }));

  const [interval_, setInterval_] = useState(forceInterval || "D");
  const [zoomBars, setZoomBars] = useState(150);
  useEffect(() => { if (forceInterval) setInterval_(forceInterval); }, [forceInterval]);

  const resampled = resampleOHLC(chart, chart.offset, interval_);
  const totalBars = resampled.dates.length;
  const maxZoom = totalBars;
  const minZoom = Math.min(20, totalBars);
  const N = Math.min(zoomBars, totalBars);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !chart) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 680;
    const cssH = 280;
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const c = resampled.close.slice(-N);
    const o = resampled.open.slice(-N);
    const hi = resampled.high.slice(-N);
    const lo = resampled.low.slice(-N);
    const ma50 = resampled.ma50.slice(-N);
    const ma150 = resampled.ma150.slice(-N);
    const ma200 = resampled.ma200.slice(-N);
    const v = resampled.volume.slice(-N);
    const ds = resampled.dates.slice(-N);
    const idxMap = resampled.indexMap.slice(-N);

    const priceTop = 18;
    const priceH = cssH * 0.62;
    const volTop = priceTop + priceH + 14;
    const volH = cssH * 0.16;
    const axisTop = volTop + volH + 8;

    const patternVals = pattern ? [pattern.buy, pattern.stop, pattern.target, pattern.target2].filter((x) => x != null) : [];
    const all = [...hi, ...lo, sup, res, costLine, ...patternVals].filter((x) => x !== null && x !== undefined && !isNaN(x));
    const maxP = Math.max(...all);
    const minP = Math.min(...all);
    const pad = (maxP - minP) * 0.06 || 1;
    const yMax = maxP + pad;
    const yMin = minP - pad;
    const x = (i) => (N > 1 ? (i / (N - 1)) * cssW : cssW / 2);
    const y = (p) => priceTop + priceH - ((p - yMin) / (yMax - yMin)) * priceH;

    function line(arr, color, width = 1.6) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      let started = false;
      arr.forEach((val, i) => {
        if (val === null || val === undefined || isNaN(val)) return;
        const px = x(i);
        const py = y(val);
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    function hLine(level, color, label) {
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 1.3;
      ctx.moveTo(0, y(level)); ctx.lineTo(cssW, y(level)); ctx.stroke();
      ctx.setLineDash([]);
      if (label) {
        ctx.font = "10px monospace";
        ctx.fillStyle = color;
        ctx.fillText(label, cssW - 70, y(level) - 4);
      }
    }

    // highlighted range + stop/target lines for the currently-selected pattern
    if (pattern && interval_ === "D" && pattern.points && pattern.points.length) {
      const firstIdxMap = idxMap[0];
      const startRel = Math.max(0, Math.min(...pattern.points.map((p) => p.i)) - firstIdxMap);
      const endRel = N - 1;
      ctx.fillStyle = "rgba(232,169,59,.07)";
      ctx.fillRect(x(startRel), priceTop, x(endRel) - x(startRel), priceH);
      if (pattern.stop != null) hLine(pattern.stop, "#FF5C5C", "止损 " + fmt(pattern.stop));
      if (pattern.target != null) hLine(pattern.target, "#5BE0D8", "目标1 " + fmt(pattern.target));
      if (pattern.target2 != null) hLine(pattern.target2, "#3FA9F5", "目标2 " + fmt(pattern.target2));
    } else {
      if (sup) hLine(sup, "#2FD675");
      if (res) hLine(res, "#FF5C5C");
    }
    if (costLine) hLine(costLine, "#B183FF", "成本 " + fmt(costLine));

    line(ma200, "#B183FF", 1.3);
    line(ma150, "#E8A93B", 1.3);
    line(ma50, "#5B9DF9", 1.3);

    // candlesticks
    const bw = Math.max(1.5, Math.min(7, (cssW / N) * 0.62));
    for (let i = 0; i < N; i++) {
      if (o[i] == null || hi[i] == null || lo[i] == null || c[i] == null) continue;
      const up = c[i] >= o[i];
      const color = up ? "#2FD675" : "#FF5C5C";
      const px = x(i);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, y(hi[i]));
      ctx.lineTo(px, y(lo[i]));
      ctx.stroke();
      const bodyTop = y(Math.max(o[i], c[i]));
      const bodyBot = y(Math.min(o[i], c[i]));
      ctx.fillStyle = color;
      ctx.fillRect(px - bw / 2, bodyTop, bw, Math.max(1, bodyBot - bodyTop));
    }

    const maxV = Math.max(...v.filter((x) => x)) || 1;
    v.forEach((val, i) => {
      if (!val) return;
      const barH = (val / maxV) * volH;
      const up = i > 0 ? c[i] >= c[i - 1] : true;
      ctx.fillStyle = up ? "rgba(47,214,117,.55)" : "rgba(255,92,92,.55)";
      ctx.fillRect(x(i) - 1.2, volTop + volH - barH, 2.4, barH);
    });

    // pattern annotation (only meaningful/aligned in daily mode, since point
    // indices refer to daily bars)
    if (pattern && interval_ === "D" && pattern.points) {
      const firstIdxMap = idxMap[0];
      pattern.points.forEach((pt) => {
        const rel = pt.i - firstIdxMap;
        if (rel < 0 || rel >= N) return;
        const px = x(rel);
        const py = y(pt.price);
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fillStyle = "#E8A93B";
        ctx.fill();
        ctx.font = "10px monospace";
        ctx.fillStyle = "#E8A93B";
        ctx.fillText(pt.label, px + 6, py - 6);
      });
    }

    // buy/sell transaction markers
    if (markers && markers.length) {
      const firstIdxMap = idxMap[0];
      markers.forEach((m) => {
        const rel = m.chartIdx - firstIdxMap;
        if (rel < 0 || rel >= N) return;
        const px = x(rel);
        const isBuy = m.type === "buy";
        const py = y(m.price);
        ctx.beginPath();
        if (isBuy) { ctx.moveTo(px, py + 8); ctx.lineTo(px - 6, py + 16); ctx.lineTo(px + 6, py + 16); }
        else { ctx.moveTo(px, py - 8); ctx.lineTo(px - 6, py - 16); ctx.lineTo(px + 6, py - 16); }
        ctx.closePath();
        ctx.fillStyle = isBuy ? "#2FD675" : "#FF5C5C";
        ctx.fill();
        ctx.font = "9px monospace";
        ctx.fillText((isBuy ? "B " : "S ") + m.price.toFixed(2), px + 8, isBuy ? py + 20 : py - 12);
      });
    }

    // x-axis date labels
    ctx.fillStyle = "#7C8494";
    ctx.font = "10px monospace";
    ctx.textAlign = "center";
    const tickCount = Math.min(5, N);
    for (let t = 0; t < tickCount; t++) {
      const i = Math.round((t / (tickCount - 1 || 1)) * (N - 1));
      const label = ds[i] ? ds[i].slice(0, interval_ === "M" ? 7 : 10) : "";
      ctx.fillText(label, x(i), axisTop + 10);
    }
    ctx.textAlign = "left";
  }, [chart, sup, res, pattern, markers, costLine, interval_, N]);

  return (
    <div className="chartWrap">
      {!forceInterval && (
      <div className="chartControls">
        <div className="intervalToggle">
          {[{ k: "D", l: "日线" }, { k: "W", l: "周线" }, { k: "M", l: "月线" }].map((o) => (
            <button key={o.k} className={interval_ === o.k ? "active" : ""} onClick={() => { setInterval_(o.k); setZoomBars(o.k === "D" ? 150 : o.k === "W" ? 104 : 36); }}>{o.l}</button>
          ))}
        </div>
        <div className="zoomRow">
          <span>缩放</span>
          <input type="range" min={minZoom} max={maxZoom} value={N} onChange={(e) => setZoomBars(Number(e.target.value))} />
          <span>{N}根</span>
        </div>
      </div>
      )}
      <canvas ref={canvasRef} height={280} />
      <div className="chartLegend">
        <span><i style={{ background: "#2FD675" }} />阳线</span>
        <span><i style={{ background: "#FF5C5C" }} />阴线</span>
        <span><i style={{ background: "#5B9DF9" }} />MA50</span>
        <span><i style={{ background: "#E8A93B" }} />MA150</span>
        <span><i style={{ background: "#B183FF" }} />MA200</span>
        {pattern ? (
          <>
            <span><i style={{ background: "#FF5C5C", height: 6 }} />止损</span>
            <span><i style={{ background: "#5BE0D8", height: 6 }} />目标</span>
          </>
        ) : (
          <>
            <span><i style={{ background: "#2FD675", height: 6 }} />支撑</span>
            <span><i style={{ background: "#FF5C5C", height: 6 }} />压力</span>
          </>
        )}
      </div>
    </div>
  );
});

function CollapsibleSection({ title, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="section">
      <div className="secTitle collapsibleHead" onClick={() => setOpen(!open)}>
        <span>{title}</span>
        <span className="collapseIcon">{open ? "\u2212" : "+"}</span>
      </div>
      {open && <div className="secBody">{children}</div>}
    </div>
  );
}



function computeLots(txns) {
  const buys = txns.filter((t) => t.type === "buy").map((t) => ({ ...t, remaining: t.shares }));
  const sells = txns.filter((t) => t.type === "sell").sort((a, b) => new Date(a.date) - new Date(b.date));
  for (const s of sells) {
    let toSell = s.shares;
    for (const b of buys) {
      if (toSell <= 0) break;
      const consume = Math.min(b.remaining, toSell);
      b.remaining -= consume;
      toSell -= consume;
    }
  }
  return buys.filter((b) => b.remaining > 0.0001);
}

function AnalysisTab({ data, tf, summary, txnForm, setTxnForm, onAdd, onDelete, txnStatus, chartMode, setChartMode, lang }) {
  const price = data.price;
  const { txns, shares, avgCost, realizedPnl } = summary;
  const unrealizedPnl = avgCost !== null ? (price - avgCost) * shares : null;
  const unrealizedPct = avgCost !== null ? ((price - avgCost) / avgCost) * 100 : null;
  const chip = tf.chipDistribution;
  const macdRsi = tf.macdRsi;
  const lm = tf.livermore;
  const lots = computeLots(txns);

  const markers = txns.map((t) => {
    const idx = data.chart.dates.findIndex((d) => d.slice(0, 10) >= t.date.slice(0, 10));
    const localIdx = idx === -1 ? data.chart.dates.length - 1 : idx;
    // idxMap inside <Chart> is expressed in full-series indices (chart.offset + local index),
    // so marker positions must be converted the same way or they land off-canvas.
    return { ...t, chartIdx: localIdx + (data.chart.offset || 0) };
  });

  return (
    <div>
      <div className="section">
        <div className="secTitle">持仓记录</div>
        <div className="twoCol">
          <div>
            <div className="row"><div className="k">持有股数</div><div className="v">{shares || 0}</div></div>
            <div className="row"><div className="k">平均成本</div><div className="v">{avgCost !== null ? "$" + fmt(avgCost) : "—"}</div></div>
          </div>
          <div>
            <div className="row"><div className="k">浮动盈亏</div><div className="v">{unrealizedPnl !== null ? <span className={unrealizedPnl >= 0 ? "up" : "down"}>${fmt(unrealizedPnl)}（{fmtPct(unrealizedPct)}）</span> : "—"}</div></div>
            <div className="row"><div className="k">已实现盈亏</div><div className="v"><span className={realizedPnl >= 0 ? "up" : "down"}>${fmt(realizedPnl)}</span></div></div>
          </div>
        </div>

        <div className="txnForm">
          <select value={txnForm.type} onChange={(e) => setTxnForm({ ...txnForm, type: e.target.value })}>
            <option value="buy">买入</option>
            <option value="sell">卖出</option>
          </select>
          <input type="number" placeholder="价格" value={txnForm.price} onChange={(e) => setTxnForm({ ...txnForm, price: e.target.value })} />
          <input type="number" placeholder="股数" value={txnForm.shares} onChange={(e) => setTxnForm({ ...txnForm, shares: e.target.value })} />
          <input type="date" value={txnForm.date} onChange={(e) => setTxnForm({ ...txnForm, date: e.target.value })} />
          <button className="wlSmallBtn" onClick={onAdd}>+ 记录</button>
        </div>
        {txnStatus && <div className="note">{txnStatus}</div>}

        {txns.length > 0 && (
          <div style={{ marginTop: 10 }}>
            {txns.slice().reverse().map((t) => (
              <div key={t.id} className="row">
                <div className="k">{t.date.slice(0, 10)} · {t.type === "buy" ? "买入" : "卖出"}</div>
                <div className="v">${fmt(t.price)} × {t.shares} <i className="wlDelete" style={{ marginLeft: 8, cursor: "pointer" }} onClick={() => onDelete(t.id)}>删除</i></div>
              </div>
            ))}
          </div>
        )}

        {lots.length > 1 && (
          <div style={{ marginTop: 10, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
            <div className="colHead">分批持仓明细（每笔单独盈亏）</div>
            {lots.map((l) => {
              const pnl = (price - l.price) * l.remaining;
              const pct = ((price - l.price) / l.price) * 100;
              return (
                <div key={l.id} className="row">
                  <div className="k">{l.date.slice(0, 10)} 买入 ${fmt(l.price)} × {l.remaining}{l.remaining !== l.shares ? `（原${l.shares}，已减仓）` : ""}</div>
                  <div className="v"><span className={pnl >= 0 ? "up" : "down"}>${fmt(pnl)}（{fmtPct(pct)}）</span></div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {lm && (
        <div className="section" style={{ borderColor: "var(--gold)" }}>
          <div className="secTitle">利弗莫尔信号（结合你的持仓）</div>
          <div className={"decisionBox " + lm.verdictClass}>
            <div className="verdict">{lm.stepLabel}</div>
            <div className="reason">{lm.note}</div>
            <div className="metrics">
              <div className="metric"><div className="k">当前移动止损/参考位</div><div className="v">{lm.stop ? "$" + fmt(lm.stop) : "—"}</div></div>
              <div className="metric"><div className="k">关键点位</div><div className="v">${fmt(lm.keyResistance)}</div></div>
            </div>
          </div>
          {avgCost !== null && lm.stop !== null && (
            <div className="note">
              你的成本价 ${fmt(avgCost)} {avgCost >= lm.stop ? "在当前止损位上方" : "已在当前止损位下方"}——
              {price < lm.stop
                ? "现价已跌破止损位，按纪律应考虑清仓离场，不论盈亏。"
                : avgCost >= lm.stop
                ? `距止损位还有 ${fmtPct(((price - lm.stop) / price) * 100)} 空间，风险可控。`
                : `虽然现价仍在止损位上方，但你的成本已经比止损位更低，说明这笔仓位浮亏空间比新入场者大，需自行评估是否符合你的风险承受度。`}
            </div>
          )}
        </div>
      )}

      {avgCost !== null && (
        <div className="section">
          <div className="secTitle">基于成本价的目标 / 压力判断</div>
          <div className="row"><div className="k">成本价</div><div className="v">${fmt(avgCost)}</div></div>
          <div className="row"><div className="k">最近支撑 / 压力</div><div className="v">${fmt(tf.supportResistance.supVal)} / ${fmt(tf.supportResistance.resVal)}</div></div>
          <div className="row"><div className="k">现价相对成本</div><div className="v"><span className={price >= avgCost ? "up" : "down"}>{fmtPct(((price - avgCost) / avgCost) * 100)}</span></div></div>
          <div className="note">
            {price < tf.supportResistance.supVal
              ? `现价已跌破最近支撑 $${fmt(tf.supportResistance.supVal)}，结构转弱，建议重新评估止损。`
              : price >= tf.supportResistance.resVal
              ? `现价已到达/突破压力位 $${fmt(tf.supportResistance.resVal)}，可参考该压力位上方作为分批止盈参考，或持有观察能否继续突破。`
              : `现价在支撑 $${fmt(tf.supportResistance.supVal)} 与压力 $${fmt(tf.supportResistance.resVal)} 之间运行，压力位可作为初步目标参考。`}
          </div>
        </div>
      )}

      <div className="section">
        <div className="secTitle">图表（买卖点标记）</div>
        <div className="intervalToggle" style={{ marginBottom: 8 }}>
          {[{ k: "D", l: "日线" }, { k: "W", l: "周线" }, { k: "M", l: "月线" }].map((o) => (
            <button key={o.k} className={chartMode === o.k ? "active" : ""} onClick={() => setChartMode(o.k)}>{o.l}</button>
          ))}
        </div>
        <Chart chart={data.chart} sup={tf.supportResistance.supVal} res={tf.supportResistance.resVal} markers={markers} forceInterval={chartMode} costLine={avgCost} />
      </div>

      <div className="section">
        <div className="secTitle">持仓后每日复核（深度版）</div>
        {(() => {
          const dc = tf.distributionCheck;
          const item1Pass = dc && dc.verdictClass === "buy" ? true : dc && dc.verdictClass === "avoid" ? false : null;
          const item2Pass = tf.supportResistance.isBreakout ? true : tf.supportResistance.isBreakdown ? false : null;
          const macdBullish = macdRsi && macdRsi.macdNow != null && macdRsi.sigNow != null ? macdRsi.macdNow >= macdRsi.sigNow : null;
          const rsiOverbought = macdRsi && macdRsi.rsiNow != null ? macdRsi.rsiNow >= 70 : false;
          const rsiOversold = macdRsi && macdRsi.rsiNow != null ? macdRsi.rsiNow <= 30 : false;
          const item3Pass = macdBullish === null ? null : macdBullish && !rsiOverbought ? true : !macdBullish && !rsiOversold ? false : null;
          const item4Pass = chip ? (chip.profitRatio >= 65 ? true : chip.profitRatio <= 35 ? false : null) : null;
          const items = [
            {
              q: "1. 异动 Effort vs Result",
              pass: item1Pass,
              detail: `${dc ? dc.verdict : "暂无明显放量异动"}。今日量能：${data.volume.volRatio ? data.volume.volRatio.toFixed(2) + "x均量" : "—"}（${data.volume.volState}），今日涨跌 ${fmtPct(data.dayChangePct)}——看放出的量能和当天涨跌幅度是否匹配，量大但价格不动或反向，是最需要警惕的背离信号。`,
            },
            {
              q: "2. 形态破位 / 突破",
              pass: item2Pass,
              detail: `支撑 $${fmt(tf.supportResistance.supVal)} / 压力 $${fmt(tf.supportResistance.resVal)}。${tf.supportResistance.isBreakout ? "已放量突破压力位，结构转强。" : tf.supportResistance.isBreakdown ? "已跌破支撑位，结构转弱，建议重新评估止损。" : "仍在区间内运行，未给出明确方向信号。"}`,
            },
            {
              q: "3. MACD / RSI 共振",
              pass: item3Pass,
              detail: `MACD：${macdRsi ? macdRsi.macdRead : "—"}；RSI(14)：${macdRsi ? macdRsi.rsiRead : "—"}。${rsiOverbought ? "RSI处于超买区，即使MACD仍多头，也要留意短线获利了结压力。" : rsiOversold ? "RSI处于超卖区，若MACD同步转弱，跌势可能未止。" : "RSI处于中性区间，指标暂无极端信号。"}`,
            },
            {
              q: "4. 筹码分布",
              pass: item4Pass,
              detail: chip
                ? `近${chip.lookback}日筹码密集区约 $${fmt(chip.peakPrice)}；现价下方筹码占比约 ${fmt(chip.profitRatio, 0)}%。${chip.profitRatio >= 65 ? "多数历史成交已在盈利状态，套牢盘压力较小。" : chip.profitRatio <= 35 ? "仍有较多历史成交处于亏损/持平状态，反弹到密集区附近可能遇到解套抛压。" : "获利盘比例中等，暂无明显一边倒信号。"}（近似估算，非逐笔精确数据）`
                : "数据不足",
            },
          ];
          const passCount = items.filter((i) => i.pass === true).length;
          const failCount = items.filter((i) => i.pass === false).length;
          let overall;
          if (failCount >= 2) overall = { text: "多项信号偏弱，建议重新评估仓位与止损", cls: "avoid" };
          else if (passCount >= 3) overall = { text: "多项信号偏强，可继续持有并按计划跟踪", cls: "buy" };
          else overall = { text: "信号中性/分化，维持观察，不宜加仓或恐慌", cls: "wait" };
          return (
            <>
              {items.map((it, i) => (
                <div key={i} className="checklistRow">
                  <span className={"checkMark " + (it.pass === true ? "yes" : it.pass === false ? "no" : "pending")}>
                    {it.pass === true ? "✓" : it.pass === false ? "✕" : "…"}
                  </span>
                  <div>
                    <div className="checklistQ">{it.q}</div>
                    <div className="checklistDetail">{it.detail}</div>
                  </div>
                </div>
              ))}
              <div className={"decisionBox " + overall.cls} style={{ marginTop: 10 }}>
                <div className="verdict" style={{ fontSize: 15 }}>今日持仓健康度：{overall.text}</div>
              </div>
            </>
          );
        })()}
      </div>
    </div>
  );
}

const STRATEGY_CHEAT_SHEET = [
  {
    bucket: "当前启用（A-E 体系）· 正在按顺序逐个验证",
    strategies: [
      { name: "均线反转上穿 A1（MA50）/ A2（MA200）", trigger: "触发：今日收盘价第一次上穿该均线（今日收盘>今日MA 且 昨日收盘<=昨日MA），就是K线上穿均线的那一根。没有其他前提条件——不要求提前回调/反弹，不要求均线走平/上行，也不看成交量", stop: "止损锚点分两种情况：破MA200时看MA50、破MA50时看MA20——情况A：更快的均线还没追上来（低于触发均线），止损=触发均线本身（MA200/MA50）；情况B：更快的均线已经追上/反超触发均线，止损收紧到那条更快的均线（MA50/MA20）。跌破锚点均线当天不立即离场，需要连续两个交易日收盘都跌破才确认清仓——除非跌破当天本身是放量大阴线（收盘比开盘跌超7%，且成交量≥20日均量1.5倍），判定严重走坏，当天直接离场不等确认。目标1固定为买入价+20%（不是缺口/测量目标），到了减仓一半；剩下一半没有目标2，跟随止损锚点一直持有。不参与全局盈亏比≥1.5的门槛检查，只要求止损离现价有实际意义的距离（不能贴着现价1%以内）" },
      { name: "VCP波动收敛突破（B）", trigger: "结构：60-180天内任一窗口，连续2-3次回撤幅度递减，最后一次回撤≤15%；成交量：近3日缩量至50日均量65%以下；触发：放量(≥1.1-1.5x)突破拐点；综合匹配度≥65分", stop: "最后一次回撤低点/拐点下方2.5%，取更紧的" },
      { name: "平台整理均线多头突破（C）", trigger: "结构：近60日形成振幅<60%的平台整理；触发：MA10/MA20/MA50目前多头排列，且这个排列是近15天内新形成的（不是盘整了几个月的老排列），突破平台上沿。成交量不再是硬性1.3x门槛，只要求不低于均量的70%", stop: "平台下沿或MA50，取更紧的。持仓后：平台贴着MA200的用MA50做移动止损基准，贴着MA50的用MA20做基准" },
      { name: "杯柄形态突破（D）", trigger: "经典杯柄形态，柄部窄幅缩量整理后突破柄部高点", stop: "柄部低点下方" },
      { name: "W底反转（E）", trigger: "下跌后形成两次探底（第二次可以持平、略低、或明显更高——之前误要求两次探底价格必须几乎相等±5%，排除了大量真实的双底，这次改成允许第二个底在第一个底的94%-115%区间内），第二次未创新低（结构反转），放量突破中间颈线", stop: "开仓时=底部×0.98，固定。目标1（买入价+止损距离×1.5）减半仓后，止损抬到颈线与目标1的中间点，剩余仓位持有到跌破这个新止损位为止" },
      { name: "圆弧底反转（F）", trigger: "跟W底分开统计——不要求两次探底，一个明显的底部低点+之后一段打底/缓慢爬升（打底期间不能明显跌破这个底）即可；颈线=打底期间出现过的最高压力位（不局限于'两底之间'，因为圆弧底本来就没有第二个底），放量突破颈线触发", stop: "开仓时=底部×0.98，固定。目标1（买入价+止损距离×1.5）减半仓后，止损抬到颈线与目标1的中间点，剩余仓位持有到跌破这个新止损位为止" },
      { name: "底部反转六问清单", trigger: "Wyckoff六问：不再创新低/抛压衰竭/HH-HL结构/压力测试偏强/突破站稳，至少4/5项通过+确认突破 —— 逻辑还在验证中，先保留观察", stop: "近期低点下方" },
    ],
  },
  {
    bucket: "暂停使用（代码留着，注释掉，随时可以重新启用）",
    strategies: [
      { name: "长期三角收敛突破", trigger: "90-320天内任一窗口，压力点走平或下移+支撑点抬高，近30日波动区间收窄到90-150日前的65%以下，放量(≥1.3x)突破压力点", stop: "收敛区间支撑低点下方3%" },
      { name: "缩量回踩买点", trigger: "上升趋势中回踩到上升中的均线，缩量企稳后收阳反弹", stop: "回踩低点下方" },
      { name: "弹簧结构反转 (Wyckoff Spring)", trigger: "假跌破支撑位后迅速收回站上（洗盘挖坑陷阱反转）—— 回测胜率偏低，是拉低总胜率的主要原因，暂停使用", stop: "假跌破低点下方" },
    ],
  },
];

function StrategyCheatSheet() {
  return (
    <div>
      <div className="watchlistHeader"><span>策略速查表</span></div>
      <div className="note" style={{ marginBottom: 10 }}>
        所有策略的目标价逻辑统一：优先用现价上方最近的未回补缺口当目标1（比数学测量目标更近才采用），第二个未回补缺口或52周最高价当目标2（哪个更近用哪个）。开仓统一固定约$1000，触发前还要过两道关：①盈亏比至少1:1.5，不够直接不开仓；②大盘环境（SPY是否站上50日均线）偏弱时，只放行"上升趋势"类策略，暂停"下降趋势反转"类策略。<b>例外：均线反转上穿（A1/A2）目标1固定为买入价+20%；W底反转（E）、圆弧底反转（F）目标1按买入价+止损距离×1.5反推。这三个策略的目标1都不是缺口测算出来的，盈亏比在这里不是"算出来再检查"的过滤条件，而是用来"决定目标价设多远"的工具，所以都不参与全局盈亏比门槛；目标1到了减仓一半，剩下一半没有目标2，持有到止损位被跌破为止</b>（W底/圆弧底是固定止损，不随时间变化，命中目标1减仓后会从原始止损抬到颈线与目标1的中间点，不再是命中目标1之后就一直用最早那个止损；均线反转上穿的止损是每天重算的均线）。所有策略只要是"跌破均线"类型的止损（均线反转上穿从第一天起的动态止损、以及VCP/平台突破/杯柄止盈过一次后剩余仓位的移动止损），统一遵循：跌破当天不立即离场，等第二天收盘确认还在线下方才清仓；例外是跌破当天本身是放量大阴线（收盘比开盘跌超7%且量≥20日均量1.5倍），判定严重走坏，当天直接离场。固定价位的止损（VCP/平台突破/杯柄在止盈之前的止损、以及W底/圆弧底全程的止损）不受此规则影响，跌破当天照常离场。<b>同一支股票、同一个策略最多允许同时并存2笔仓位</b>（一笔初始+一笔加仓）——每次触发都是在不同的价格结构上独立成立的，不会因为已经有一笔同策略仓位在持仓就跳过新触发的信号；但超过2笔之后就不再开新的，等其中一笔平仓腾出位置（之前的设计是"一个策略一个仓位"，导致抓住一次大行情之后这支票在这个策略上就长期锁死；改成完全不设上限后，又出现过一支票同一策略同时堆了80多笔仓位的极端情况，不符合实际交易行为，所以定在2笔）。<b>冷却期不是纯粹按天数，是"天数+价位"一起看</b>：同一支股票、同一个策略，如果是同一天（防的是接口被重复调用导致重复开仓），一定挡；如果在10个交易日内，只有新信号的买入价跟上一笔买入价足够接近（差在5%以内，像是同一个结构在反复触发——比如W底/圆弧底的候选组合很多，同一段缓慢爬升的基础结构几乎每隔几天就能凑出一个"技术上全新"的左底/右底/颈线组合）才挡；如果价位差得够多（比如换了一个明显不同、更大或更小的结构），不管隔了几天都放行，因为这是不同的买入理由。超过10个交易日，不管价位多接近都不再当"同一个理由"。回测现在也是按这套逐日模拟的：同一支票同一策略最多2笔仓位、同样的"天数+价位"冷却规则，各自独立管理，目标1命中是真的减半仓、剩下一半继续持有，不是简化成一次性全部平仓——和实盘的记账方式一致，不再是"哪个先到算哪个"的简化模型；均线反转上穿/W底反转/圆弧底反转都没有60个交易日的人为持有期上限，扫到数据结尾为止。
      </div>
      {STRATEGY_CHEAT_SHEET.map((group) => (
        <div key={group.bucket} style={{ marginBottom: 14 }}>
          <div className="colHead">{group.bucket}</div>
          {group.strategies.map((s) => (
            <div key={s.name} style={{ borderBottom: "1px solid rgba(255,255,255,.05)", padding: "8px 0" }}>
              <div className="checklistQ">{s.name}</div>
              <div className="checklistDetail">触发：{s.trigger}</div>
              <div className="checklistDetail">止损：{s.stop}</div>
            </div>
          ))}
        </div>
      ))}
      <div className="note">持仓管理（所有策略统一）：到目标1减仓一半（约$500）止盈 → 到目标2再减仓剩下的一半 → 已止盈过一次后跌破MA50（趋势跟踪止损，让利润奔跑）清剩余 → 任何时候跌破止损立即全部清仓。当天开的新仓，止盈类退出至少要等到下一个交易日才生效，止损随时可触发。</div>
    </div>
  );
}

function BacktestAllPanel({ symbols }) {
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [perSymbol, setPerSymbol] = useState([]);
  const [error, setError] = useState("");
  const [expandedSymbol, setExpandedSymbol] = useState(null);
  const [years, setYears] = useState("3");
  const [strategy, setStrategy] = useState("all");

  async function runAll() {
    if (!symbols || symbols.length === 0) { setError("候选池是空的"); return; }
    setLoading(true);
    setError("");
    setPerSymbol([]);
    const results = [];
    // one symbol per request, run sequentially from the browser — this is
    // what avoids the server-function timeout that hit when everything ran
    // in a single request: each call is small and independent, and the UI
    // updates as each one finishes instead of an all-or-nothing wait.
    for (let i = 0; i < symbols.length; i++) {
      const symbol = symbols[i];
      setProgress({ done: i, total: symbols.length, current: symbol });
      try {
        const res = await fetch(`/api/backtest?symbol=${encodeURIComponent(symbol)}&years=${years}&strategy=${encodeURIComponent(strategy)}`);
        const d = await res.json();
        if (d.ok) results.push({ symbol, trades: d.trades, summary: d.summary, byStrategy: d.byStrategy });
        else results.push({ symbol, error: d.error || "回测失败" });
      } catch (e) {
        results.push({ symbol, error: "请求失败：" + e.message });
      }
      setPerSymbol([...results]);
    }
    setProgress({ done: symbols.length, total: symbols.length, current: null });
    setLoading(false);
  }

  // note: each symbol's `trades` array from the API is capped at the most
  // recent 30 for display — but `summary`/`byStrategy` reflect the FULL
  // history. Deriving the pooled aggregate from `summary`/`byStrategy`
  // (rather than re-deriving from the capped `trades` arrays) avoids quietly
  // undercounting win rate for any symbol with more than 30 signals.
  const validResults = perSymbol.filter((p) => !p.error && p.summary && p.summary.count > 0);
  const totalCount = validResults.reduce((a, p) => a + p.summary.count, 0);
  const totalWins = validResults.reduce((a, p) => a + p.summary.wins, 0);
  const totalPnlDollar = validResults.reduce((a, p) => a + (p.summary.totalPnlDollar || 0), 0);
  const totalOpenPositions = validResults.reduce((a, p) => a + (p.summary.openPositions || 0), 0);
  const totalUnrealizedPnlDollar = validResults.reduce((a, p) => a + (p.summary.openPositionsUnrealizedPnlDollar || 0), 0);
  const aggregate = totalCount
    ? {
        count: totalCount,
        wins: totalWins,
        winRate: (totalWins / totalCount) * 100,
        avgReturn: validResults.reduce((a, p) => a + p.summary.avgReturn * p.summary.count, 0) / totalCount,
        avgHoldDays: validResults.reduce((a, p) => a + p.summary.avgHoldDays * p.summary.count, 0) / totalCount,
        totalPnlDollar,
        totalOpenPositions,
        totalUnrealizedPnlDollar,
        startingCapital: 10000,
        endingCapital: 10000 + totalPnlDollar,
      }
    : null;
  const byStrategyAll = {};
  validResults.forEach((p) => {
    Object.entries(p.byStrategy || {}).forEach(([name, s]) => {
      if (!byStrategyAll[name]) byStrategyAll[name] = { count: 0, wins: 0 };
      byStrategyAll[name].count += s.count;
      byStrategyAll[name].wins += s.wins;
    });
  });

  return (
    <div className="section" style={{ borderColor: "var(--gold)" }}>
      <div className="secTitle">一键回测候选池（重点看这个）</div>
      <div className="note" style={{ marginBottom: 8 }}>把量化候选池里的所有股票，用现在这套策略逻辑，在各自近{years}年历史数据上跑一遍，一支一支来（不会超时），每测完一支就会更新下面的结果。最后把所有信号汇总算一个总胜率。</div>
      <div className="txnForm">
        <select value={years} onChange={(e) => setYears(e.target.value)}>
          <option value="1">近1年</option>
          <option value="2">近2年</option>
          <option value="3">近3年</option>
          <option value="5">近5年</option>
        </select>
        <select value={strategy} onChange={(e) => setStrategy(e.target.value)}>
          {BACKTEST_STRATEGY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <button className="wlSmallBtn" onClick={runAll} disabled={loading}>{loading ? "回测中，请稍候..." : "开始回测整个候选池"}</button>
      </div>
      {progress && (
        <div className="note">
          {progress.current ? `正在测试 ${progress.done + 1}/${progress.total}：${progress.current}...` : `已完成 ${progress.done}/${progress.total}`}
        </div>
      )}
      {error && <div className="note" style={{ color: "var(--down)" }}>{error}</div>}

      {perSymbol.length > 0 && (
        <div style={{ marginTop: 12 }}>
          {aggregate ? (
            <>
              <div className={"decisionBox " + (aggregate.totalPnlDollar >= 0 ? "buy" : "avoid")}>
                <div className="verdict">总胜率 {fmt(aggregate.winRate, 0)}%（{aggregate.wins}/{aggregate.count}）</div>
                <div className="reason">假设每支股票各自独立从$10,000起始、固定每笔$1000仓位：全部信号合计盈亏 {aggregate.totalPnlDollar >= 0 ? "+" : ""}${fmt(aggregate.totalPnlDollar)}{aggregate.totalOpenPositions > 0 && <> · 另有{aggregate.totalOpenPositions}笔仍持仓中（未计入上面这个数字），浮动盈亏 {aggregate.totalUnrealizedPnlDollar >= 0 ? "+" : ""}${fmt(aggregate.totalUnrealizedPnlDollar)}</>}</div>
                <div className="metrics">
                  <div className="metric"><div className="k">已测股票数</div><div className="v">{perSymbol.length}</div></div>
                  <div className="metric"><div className="k">平均单笔收益</div><div className="v">{fmtPct(aggregate.avgReturn)}</div></div>
                  <div className="metric"><div className="k">平均持仓天数</div><div className="v">{fmt(aggregate.avgHoldDays, 0)}天</div></div>
                </div>
              </div>

              <div className="colHead" style={{ marginTop: 12 }}>按策略拆分（全部股票汇总）</div>
              {Object.entries(byStrategyAll)
                .sort((a, b) => b[1].count - a[1].count)
                .map(([name, s]) => (
                  <div key={name} className="row">
                    <div className="k">{name}</div>
                    <div className="v">{fmt((s.wins / s.count) * 100, 0)}%（{s.wins}/{s.count}）</div>
                  </div>
                ))}
            </>
          ) : (
            !loading && <div className="note">候选池里的股票在近5年历史数据上都没有触发过任何策略信号。</div>
          )}

          <div className="colHead" style={{ marginTop: 12 }}>按股票拆分（点开看明细，供你检查逻辑对不对）</div>
          {perSymbol.map((p) => (
            <details key={p.symbol} className="campaignCard" open={expandedSymbol === p.symbol} onToggle={(e) => setExpandedSymbol(e.target.open ? p.symbol : null)}>
              <summary>
                <b>{p.symbol}</b>{" "}
                {p.error ? (
                  <span className="down">{p.error}</span>
                ) : p.summary.count === 0 ? (
                  <span className="note">无触发</span>
                ) : (
                  <span>{fmt(p.summary.winRate, 0)}%（{p.summary.wins}/{p.summary.count}）· <span className={p.summary.totalPnlDollar >= 0 ? "up" : "down"}>${fmt(p.summary.totalPnlDollar)}</span> · 平均{fmt(p.summary.avgHoldDays, 0)}天{p.summary.openPositions > 0 && <span className="note"> · 另有{p.summary.openPositions}笔仍持仓，浮动{p.summary.openPositionsUnrealizedPnlDollar >= 0 ? "+" : ""}${fmt(p.summary.openPositionsUnrealizedPnlDollar)}</span>}</span>
                )}
              </summary>
              {!p.error && p.summary.count > 0 && (
                <>
                  {Object.entries(p.byStrategy).map(([name, s]) => (
                    <div key={name} className="row">
                      <div className="k">{name}</div>
                      <div className="v">{fmt((s.wins / s.count) * 100, 0)}%（{s.wins}/{s.count}）</div>
                    </div>
                  ))}
                  <div className="note" style={{ marginTop: 6 }}>最近{p.trades.length}笔：</div>
                  {p.trades.slice().reverse().map((t, i) => (
                    <div key={i} className="row">
                      <div className="k">{t.entryDate} {t.strategy} → {t.exitDate}（{t.exitReason}）</div>
                      <div className="v"><span className={t.win ? "up" : "down"}>{fmtPct(t.returnPct)} · ${fmt(t.pnlDollar)}</span></div>
                    </div>
                  ))}
                </>
              )}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

const BACKTEST_STRATEGY_OPTIONS = [
  { value: "all", label: "全部策略" },
  { value: "均线反转上穿（MA50）", label: "均线反转 A1（上穿MA50）" },
  { value: "均线反转上穿（MA200）", label: "均线反转 A2（上穿MA200）" },
  { value: "VCP波动收敛突破", label: "VCP波动收敛突破 B" },
  { value: "平台整理均线多头突破", label: "平台整理均线多头突破 C" },
  { value: "杯柄形态突破", label: "杯柄形态突破 D" },
  { value: "W底反转", label: "W底反转 E" },
  { value: "圆弧底反转", label: "圆弧底反转 F" },
  { value: "底部反转六问清单", label: "底部反转六问清单" },
];

function BacktestPanel({ currentSymbol }) {
  const [symbol, setSymbol] = useState(currentSymbol || "");
  const [years, setYears] = useState("5");
  const [strategy, setStrategy] = useState("all");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");

  async function runBacktest() {
    if (!symbol) return;
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const res = await fetch(`/api/backtest?symbol=${encodeURIComponent(symbol)}&years=${years}&strategy=${encodeURIComponent(strategy)}`);
      const d = await res.json();
      if (d.ok) setResult(d);
      else setError(d.error || "回测失败");
    } catch (e) {
      setError("回测失败：" + e.message);
    }
    setLoading(false);
  }

  return (
    <div className="section">
      <div className="secTitle">历史回测</div>
      <div className="note" style={{ marginBottom: 8 }}>在这支股票近{years}年的历史数据上重放一遍现在的策略逻辑（跟自动扫描用的是同一套判断），看过去触发过几次信号、胜率多少。每笔模拟交易在碰到止损/目标1/持仓超过{60}个交易日三者之一时结束，不模拟分批止盈，只看"最终是赚是亏"，图的是干净可比的胜率数字。</div>
      <div className="txnForm">
        <input placeholder="股票代码，如 AAPL" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} />
        <select value={years} onChange={(e) => setYears(e.target.value)}>
          <option value="1">近1年</option>
          <option value="2">近2年</option>
          <option value="3">近3年</option>
          <option value="5">近5年</option>
        </select>
        <select value={strategy} onChange={(e) => setStrategy(e.target.value)}>
          {BACKTEST_STRATEGY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <button className="wlSmallBtn" onClick={runBacktest} disabled={loading}>{loading ? "回测中..." : "开始回测"}</button>
      </div>
      {error && <div className="note" style={{ color: "var(--down)" }}>{error}</div>}
      {result && (
        <div style={{ marginTop: 10 }}>
          {result.summary.count === 0 ? (
            <div className="note">过去5年里，这支股票没有触发过任何一次策略信号。</div>
          ) : (
            <>
              <div className={"decisionBox " + (result.summary.totalPnlDollar >= 0 ? "buy" : "avoid")}>
                <div className="verdict">假设$10,000起始，固定每笔$1000仓位：${fmt(result.summary.endingCapital)}（{result.summary.totalPnlDollar >= 0 ? "+" : ""}${fmt(result.summary.totalPnlDollar)}）</div>
                {result.summary.openPositions > 0 && <div className="reason">另有{result.summary.openPositions}笔仍持仓中（未计入上面这个数字），浮动盈亏 {result.summary.openPositionsUnrealizedPnlDollar >= 0 ? "+" : ""}${fmt(result.summary.openPositionsUnrealizedPnlDollar)}</div>}
              </div>
              <div className="twoCol">
                <div>
                  <div className="row"><div className="k">触发次数</div><div className="v">{result.summary.count}{result.summary.openPositions ? <span className="note"> （另有{result.summary.openPositions}笔仍持仓中，未计入胜率）</span> : null}</div></div>
                  <div className="row"><div className="k">胜率</div><div className="v">{fmt(result.summary.winRate, 0)}%（{result.summary.wins}/{result.summary.count}）</div></div>
                  <div className="row"><div className="k">平均持仓天数</div><div className="v">{fmt(result.summary.avgHoldDays, 0)}天</div></div>
                </div>
                <div>
                  <div className="row"><div className="k">平均单笔收益</div><div className="v"><span className={result.summary.avgReturn >= 0 ? "up" : "down"}>{fmtPct(result.summary.avgReturn)}</span></div></div>
                  <div className="row"><div className="k">平均盈利笔</div><div className="v"><span className="up">{fmtPct(result.summary.avgWin)}（${fmt(result.summary.avgWinDollar)}）</span></div></div>
                  <div className="row"><div className="k">平均亏损笔</div><div className="v"><span className="down">{fmtPct(result.summary.avgLoss)}（${fmt(result.summary.avgLossDollar)}）</span></div></div>
                </div>
              </div>
              <div className="colHead" style={{ marginTop: 10 }}>按策略拆分</div>
              {Object.entries(result.byStrategy).map(([name, s]) => (
                <div key={name} className="row">
                  <div className="k">{name}</div>
                  <div className="v">{fmt((s.wins / s.count) * 100, 0)}%（{s.wins}/{s.count}）</div>
                </div>
              ))}
              {result.byRegime && Object.keys(result.byRegime).length > 1 && (
                <>
                  <div className="colHead" style={{ marginTop: 10 }}>按开仓当天大盘环境拆分（SPY是否站上自己的50日均线）</div>
                  {Object.entries(result.byRegime).map(([regime, s]) => (
                    <div key={regime} className="row">
                      <div className="k">{regime === "healthy" ? "SPY健康时开仓" : regime === "weak" ? "SPY偏弱时开仓" : "环境未知"}</div>
                      <div className="v">{fmt((s.wins / s.count) * 100, 0)}%（{s.wins}/{s.count}）</div>
                    </div>
                  ))}
                </>
              )}
              <div className="colHead" style={{ marginTop: 10 }}>最近{result.trades.length}笔明细</div>
              {result.trades.slice().reverse().map((t, i) => {
                const conf = confluenceCount(t);
                return (
                  <div key={i} className="row">
                    <div className="k">{conf && <span className="confluenceBadge">{conf.stars} {conf.label}</span>}{t.marketRegimeAtEntry === "weak" && <span className="confluenceBadge" style={{ background: "rgba(220,60,60,.15)", color: "var(--down)", borderColor: "rgba(220,60,60,.4)" }}>SPY弱势时开仓</span>}{t.entryDate} {t.strategy} → {t.exitDate}（{t.exitReason}）</div>
                    <div className="v"><span className={t.win ? "up" : "down"}>{fmtPct(t.returnPct)} · ${fmt(t.pnlDollar)}</span></div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---- 市场温度 tab：大盘指数 + 板块轮动 ----
// 按用户给的checklist：指数/板块在20/50/200日线上下方、均线方向、高点低点是否抬高、
// 距离最近阻力支撑多远、近期放量下跌天数——板块当成"个股"一样分析，附带MA filter。

// ================= 个股分析（新版）：日内 / 波段 / 长线 =================
// 每个维度：A 图上画线（支撑压力/趋势线/平台/缺口）→ B 结构（筑底/上升/顶部/下跌）→ C 建议（M→V→P）
const TONE_LABEL = { buy: "买入机会", hold: "持有", wait: "观望", reduce: "减仓/谨慎", avoid: "回避" };

function HorizonChart({ view, resetKey }) {
  const ref = useRef(null);
  // 缩放状态：count=屏幕上显示几根K线（0=全部），off=离最右边偏移几根（拖动看更早的K线）
  const [zm, setZm] = useState({ count: 0, off: 0 });
  const zmRef = useRef(zm);
  zmRef.current = zm;
  const totalRef = useRef(0);
  totalRef.current = view && view.available ? view.bars.close.length : 0;
  useEffect(() => { setZm({ count: 0, off: 0 }); }, [resetKey]);

  function clampZ(z) {
    const T = totalRef.current;
    const minC = Math.min(15, T);
    let count = !z.count || z.count > T ? T : Math.max(minC, z.count);
    let off = Math.max(0, Math.min(T - count, z.off));
    return { count, off };
  }
  function zoomBy(factor, anchorFrac) {
    const T = totalRef.current; if (!T) return;
    const z = clampZ(zmRef.current);
    const nc = Math.max(Math.min(15, T), Math.min(T, z.count * factor));
    const a = anchorFrac == null ? 1 : anchorFrac; // 默认以最右边（最新）为锚点
    const s0 = T - z.off - z.count;
    const idx = s0 + a * z.count;
    const s1 = idx - a * nc;
    setZm(clampZ({ count: nc, off: T - s1 - nc }));
  }

  // 手势：单指拖动=平移，双指捏合=缩放，滚轮=缩放，双击=还原
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const pts = new Map();
    let g = null;
    const plotWOf = () => Math.max(50, canvas.clientWidth - 58);
    const fracOf = (clientX) => {
      const r = canvas.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - r.left - 4) / plotWOf()));
    };
    function startGesture() {
      const z = clampZ(zmRef.current);
      const arr = [...pts.values()];
      if (arr.length >= 2) {
        const [a, b2] = arr;
        g = { mode: "pinch", dist0: Math.max(10, Math.abs(a.x - b2.x)), z0: z, frac: fracOf((a.x + b2.x) / 2) };
      } else if (arr.length === 1) {
        g = { mode: "pan", x0: arr[0].x, z0: z };
      } else g = null;
    }
    const down = (e) => { pts.set(e.pointerId, { x: e.clientX }); try { canvas.setPointerCapture(e.pointerId); } catch (_) {} startGesture(); };
    const move = (e) => {
      if (!pts.has(e.pointerId) || !g) return;
      pts.set(e.pointerId, { x: e.clientX });
      const T = totalRef.current;
      if (g.mode === "pan" && pts.size === 1) {
        const barW = plotWOf() / g.z0.count;
        setZm(clampZ({ count: g.z0.count, off: g.z0.off + (e.clientX - g.x0) / barW }));
      } else if (g.mode === "pinch" && pts.size >= 2) {
        const [a, b2] = [...pts.values()];
        const d = Math.max(10, Math.abs(a.x - b2.x));
        const nc = Math.max(Math.min(15, T), Math.min(T, g.z0.count * (g.dist0 / d)));
        const s0 = T - g.z0.off - g.z0.count;
        const idx = s0 + g.frac * g.z0.count;
        const s1 = idx - g.frac * nc;
        setZm(clampZ({ count: nc, off: T - s1 - nc }));
      }
    };
    const up = (e) => { pts.delete(e.pointerId); startGesture(); };
    const wheel = (e) => { e.preventDefault(); zoomBy(Math.exp(e.deltaY * 0.0015), fracOf(e.clientX)); };
    const dbl = () => setZm({ count: 0, off: 0 });
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    canvas.addEventListener("dblclick", dbl);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("dblclick", dbl);
    };
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !view || !view.available) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 360;
    const cssH = 310;
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const b = view.bars, N0 = b.close.length;
    const zc = clampZ(zm);
    const S = Math.max(0, Math.min(N0 - 1, Math.round(N0 - zc.off - zc.count)));
    const N = Math.max(1, Math.min(N0 - S, Math.round(zc.count)));
    const ov = view.overlays, adv = view.advice;
    const padL = 4, padR = 54;
    const plotW = cssW - padL - padR;
    const priceTop = 10, priceH = cssH * 0.68;
    const volTop = priceTop + priceH + 8, volH = cssH * 0.13;
    const axisTop = volTop + volH + 4;

    const extra = [];
    if (adv.tone === "buy") { if (adv.stop) extra.push(adv.stop); if (adv.target) extra.push(adv.target); }
    if (ov.platform && ov.platform.end >= S && ov.platform.start < S + N) { extra.push(ov.platform.top, ov.platform.bottom); }
    const hiSl = b.high.slice(S, S + N), loSl = b.low.slice(S, S + N);
    let hi = Math.max(...hiSl, ...extra), lo = Math.min(...loSl, ...extra);
    const pad = (hi - lo) * 0.05 || 1;
    hi += pad; lo -= pad;
    const x = (i) => padL + ((i - S + 0.5) / N) * plotW;
    const y = (p) => priceTop + priceH - ((p - lo) / (hi - lo)) * priceH;
    const inRange = (p) => p >= lo && p <= hi;

    function tag(text, px, py, color, align) {
      ctx.font = "10px monospace";
      const w = ctx.measureText(text).width + 6;
      const bx = align === "left" ? px : px - w;
      ctx.fillStyle = "rgba(10,12,16,.82)";
      ctx.fillRect(bx, py - 8, w, 14);
      ctx.fillStyle = color;
      ctx.fillText(text, bx + 3, py + 3);
    }
    function hLine(price, color, label, dash) {
      if (!inRange(price)) return;
      ctx.setLineDash(dash || [5, 4]);
      ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 1.2;
      ctx.moveTo(padL, y(price)); ctx.lineTo(padL + plotW, y(price)); ctx.stroke();
      ctx.setLineDash([]);
      if (label) tag(label, padL + 2, y(price) - 1, color, "left");
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(padL, 0, plotW, cssH); ctx.clip();
    // 平台整理框
    if (ov.platform) {
      const p = ov.platform;
      ctx.fillStyle = "rgba(232,169,59,.10)";
      ctx.fillRect(x(p.start), y(p.top), x(p.end) - x(p.start), y(p.bottom) - y(p.top));
      ctx.setLineDash([3, 3]); ctx.strokeStyle = "rgba(232,169,59,.7)"; ctx.lineWidth = 1;
      ctx.strokeRect(x(p.start), y(p.top), x(p.end) - x(p.start), y(p.bottom) - y(p.top));
      ctx.setLineDash([]);
      // 平台靠右时标签放在框左边，免得跟右侧价格轴叠在一起
      if (x(p.start) > plotW * 0.6) tag("平台 " + p.bars + "根", x(p.start) - 3, y(p.top) + 10, "#E8A93B", "right");
      else tag("平台 " + p.bars + "根", x(p.start) + 2, y(p.top) + 10, "#E8A93B", "left");
    }
    // 未回补缺口
    ov.gaps.forEach((g) => {
      ctx.fillStyle = "rgba(91,157,249,.16)";
      ctx.fillRect(x(g.i), y(g.top), padL + plotW - x(g.i), Math.max(2, y(g.bottom) - y(g.top)));
      tag("缺口", padL + plotW - 4, y(g.top) - 2, "#5B9DF9", "right");
    });
    // 支撑 / 压力
    ov.levels.forEach((l) => {
      const isSup = l.kind === "support";
      hLine(l.price, isSup ? "#2FD675" : "#FF5C5C", (isSup ? "支撑 " : "压力 ") + fmt(l.price) + (l.touches > 1 ? " ×" + l.touches : ""));
    });
    // 建议里的止损/目标
    if (adv.tone === "buy") {
      if (adv.stop) hLine(adv.stop, "#FF9F5C", "止损 " + fmt(adv.stop), [2, 3]);
      if (adv.target) hLine(adv.target, "#5BE0D8", "目标 " + fmt(adv.target), [2, 3]);
    }

    // 均线
    function line(arr, color, w) {
      ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = w || 1.3;
      let on = false;
      arr.forEach((v, i) => {
        if (v == null || isNaN(v)) return;
        if (!on) { ctx.moveTo(x(i), y(v)); on = true; } else ctx.lineTo(x(i), y(v));
      });
      ctx.stroke();
    }
    line(b.maSlow, "#5B9DF9");
    line(b.maFast, "#E8A93B");
    if (ov.vwap) line(ov.vwap, "#B183FF", 1.2);

    // K线
    const bw = Math.max(1.2, Math.min(14, (plotW / N) * 0.66));
    for (let i = S; i < S + N; i++) {
      const up = b.close[i] >= b.open[i];
      const col = up ? "#2FD675" : "#FF5C5C";
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x(i), y(b.high[i])); ctx.lineTo(x(i), y(b.low[i])); ctx.stroke();
      const t = y(Math.max(b.open[i], b.close[i])), bt = y(Math.min(b.open[i], b.close[i]));
      ctx.fillRect(x(i) - bw / 2, t, bw, Math.max(1, bt - t));
    }
    // 趋势线（画在K线上面）
    ov.lines.forEach((l) => {
      const col = l.broken ? "#7C8494" : l.type === "up" ? "#7CFFB0" : "#FF8A8A";
      ctx.beginPath(); ctx.strokeStyle = col; ctx.lineWidth = 1.8;
      if (l.broken) ctx.setLineDash([6, 4]);
      ctx.moveTo(x(l.x1), y(l.y1)); ctx.lineTo(x(l.x2), y(l.y2)); ctx.stroke();
      ctx.setLineDash([]);
      if (inRange(l.y2)) tag(l.label, padL + plotW - 4, y(l.y2) + (l.type === "up" ? 12 : -8), col, "right");
    });

    // 成交量
    const maxV = Math.max(...b.volume.slice(S, S + N)) || 1;
    for (let i = S; i < S + N; i++) {
      const hgt = (b.volume[i] / maxV) * volH;
      ctx.fillStyle = b.close[i] >= b.open[i] ? "rgba(47,214,117,.5)" : "rgba(255,92,92,.5)";
      ctx.fillRect(x(i) - Math.max(0.8, bw / 2), volTop + volH - hgt, Math.max(1.6, bw), hgt);
    }

    ctx.restore();
    // 右侧价格轴 + 最新价标签
    ctx.fillStyle = "#7C8494"; ctx.font = "10px monospace"; ctx.textAlign = "left";
    for (let t = 0; t <= 4; t++) {
      const p = lo + ((hi - lo) * t) / 4;
      ctx.fillText(fmt(p), padL + plotW + 4, y(p) + 3);
    }
    const last = b.close[N0 - 1];
    const ly = Math.max(priceTop + 7, Math.min(priceTop + priceH - 7, y(last)));
    ctx.fillStyle = b.close[N0 - 1] >= b.open[N0 - 1] ? "#2FD675" : "#FF5C5C";
    ctx.fillRect(padL + plotW + 1, ly - 7, padR - 1, 14);
    ctx.fillStyle = "#0A0C10"; ctx.font = "bold 10px monospace";
    ctx.fillText(fmt(last), padL + plotW + 4, ly + 3);

    // 日期轴
    ctx.fillStyle = "#7C8494"; ctx.font = "10px monospace"; ctx.textAlign = "center";
    const ticks = Math.min(5, N);
    for (let t = 0; t < ticks; t++) {
      const i = S + Math.round((t / (ticks - 1 || 1)) * (N - 1));
      const d = b.dates[i] || "";
      let label = d.slice(5, 10);
      if (view.key === "day") {
        try { label = new Date(d).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }); } catch (e) {}
      } else if (view.key === "long") label = d.slice(2, 10);
      ctx.fillText(label, Math.min(Math.max(x(i), 22), padL + plotW - 18), axisTop + 10);
    }
    ctx.textAlign = "left";
    // 日内：两个交易日之间画分隔线
    if (view.key === "day") {
      for (let i = S + 1; i < S + N; i++) if (b.dates[i].slice(0, 10) !== b.dates[i - 1].slice(0, 10)) {
        ctx.setLineDash([2, 3]); ctx.strokeStyle = "#3a4250"; ctx.beginPath(); ctx.moveTo(x(i) - 1, priceTop); ctx.lineTo(x(i) - 1, volTop + volH); ctx.stroke(); ctx.setLineDash([]);
      }
    }
  }, [view, zm]);
  const zoomed = zm.count && zm.count < totalRef.current;
  return (
    <div className="hzCanvasWrap">
      <canvas ref={ref} className="hzCanvas" height={310} />
      <div className="hzZoomBtns">
        <span className="hzHint">双指缩放 · 拖动平移 · 双击还原</span>
        <button onClick={() => zoomBy(0.7)}>＋</button>
        <button onClick={() => zoomBy(1 / 0.7)}>－</button>
        <button onClick={() => setZm({ count: 0, off: 0 })} disabled={!zoomed}>全部</button>
      </div>
    </div>
  );
}

function StockView({ data, lang, hz, setHz, live }) {
  const H = data.horizons;
  if (!H) return <div className="note">这支股票的分析数据暂时不可用，请重试。</div>;
  const order = [["day", tr(lang, "日内", "Day")], ["swing", tr(lang, "波段", "Swing")], ["long", tr(lang, "长线", "Long")]];
  const view = H[hz];
  const quant = data.quantSignalsToday || [];
  const buyPats = (data.chartPatterns?.buyPatterns || []).filter((p) => p.fired);
  const warnPats = (data.chartPatterns?.warnPatterns || []).filter((p) => p.fired);
  return (
    <div className="stockView">
      <div className="hzChips">
        {order.map(([k, label]) => {
          const v = H[k];
          const st = v && v.available ? v.structure : null;
          return (
            <button key={k} className={"hzChip" + (hz === k ? " active" : "")} onClick={() => setHz(k)}>
              <span className="hzChipName">{label}</span>
              {st ? <span className={"hzChipStruct tone-" + st.tone}>{st.icon} {st.label}</span> : <span className="hzChipStruct">—</span>}
            </button>
          );
        })}
      </div>

      {!view || !view.available ? (
        <div className="note" style={{ marginTop: 12 }}>{view && view.note ? view.note : "暂无数据"}</div>
      ) : (
        <>
          <div className="hzCard">
            {hz === "day" && live && (
              <div className="liveBar">
                <span className={"liveDot" + (live.open ? " on" : "")} />
                <span>{live.open ? "盘中 · 每45秒自动更新" : "休市 · 显示最近交易日"}</span>
                <span className="liveTime">{live.last ? "更新 " + new Date(live.last).toLocaleTimeString("en-GB") : ""}</span>
                <button onClick={live.onRefresh} disabled={live.busy}>{live.busy ? "…" : "刷新"}</button>
              </div>
            )}
            <HorizonChart view={view} resetKey={data.symbol + ":" + hz} />
            <div className="chartLegend">
              <span><i style={{ background: "#E8A93B" }} />MA{view.maFastPeriod}{view.key === "long" ? "周" : ""}</span>
              <span><i style={{ background: "#5B9DF9" }} />MA{view.maSlowPeriod}{view.key === "long" ? "周" : ""}</span>
              {view.key === "day" && <span><i style={{ background: "#B183FF" }} />VWAP</span>}
              <span><i style={{ background: "#2FD675", height: 6 }} />支撑</span>
              <span><i style={{ background: "#FF5C5C", height: 6 }} />压力</span>
              <span><i style={{ background: "#7CFFB0" }} />趋势线</span>
              <span><i style={{ background: "#E8A93B", height: 6, opacity: 0.5 }} />平台</span>
            </div>
          </div>

          <div className={"hzCard structCard tone-" + view.structure.tone}>
            <div className="hzCardTitle">{tr(lang, "结构", "Structure")}</div>
            <div className="structHead">
              <span className={"structBadge tone-" + view.structure.tone}>{view.structure.icon} {view.structure.label}</span>
              <span className="structMode">{view.structure.modeText}</span>
            </div>
            <ul className="hzList">
              {view.structure.reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
            <div className="hzCardTitle" style={{ marginTop: 10 }}>{tr(lang, "量价", "Volume")}</div>
            <ul className="hzList">
              {view.volume.notes.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          </div>

          <div className={"hzCard adviceCard tone-" + view.advice.tone}>
            <div className="hzCardTitle">{tr(lang, "建议", "Advice")}</div>
            <div className="adviceVerdict">{view.advice.verdict}</div>
            <div className="adviceHeadline">{view.advice.headline}</div>
            {(view.advice.entry || view.advice.stop || view.advice.target) && (
              <div className="adviceGrid">
                {view.advice.entry && <div><span>{tr(lang, "买点", "Entry")}</span><b>${fmt(view.advice.entry)}</b></div>}
                {view.advice.stop && <div><span>{tr(lang, "止损", "Stop")}</span><b className="down">${fmt(view.advice.stop)}</b></div>}
                {view.advice.target && <div><span>{tr(lang, "目标", "Target")}</span><b className="up">${fmt(view.advice.target)}</b></div>}
                {view.advice.rr && <div><span>R:R</span><b>1:{fmt(view.advice.rr, 1)}</b></div>}
              </div>
            )}
            {view.advice.riskPct != null && (
              <div className="adviceSub">每股风险 {fmt(view.advice.riskPct, 1)}% → 单笔最大亏损按总资金 1% 算，仓位上限约占总资金 {fmt(view.advice.posPct, 0)}%</div>
            )}
            {view.advice.resistanceAhead && <div className="adviceSub">注意：到目标前上方 ${fmt(view.advice.resistanceAhead)} 有压力位</div>}
            {view.advice.trigger && <div className="adviceSub">触发条件：放量站上 ${fmt(view.advice.trigger)}{view.advice.stop ? `；失效位 $${fmt(view.advice.stop)}` : ""}</div>}
            {!view.advice.entry && view.advice.stop && !view.advice.trigger && <div className="adviceSub">认错位（跌破则离场）：${fmt(view.advice.stop)}</div>}
            {view.advice.gapNotes.length > 0 && (
              <ul className="hzList" style={{ marginTop: 8 }}>
                {view.advice.gapNotes.map((g, i) => <li key={i}>{g}</li>)}
              </ul>
            )}
          </div>

          {hz === "swing" && (quant.length > 0 || buyPats.length > 0 || warnPats.length > 0) && (
            <div className="hzCard">
              <div className="hzCardTitle">{tr(lang, "买卖信号 / 形态机会（今日触发）", "Signals / Patterns firing today")}</div>
              {quant.map((s, i) => {
                const cf = confluenceCount(s);
                return (
                  <div key={"q" + i} className="sigRow">
                    <div className="sigName">{cf ? cf.stars + " " : ""}{s.strategy}{cf ? "（" + cf.label + "）" : ""}</div>
                    <div className="sigNums">买 ${fmt(s.buy)} · 止损 ${fmt(s.stop)} · 目标 ${fmt(s.target)}</div>
                  </div>
                );
              })}
              {buyPats.map((p, i) => (
                <div key={"b" + i} className="sigRow">
                  <div className="sigName">{p.type}{p.confirmed ? "（已确认）" : "（临近触发）"}</div>
                  <div className="sigNums">买 ${fmt(p.buy)} · 止损 ${fmt(p.stop)} · 目标 ${fmt(p.target)}</div>
                </div>
              ))}
              {warnPats.map((p, i) => (
                <div key={"w" + i} className="sigRow warn">
                  <div className="sigName">⚠ {p.type}</div>
                  <div className="sigNums">{p.reason}</div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function MATag({ row, lang }) {
  if (!row || row.value == null) return <span className="maTag unknown">MA{row ? row.period : "?"} —</span>;
  const dir = row.slope === "rising" ? "↑" : row.slope === "falling" ? "↓" : "→";
  const cls = row.above && row.slope !== "falling" ? "good" : !row.above && row.slope === "falling" ? "bad" : "mid";
  return <span className={"maTag " + cls}>MA{row.period} {row.above ? tr(lang, "上方", "above") : tr(lang, "下方", "below")} {dir}</span>;
}

// 迷你折线图，纯展示用（跟moomoo自选股列表里那条小趋势线一个作用），不参与任何判断
function Sparkline({ values, up }) {
  if (!values || values.length < 2) return <svg className="sparkSvg" />;
  const w = 64, h = 28;
  const min = Math.min(...values), max = Math.max(...values);
  const range = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - ((v - min) / range) * h}`).join(" ");
  return (
    <svg className="sparkSvg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={up ? "#4fd18b" : "#ff6b6b"} strokeWidth="1.6" />
    </svg>
  );
}

// 一行一支。点开：checklist（均线/高低点/阻力支撑/放量下跌）+ 带均线和支撑压力的图 + 结构与建议
// 个股 → 所属行业板块 / 概念板块（用 lib/universe.js 和 lib/themes.js 的名单）
const SECTOR_ETF = { "科技": "XLK", "通讯": "XLC", "可选消费": "XLY", "必需消费": "XLP", "医疗": "XLV", "金融": "XLF", "工业": "XLI", "能源": "XLE", "公用事业": "XLU", "房地产": "XLRE", "材料": "XLB" };
const SYM_SECTOR = (() => {
  const U = require("../lib/universe");
  const m = {};
  Object.entries(U.SECTORS).forEach(([sec, str]) => str.split(/\s+/).filter(Boolean).forEach((x) => { if (!m[x]) m[x] = sec; }));
  return m;
})();
function sectorInfoOf(sym) {
  const { THEMES } = require("../lib/themes");
  const sec = SYM_SECTOR[sym];
  return { sec, etf: sec ? SECTOR_ETF[sec] : null, themes: THEMES.filter((t) => t.symbols.includes(sym)) };
}

function StructPill({ st, label }) {
  if (!st) return null;
  return <span className={"structPill tone-" + st.tone}>{label ? label + " " : ""}{st.icon}{st.label}</span>;
}

function MarketRow({ item, lang, sortPct, triple, isTheme, onPickSymbol, autoOpen }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const [det, setDet] = useState(null);
  const [detErr, setDetErr] = useState("");
  const [dhz, setDhz] = useState("swing");
  const [members, setMembers] = useState(null);
  async function toggle() {
    const nx = !open;
    setOpen(nx);
    if (nx && !det && !detErr) {
      try {
        if (isTheme) {
          const r = await fetch(`/api/themes?id=${encodeURIComponent(item.id)}`);
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || "请求失败");
          setDet(j.data); setMembers(j.members);
        } else {
          const r = await fetch(`/api/analyze?symbol=${encodeURIComponent(item.symbol)}`);
          const j = await r.json();
          if (!r.ok) throw new Error(j.error || "请求失败");
          setDet(j);
        }
      } catch (e) { setDetErr(e.message); }
    }
  }
  useEffect(() => {
    if (!autoOpen) return;
    if (!open) toggle();
    const t = setTimeout(() => { if (wrapRef.current) wrapRef.current.scrollIntoView({ behavior: "smooth", block: "start" }); }, 350);
    return () => clearTimeout(t);
  }, [autoOpen]);
  if (item.error) return <div className="mktRow mktRowErr"><span>{item.name}</span><span className="note">{item.error}</span></div>;
  const pct = sortPct === "today" ? item.todayPct : sortPct === "ytd" ? item.ytdPct : sortPct === "3m" ? item.ret3m : item.mtdPct;
  const up = (pct || 0) >= 0;
  const slopeTxt = { rising: "↗", flat: "→", falling: "↘", unknown: "" };
  return (
    <div className="mktRowWrap" ref={wrapRef}>
      <div className="mktRow" onClick={toggle}>
        <div className="mktRowName">
          <div className="mktRowTitle">{item.name}</div>
          <div className="mktRowSym">{isTheme ? `${item.count}只成分股` : item.symbol} <StructPill st={item.swing} />{isTheme && item.top ? <span className="themeTop"> 领涨 {item.top.symbol} {fmtPct(item.top.todayPct)}</span> : null}</div>
        </div>
        <Sparkline values={item.sparkline} up={up} />
        <div className="mktRowRight">
          <div className="mktRowPx">{isTheme ? fmt(item.price, 1) : "$" + fmt(item.price)}</div>
          <div className={"pctPill " + (up ? "up" : "down")}>{fmtPct(pct)}</div>
        </div>
      </div>
      {triple && (
        <div className="mktTriple">
          {[["今日", item.todayPct], ["本月", item.mtdPct], ["今年", item.ytdPct]].map(([k, v]) => (
            <span key={k} className={(v || 0) >= 0 ? "up" : "down"}><i>{k}</i>{fmtPct(v)}</span>
          ))}
        </div>
      )}
      {open && (
        <div className="mktRowDetail">
          <div className="mktChecklist">
            {item.maRows.map((r) => (
              <div key={r.period} className={"ckItem " + (r.above ? "ok" : "bad")}>
                <b>MA{r.period}</b>
                <span>{r.above ? "上方" : "下方"} {r.distPct == null ? "" : (r.distPct >= 0 ? "+" : "") + fmt(r.distPct, 1) + "%"}</span>
                <span>{slopeTxt[r.slope]}{r.slope === "rising" ? "向上" : r.slope === "flat" ? "走平" : r.slope === "falling" ? "向下" : ""}</span>
              </div>
            ))}
            <div className={"ckItem " + (item.higherHighs && item.higherLows ? "ok" : item.higherHighs === false && item.higherLows === false ? "bad" : "mid")}>
              <b>高低点</b>
              <span>{item.higherHighs === null ? "—" : item.higherHighs ? "高点抬高" : "高点走低"}</span>
              <span>{item.higherLows === null ? "—" : item.higherLows ? "低点抬高" : "低点走低"}</span>
            </div>
            <div className="ckItem mid">
              <b>阻力/支撑</b>
              <span>{item.distToResistPct == null ? "上方无阻力" : `阻力 +${fmt(item.distToResistPct, 1)}%`}</span>
              <span>{item.distToSupportPct == null ? "下方无支撑" : `支撑 -${fmt(item.distToSupportPct, 1)}%`}</span>
            </div>
            <div className={"ckItem " + (item.downVolDays >= 3 ? "bad" : item.downVolDays === 2 ? "mid" : "ok")}>
              <b>放量下跌</b>
              <span>近10日 {item.downVolDays} 天</span>
              <span>{item.downVolDays >= 3 ? "偏多⚠" : "正常"}</span>
            </div>
          </div>
          <div className="mktStructRow">
            <StructPill st={item.swing} label="波段" />
            <StructPill st={item.long} label="长线" />
          </div>
          {detErr && <div className="note">图表加载失败：{detErr}</div>}
          {!det && !detErr && <div className="note">加载图表…</div>}
          {det && <StockView data={det} lang={lang} hz={dhz} setHz={setDhz} />}
          {members && (
            <div className="memberBox">
              <div className="hzCardTitle">成分股（点一下看个股分析）</div>
              {members.map((m) => m.error ? (
                <div key={m.symbol} className="memberRow memberErr"><span>{m.symbol}</span><span className="note">没拉到数据，已跳过</span></div>
              ) : (
                <div key={m.symbol} className="memberRow" onClick={() => onPickSymbol && onPickSymbol(m.symbol)}>
                  <b>{m.symbol}</b>
                  <span className="memberPx">${fmt(m.price)}</span>
                  <span className={(m.todayPct || 0) >= 0 ? "up" : "down"}>{fmtPct(m.todayPct)}</span>
                  <span className={m.above50 ? "up" : "down"}>{m.above50 ? "MA50上" : "MA50下"}</span>
                  <StructPill st={m.swing} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MarketTempTab({ lang, onPickSymbol, focus }) {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(tr(lang, "加载中...", "Loading..."));
  const [maFilter, setMaFilter] = useState({ 20: false, 50: false, 200: false });
  const [sortBy, setSortBy] = useState("mtd");
  const [secMode, setSecMode] = useState(focus && focus.kind === "theme" ? "theme" : "industry"); // industry=行业板块 / theme=概念板块
  const [themes, setThemes] = useState(null);
  const [themeStatus, setThemeStatus] = useState("");

  useEffect(() => { if (focus) setSecMode(focus.kind === "theme" ? "theme" : "industry"); }, [focus]);

  async function loadThemes() {
    setThemeStatus("概念板块加载中（要拉一百多只股票，第一次大概要十几秒）...");
    try {
      const res = await fetch("/api/themes");
      const txt = await res.text();
      let d;
      try { d = JSON.parse(txt); } catch (e) { throw new Error("服务器返回的不是数据（HTTP " + res.status + "）。检查 pages/api/themes.js 和 lib/themes.js、lib/marketMetrics.js 是否都已上传"); }
      if (d.ok) { setThemes(d.themes); setThemeStatus(""); }
      else setThemeStatus("加载失败：" + (d.error || ""));
    } catch (e) { setThemeStatus("加载失败：" + e.message); }
  }
  useEffect(() => { if (secMode === "theme" && !themes && !themeStatus.startsWith("概念板块加载中")) loadThemes(); }, [secMode]);

  async function load() {
    setStatus(tr(lang, "加载中...", "Loading..."));
    try {
      const res = await fetch("/api/market-temperature");
      const txt = await res.text();
      let d;
      try { d = JSON.parse(txt); } catch (e) { throw new Error("服务器返回的不是数据（HTTP " + res.status + "）。多半是后端文件 pages/api/market-temperature.js 还没更新或部署出错"); }
      if (d.ok) { setData(d); setStatus(""); }
      else setStatus(tr(lang, "加载失败：", "Failed: ") + (d.error || ""));
    } catch (e) { setStatus(tr(lang, "加载失败：", "Failed: ") + e.message); }
  }
  useEffect(() => { load(); }, []);

  const sectorsAll = secMode === "theme" ? (themes || []).filter((s) => !s.error) : (data ? data.sectors.filter((s) => !s.error) : []);
  const sectors = sectorsAll.filter((s) => {
    for (const p of [20, 50, 200]) {
      if (maFilter[p]) {
        const row = s.maRows.find((r) => r.period === p);
        if (!row || !row.above) return false;
      }
    }
    return true;
  }).sort((a, b) => {
    if (sortBy === "today") return (b.todayPct || 0) - (a.todayPct || 0);
    if (sortBy === "ytd") return (b.ytdPct || 0) - (a.ytdPct || 0);
    if (sortBy === "3m") return (b.ret3m || 0) - (a.ret3m || 0);
    if (sortBy === "score") return (b.score || 0) - (a.score || 0);
    return (b.mtdPct || 0) - (a.mtdPct || 0);
  });
  const v = data && data.verdict;

  return (
    <div>
      <div className="watchlistHeader">
        <span>{tr(lang, "大盘走势", "Major Indices")}</span>
        <button className="wlSmallBtn" onClick={load}>{tr(lang, "刷新", "Refresh")}</button>
      </div>
      <div className="mktExplain">这里看的是指数ETF的<b>日线</b>：SPY=标普500、DIA=道琼斯、QQQ=纳指100、IWM=罗素2000、比特币。小图=近30个交易日收盘；彩色标签=日线结构（筑底/上升/顶部/下跌）。点开可以看完整K线图。</div>
      {status && <div className="note">{status}</div>}
      {v && (
        <div className={"mktVerdict tone-" + v.tone}>
          <div className="mktVerdictHead"><span className="mktVerdictLabel">大盘：{v.label}</span><span className="mktVerdictScore">健康度 {v.score}/100</span></div>
          <div className="mktVerdictLine">{v.headline}</div>
          <ul className="hzList">{v.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </div>
      )}
      {data && (
        <div className="mktList">
          {data.indices.map((it) => <MarketRow key={it.symbol} item={it} lang={lang} sortPct="today" triple />)}
        </div>
      )}

      <div className="watchlistHeader" style={{ marginTop: 18 }}>
        <span>{tr(lang, "板块轮动", "Sector Rotation")}</span>
      </div>
      <div className="secModeRow">
        <button className={secMode === "industry" ? "active" : ""} onClick={() => setSecMode("industry")}>行业板块（{data ? data.sectors.length : 13}）</button>
        <button className={secMode === "theme" ? "active" : ""} onClick={() => setSecMode("theme")}>概念板块（{themes ? themes.length : 17}）</button>
      </div>
      {secMode === "theme" && <div className="mktExplain">概念板块 = 一篮子代表股票的等权指数（每天等权重平均涨跌），把它当成一只股票来看均线和结构。成分股可在 lib/themes.js 里自己增删。</div>}
      {secMode === "theme" && themeStatus && <div className="note">{themeStatus}</div>}
      {sectorsAll.length > 0 && (
        <div className="sectorLead">
          {tr(lang, "近1个月领先：", "1M leaders: ")}
          {[...sectorsAll].sort((a, b) => (b.ret1m || 0) - (a.ret1m || 0)).slice(0, 3).map((s) => `${s.name.split(" ")[0]} ${fmtPct(s.ret1m)}`).join(" · ")}
        </div>
      )}
      <div className="maFilterRow">
        {[20, 50, 200].map((p) => (
          <label key={p} className="alertToggle">
            <input type="checkbox" checked={maFilter[p]} onChange={(e) => setMaFilter({ ...maFilter, [p]: e.target.checked })} />
            {tr(lang, `MA${p}上方`, `Above MA${p}`)}
          </label>
        ))}
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={{ marginLeft: "auto", background: "var(--panel2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "4px 8px" }}>
          <option value="today">{tr(lang, "今日排序", "Sort 1D")}</option>
          <option value="mtd">{tr(lang, "本月排序", "Sort MTD")}</option>
          <option value="3m">{tr(lang, "3个月排序", "Sort 3M")}</option>
          <option value="ytd">{tr(lang, "今年排序", "Sort YTD")}</option>
          <option value="score">{tr(lang, "强弱排序", "Sort strength")}</option>
        </select>
      </div>
      <div className="mktList">
        {sectors.map((it) => <MarketRow key={it.symbol} item={it} lang={lang} sortPct={sortBy === "score" ? "mtd" : sortBy} isTheme={secMode === "theme"} onPickSymbol={onPickSymbol} autoOpen={!!focus && ((focus.kind === "theme" && secMode === "theme" && it.id === focus.id) || (focus.kind === "industry" && secMode === "industry" && it.symbol === focus.symbol))} />)}
        {data && sectors.length === 0 && <div className="wlEmpty">{tr(lang, "没有板块满足当前筛选条件", "No sectors match the current filter")}</div>}
      </div>
    </div>
  );
}

// ---- Screener tab：A) 个人自选筛选（之后再建）B) 量化候选池的真实名单，跟个人watchlist分开 ----
// ---- Screener tab：A) 个人选股器（自定义筛选 + 存预设）B) 量化选池（市场信号驱动，跟个人watchlist无关）----
const SF = require("../lib/screenFilters");

function FilterBuilder({ defs, sel, setSel }) {
  const groups = ["基础", "趋势", "动量", "量价", "风险"];
  const activeN = Object.keys(sel).filter((k) => sel[k]).length;
  const setOne = (key, val) => {
    const nx = { ...sel };
    if (val) nx[key] = val; else delete nx[key];
    setSel(nx);
  };
  return (
    <div className="fBox">
      <div className="fHead">
        <span>筛选条件{activeN ? `（已选 ${activeN} 个）` : "（全部任意）"}</span>
        {activeN > 0 && <button className="wlSmallBtn" onClick={() => setSel({})}>清空</button>}
      </div>
      {groups.map((g) => {
        const gd = defs.filter((d) => d.group === g);
        const gn = gd.filter((d) => sel[d.key]).length;
        return (
          <details key={g} className="fGroup" open={g === "趋势" || gn > 0}>
            <summary>{g}{gn > 0 && <span className="fCount">{gn}</span>}</summary>
            <div className="fGrid">
              {gd.map((d) => (
                <label key={d.key} className={"fItem" + (sel[d.key] ? " on" : "")}>
                  <span>{d.label}</span>
                  <select value={sel[d.key] || ""} onChange={(e) => setOne(d.key, e.target.value)}>
                    <option value="">任意</option>
                    {d.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function ScreenRow({ m, badge, onPick, onGoSector }) {
  const up = (m.chg || 0) >= 0;
  const etf = SECTOR_ETF[m.sector];
  const themeList = require("../lib/themes").THEMES.filter((t) => (m.themes || []).includes(t.id)).slice(0, 2);
  const stop = (f) => (e) => { e.stopPropagation(); if (onGoSector) onGoSector(f); };
  return (
    <div className="mktRowWrap">
      <div className="mktRow scrRow" onClick={() => onPick && onPick(m.sym)}>
        <div className="mktRowName">
          <div className="mktRowTitle"><b>{m.sym}</b> <span className="scrName">{m.name}</span></div>
          <div className="scrTags">
            {m.sector && m.sector !== "其他" && <span className={"sectorChip" + (etf ? "" : " plain")} onClick={etf ? stop({ kind: "industry", symbol: etf }) : undefined}>{m.sector}{etf ? " ›" : ""}</span>}
            {themeList.map((t) => <span key={t.id} className="sectorChip theme" onClick={stop({ kind: "theme", id: t.id })}>{t.name.split(" ")[0]} ›</span>)}
            <StructPill st={m.sw} label="日" />
            <StructPill st={m.lg} label="周" />
            {m.verdict && <span className={"scrVerdict tone-" + m.tone}>{m.verdict.split("（")[0]}</span>}
            {badge}
          </div>
          <div className="scrMeta">{m.ma50.above ? "MA50上" : "MA50下"} · 近1月 {fmtPct(m.r1m)} · 距高点 {fmt(m.hi52, 1)}% · 量比 {m.relVol == null ? "—" : m.relVol + "x"}</div>
        </div>
        <Sparkline values={m.spark} up={(m.r1m || 0) >= 0} />
        <div className="mktRowRight">
          <div className="mktRowPx">${fmt(m.price)}</div>
          <div className={"pctPill " + (up ? "up" : "down")}>{fmtPct(m.chg)}</div>
        </div>
      </div>
    </div>
  );
}

const SCREEN_SORTS = [
  ["score", "综合强弱"], ["chg", "今日涨幅"], ["r1m", "近1月涨幅"], ["r3m", "近3月涨幅"], ["relVol", "相对成交量"], ["hi52", "离52周高点最近"], ["dvol", "成交额"], ["rsi", "RSI"],
];

function ScreenerTab({ quant, lang, onPickSymbol, onGoSector }) {
  const [mode, setMode] = useState("B");
  const [meta, setMeta] = useState(null);
  const [rows, setRows] = useState(null);
  const [asOf, setAsOf] = useState(null);
  const [prog, setProg] = useState("");
  const [selA, setSelA] = useState({});
  const [selB, setSelB] = useState(SF.DEFAULT_POOL_RULE);
  const [presets, setPresets] = useState([]);
  const [server, setServer] = useState(null);
  const [sortBy, setSortBy] = useState("score");
  const [showN, setShowN] = useState(60);
  const [presetName, setPresetName] = useState("");
  const [msg, setMsg] = useState("");
  const scanning = useRef(false);

  async function scan(force) {
    if (scanning.current) return;
    if (!force) {
      try {
        const c = JSON.parse(localStorage.getItem("screenCache") || "null");
        if (c && Date.now() - c.t < 4 * 3600 * 1000) { setMeta(c.meta); setRows(c.rows); setAsOf(c.t); return; }
      } catch (e) {}
    }
    scanning.current = true;
    setProg("准备中…");
    try {
      const mr = await fetch("/api/screen-data?meta=1");
      const mt = await mr.text();
      let m;
      try { m = JSON.parse(mt); } catch (e) { throw new Error("服务器返回的不是数据（HTTP " + mr.status + "）。检查 pages/api/screen-data.js、lib/screenCore.js、lib/universe.js、lib/screenFilters.js 是否都已上传"); }
      setMeta(m);
      const all = [];
      let next = 0, doneN = 0, lastErr = "";
      const failed = [];
      async function worker() {
        while (next < m.batches) {
          const b = next++;
          try {
            const r = await fetch(`/api/screen-data?batch=${b}`);
            const j = JSON.parse(await r.text());
            if (j.ok) all.push(...j.rows); else { failed.push(b); lastErr = j.error || ""; }
          } catch (e) { failed.push(b); lastErr = e.message; }
          doneN++;
          setProg(`扫描中 ${doneN}/${m.batches} 批（已得到 ${all.length} 只）…`);
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      setRows(all);
      setAsOf(Date.now());
      setProg(failed.length ? `有 ${failed.length} 批没成功（${lastErr}），可点"重新扫描"补上` : "");
      if (!failed.length) { try { localStorage.setItem("screenCache", JSON.stringify({ t: Date.now(), meta: m, rows: all })); } catch (e) {} }
    } catch (e) {
      setProg("扫描失败：" + e.message);
    }
    scanning.current = false;
  }

  async function loadServer() {
    try {
      const r = await fetch("/api/screener");
      const j = JSON.parse(await r.text());
      if (j.ok) {
        setServer(j);
        if (j.presets && j.presets.length) setPresets(j.presets);
        if (j.poolRule && Object.keys(j.poolRule).length) setSelB(j.poolRule);
        return;
      }
      setServer({ ok: false, reason: j.reason || j.error });
    } catch (e) { setServer({ ok: false, reason: e.message }); }
    try { const p = JSON.parse(localStorage.getItem("screenPresets") || "[]"); if (p.length) setPresets(p); } catch (e) {}
  }
  useEffect(() => { scan(false); loadServer(); }, []);

  const defs = meta ? SF.buildFilters(meta) : [];
  const sorter = (a, b) => {
    const k = sortBy;
    const va = k === "hi52" ? a.hi52 : a[k], vb = k === "hi52" ? b.hi52 : b[k];
    return (vb == null ? -1e9 : vb) - (va == null ? -1e9 : va);
  };
  const held = new Set(((quant && quant.campaigns) || []).filter((c) => c.status === "open").map((c) => c.symbol));

  async function persistPresets(next) {
    setPresets(next);
    try { localStorage.setItem("screenPresets", JSON.stringify(next)); } catch (e) {}
    try { await fetch("/api/screener", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "savePresets", presets: next }) }); } catch (e) {}
  }
  function savePreset() {
    const name = presetName.trim();
    if (!name || !Object.keys(selA).length) { setMsg("先选好筛选条件，再起个名字保存"); return; }
    persistPresets([...presets.filter((p) => p.name !== name), { name, sel: selA }]);
    setPresetName(""); setMsg(`已保存「${name}」`);
  }

  const header = (
    <div className="scrHeader">
      <div className="scrHeadNote">
        {meta ? `股票宇宙 ${meta.total} 只` : "股票宇宙加载中"}
        {rows ? ` · 已扫描 ${rows.length} 只` : ""}
        {asOf ? ` · ${new Date(asOf).toLocaleTimeString("en-GB").slice(0, 5)} 数据` : ""}
      </div>
      <button className="wlSmallBtn" onClick={() => scan(true)}>重新扫描</button>
    </div>
  );

  let body = null;
  if (!rows) {
    body = <div className="note">{prog || "加载中…"}</div>;
  } else if (mode === "A") {
    const res = SF.applyFilters(rows, defs, selA).sort(sorter);
    const allPresets = [...SF.BUILTIN_PRESETS.map((p) => ({ ...p, builtin: true })), ...presets];
    body = (
      <div>
        <div className="presetRow">
          {allPresets.map((p) => (
            <span key={(p.builtin ? "b:" : "u:") + p.name} className={"presetChip" + (p.builtin ? " builtin" : "")}>
              <span onClick={() => { setSelA(p.sel); setMsg(`已套用「${p.name}」`); }}>{p.name}</span>
              {!p.builtin && <i onClick={() => persistPresets(presets.filter((x) => x.name !== p.name))}>×</i>}
            </span>
          ))}
        </div>
        <FilterBuilder defs={defs} sel={selA} setSel={setSelA} />
        <div className="presetSave">
          <input placeholder="给当前条件起个名字，保存成预设" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
          <button className="wlSmallBtn" onClick={savePreset}>保存预设</button>
        </div>
        {msg && <div className="note">{msg}</div>}
        {server && server.ok === false && <div className="note">预设只存在这台设备上（{server.reason === "redis-not-configured" ? "没配置数据库" : "服务器存档不可用"}）。</div>}
        <div className="scrResultHead">
          <span>符合条件：<b>{res.length}</b> 只</span>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>{SCREEN_SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
        <div className="mktList">
          {res.slice(0, showN).map((m) => <ScreenRow key={m.sym} m={m} onPick={onPickSymbol} onGoSector={onGoSector} />)}
          {res.length === 0 && <div className="wlEmpty">没有股票满足当前条件，放宽一两个条件试试</div>}
        </div>
        {res.length > showN && <button className="wlSmallBtn" style={{ margin: "10px auto", display: "block" }} onClick={() => setShowN(showN + 60)}>再显示 60 只</button>}
      </div>
    );
  } else {
    const preview = SF.applyFilters(rows, defs, selB).sort((a, b) => b.score - a.score).slice(0, 150);
    const saved = server && server.pool ? server.pool : null;
    const savedSet = new Set(saved ? saved.symbols : []);
    const prevSet = new Set(preview.map((r) => r.sym));
    const newOnes = saved ? preview.filter((r) => !savedSet.has(r.sym)).length : preview.length;
    const dropped = saved ? saved.symbols.filter((s) => !prevSet.has(s)) : [];
    const shown = [...preview].sort(sorter);
    async function savePool() {
      setMsg("保存中…");
      try {
        const r = await fetch("/api/screener", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "savePool", rule: selB, rows: preview }) });
        const j = JSON.parse(await r.text());
        if (!j.ok) throw new Error(j.error || j.reason || "保存失败");
        setServer((sv) => ({ ...(sv || {}), ok: true, pool: j.pool, auto: j.auto, poolRule: selB }));
        setMsg(`已保存选池 ${j.pool.symbols.length} 只（新增 ${j.pool.added.length}，移出 ${j.pool.removed.length}）${j.auto ? "，并已同步给量化引擎" : ""}`);
      } catch (e) { setMsg("保存失败：" + e.message); }
    }
    async function toggleAuto(v) {
      try {
        const r = await fetch("/api/screener", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "setAuto", auto: v }) });
        const j = JSON.parse(await r.text());
        if (!j.ok) throw new Error(j.error || j.reason);
        setServer((sv) => ({ ...(sv || {}), auto: j.auto }));
        setMsg(v ? "已开启：选池名单会自动同步为量化引擎的候选池" : "已关闭：量化引擎继续用它原来的候选池，不再被选池覆盖");
      } catch (e) { setMsg("设置失败：" + e.message); }
    }
    body = (
      <div>
        <div className="poolCard">
          <div className="poolCardTitle">量化选池（引擎当前使用的名单）</div>
          {server && server.ok && saved ? (
            <>
              <div className="poolBig">{saved.symbols.length} 只 <span>· 更新于 {new Date(saved.asOf).toLocaleString("en-GB").slice(0, 17)}</span></div>
              <div className="scrMeta">上次更新 新增 {saved.added.length}、移出 {saved.removed.length}</div>
            </>
          ) : (
            <div className="scrMeta">{server && server.ok === false ? (server.reason === "redis-not-configured" ? "没配置数据库，没法保存选池" : "服务器存档不可用：" + server.reason) : "还没有保存过选池。先看下面的预览，满意就点「保存选池」。"}</div>
          )}
          <label className="alertToggle" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={!!(server && server.auto)} onChange={(e) => toggleAuto(e.target.checked)} />
            自动同步给量化引擎
          </label>
          <div className="scrMeta">开启后，量化引擎只在这份名单里找买点；关闭则仍用原来的手动名单。</div>
          <div className="scrMeta">每天开盘前后台会按这套规则自动更新名单（需要在 Vercel 配好定时任务）。已持仓的股票即使掉出名单，引擎也会继续管到平仓。</div>
        </div>
        <FilterBuilder defs={defs} sel={selB} setSel={setSelB} />
        <div className="scrResultHead">
          <span>按当前规则：<b>{preview.length}</b> 只入选（新增 {newOnes}，将移出 {dropped.length}）</span>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>{SCREEN_SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
        <button className="poolSaveBtn" onClick={savePool}>保存选池规则并更新名单</button>
        {msg && <div className="note">{msg}</div>}
        {dropped.length > 0 && <div className="scrMeta" style={{ margin: "6px 2px" }}>将移出：{dropped.map((s) => s + (held.has(s) ? "（持仓中）" : "")).join("、")}</div>}
        <div className="mktList">
          {shown.slice(0, showN).map((m) => (
            <ScreenRow key={m.sym} m={m} onPick={onPickSymbol} onGoSector={onGoSector}
              badge={<>{held.has(m.sym) && <span className="heldBadge">持仓中</span>}{saved && !savedSet.has(m.sym) && <span className="newBadge">新增</span>}</>} />
          ))}
          {preview.length === 0 && <div className="wlEmpty">当前规则下没有股票入选，放宽一两个条件试试</div>}
        </div>
        {shown.length > showN && <button className="wlSmallBtn" style={{ margin: "10px auto", display: "block" }} onClick={() => setShowN(showN + 60)}>再显示 60 只</button>}
      </div>
    );
  }

  return (
    <div>
      <div className="secModeRow">
        <button className={mode === "B" ? "active" : ""} onClick={() => { setMode("B"); setMsg(""); setShowN(60); }}>量化选池</button>
        <button className={mode === "A" ? "active" : ""} onClick={() => { setMode("A"); setMsg(""); setShowN(60); }}>我的选股器</button>
      </div>
      <div className="mktExplain">
        {mode === "B"
          ? "量化选池：不看你的自选股，只看市场信号——趋势向上、流动性够、结构健康的股票自动入选，量化引擎只在这份名单里找买点。规则可以改，改完保存才生效。"
          : "我的选股器：自己勾选条件找标的，满意的条件组合可以存成预设，下次一点就用。点任意一只跳到个股分析。"}
      </div>
      {header}
      {prog && rows && <div className="note">{prog}</div>}
      {body}
    </div>
  );
}

function QuantTab({ quant, quantPrices, quantCharts, onRefresh, onAdjustCapital, onReset, onDeleteCampaign, quantStatus, currentSymbol, onToggleList, lang }) {
  const [filter, setFilter] = useState("open");
  const [showAll, setShowAll] = useState(false);
  const [replayDate, setReplayDate] = useState("2026-09-01");
  const [replaying, setReplaying] = useState(false);
  const [replayProgress, setReplayProgress] = useState("");

  // 从固定起始日清空并回放——每次push完策略更新后用这个，而不是简单清空。
  // 先清空账户，再按真实交易日历（用SPY的日期序列当日历）从起始日一天一天
  // 调replayDay，把整段历史用当前代码重新模拟一遍。前端一天一天调，不是让
  // 服务器一次性跑完，避免单次请求超过Vercel的60秒上限。
  async function runReplay() {
    if (!replayDate) return;
    if (!confirm(`将清空当前所有持仓/交易记录，并从 ${replayDate} 到今天用当前策略逻辑重新模拟一遍。确定继续吗？`)) return;
    setReplaying(true);
    setReplayProgress("正在清空账户...");
    try {
      await fetch("/api/quant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reset" }) });
      setReplayProgress("正在获取交易日历...");
      const calRes = await fetch(`/api/analyze?symbol=SPY`);
      const calData = await calRes.json();
      const allDates = (calData?.chart?.dates || []).map((d) => d.slice(0, 10));
      const tradingDays = allDates.filter((d) => d >= replayDate);
      if (tradingDays.length === 0) {
        setReplayProgress("起始日之后没有可用的交易日数据，回放中止。");
        setReplaying(false);
        return;
      }
      let totalEntries = 0;
      let totalExits = 0;
      const dayErrors = [];
      for (let i = 0; i < tradingDays.length; i++) {
        const d = tradingDays[i];
        setReplayProgress(`回放中：${d}（${i + 1}/${tradingDays.length}）· 已开仓${totalEntries}笔`);
        const dayRes = await fetch("/api/quant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "replayDay", date: d }) });
        const dayData = await dayRes.json();
        // 把每天的结果摊开记下来——不是黑箱跑完才知道结果，出问题能立刻定位是哪天
        if (!dayData.ok) {
          dayErrors.push(`${d}: ${dayData.error || "未知错误"}`);
        } else {
          const entries = (dayData.executed || []).filter((r) => r.action === "entry").length;
          const exits = (dayData.executed || []).filter((r) => r.action !== "entry").length;
          totalEntries += entries;
          totalExits += exits;
          if (dayData.symbolErrors && dayData.symbolErrors.length) {
            dayErrors.push(`${d}: ${dayData.symbolErrors.length}支股票处理出错（如 ${dayData.symbolErrors[0].symbol}: ${dayData.symbolErrors[0].error}）`);
          }
        }
      }
      setReplayProgress(`回放完成，共处理 ${tradingDays.length} 个交易日，开仓${totalEntries}笔、平仓/减仓动作${totalExits}笔。${dayErrors.length ? `有${dayErrors.length}天出现问题：${dayErrors.slice(0, 3).join("；")}` : ""}`);
      onRefresh();
    } catch (e) {
      setReplayProgress("回放出错：" + e.message);
    } finally {
      setReplaying(false);
    }
  }

  if (!quant) return <div className="section"><div className="note">加载中或未配置数据库...</div></div>;

  const campaigns = quant.campaigns || [];
  const closedCampaigns = campaigns.filter((c) => c.status === "closed");
  const openCampaigns = campaigns.filter((c) => c.status === "open");

  let positionsValue = 0;
  openCampaigns.forEach((c) => {
    const buys = c.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.shares, 0);
    const sells = c.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.shares, 0);
    const held = buys - sells;
    const price = quantPrices[c.symbol];
    if (price && held > 0) positionsValue += price * held;
  });

  const totalEquity = quant.cash + positionsValue;
  const closedPnls = closedCampaigns.map((c) => {
    const buyCost = c.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.price * e.shares, 0);
    const sellRevenue = c.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.price * e.shares, 0);
    return sellRevenue - buyCost;
  });
  const wins = closedPnls.filter((p) => p > 0).length;
  const winRate = closedPnls.length ? (wins / closedPnls.length) * 100 : null;
  const totalRealized = closedPnls.reduce((a, b) => a + b, 0);
  const totalReturn = ((totalEquity - quant.capitalBase) / quant.capitalBase) * 100;

  // win rate by strategy version — since a single swing trade can take days
  // to weeks to resolve, "did the last enhancement help" can't be judged from
  // a couple of trades right after a code change. Grouping closed trades by
  // the strategyVersion recorded at open time lets that comparison happen
  // naturally as each version's trades accumulate and close out.
  const versionStats = {};
  closedCampaigns.forEach((c) => {
    const ver = c.strategyVersion || "未标记版本（早期交易）";
    const buyCost = c.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.price * e.shares, 0);
    const sellRevenue = c.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.price * e.shares, 0);
    const pnl = sellRevenue - buyCost;
    if (!versionStats[ver]) versionStats[ver] = { count: 0, wins: 0, pnl: 0 };
    versionStats[ver].count += 1;
    if (pnl > 0) versionStats[ver].wins += 1;
    versionStats[ver].pnl += pnl;
  });

  const shownCampaigns = filter === "open" ? openCampaigns : filter === "closed" ? closedCampaigns : campaigns;

  return (
    <div>
      <div className="section">
        <div className="secTitle">模拟账户总览</div>
        <div className="twoCol">
          <div>
            <div className="row"><div className="k">总资产</div><div className="v">${fmt(totalEquity)}</div></div>
            <div className="row"><div className="k">现金</div><div className="v">${fmt(quant.cash)}</div></div>
            <div className="row"><div className="k">持仓市值</div><div className="v">${fmt(positionsValue)}</div></div>
          </div>
          <div>
            <div className="row"><div className="k">胜率</div><div className="v">{winRate !== null ? fmt(winRate, 0) + "%" : "—"}（{wins}/{closedPnls.length}）</div></div>
            <div className="row"><div className="k">已实现盈亏</div><div className="v"><span className={totalRealized >= 0 ? "up" : "down"}>${fmt(totalRealized)}</span></div></div>
            <div className="row"><div className="k">总收益率</div><div className="v"><span className={totalReturn >= 0 ? "up" : "down"}>{fmtPct(totalReturn)}</span></div></div>
          </div>
        </div>
        <button className="wlSmallBtn" style={{ marginTop: 10 }} onClick={onAdjustCapital}>调整模拟资金</button>
        <button className="wlSmallBtn" style={{ marginTop: 10, marginLeft: 8 }} onClick={onRefresh}>刷新</button>
        <button className="wlSmallBtn" style={{ marginTop: 10, marginLeft: 8, color: "var(--down)", borderColor: "var(--down)" }} onClick={onReset}>清空重置账户</button>
        {quantStatus && <div className="note">{quantStatus}</div>}
        <div className="note">初始模拟资金 $10,000（可调整），策略引擎固定按每笔$1000开仓，到目标价减半仓（约$500），用真实延迟行情跑，不是真钱。当天开的仓，止盈类逻辑至少要等到下一个交易日才会生效（止损例外，随时可能触发）。</div>

        <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>清空并从固定起始日回放</div>
          <div className="note">每次push完策略更新后用这个，而不是上面简单的"清空重置账户"——它会清空当前账户，再按真实交易日历从你指定的起始日一天天重新模拟到今天，用的是<b>现在这版</b>策略逻辑。这样每次比较版本表现，起点都是同一天、同一段真实行情，不会因为"这次重置得早/晚"而不公平。候选池用的是现在这一刻的名单（当作这些票从起始日起就一直在池子里）。</div>
          <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
            <input type="date" value={replayDate} onChange={(e) => setReplayDate(e.target.value)} disabled={replaying} style={{ background: "var(--panel2)", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 6, padding: "6px 8px" }} />
            <button className="wlSmallBtn" disabled={replaying} onClick={runReplay}>{replaying ? "回放中..." : "清空并回放"}</button>
          </div>
          {replayProgress && <div className="note" style={{ marginTop: 6 }}>{replayProgress}</div>}
        </div>
      </div>

      {Object.keys(versionStats).length > 0 && (
        <div className="section">
          <div className="secTitle">按策略版本分组的胜率</div>
          <div className="note" style={{ marginBottom: 8 }}>每次策略逻辑有实质改动都会换一个新版本号，只有"已平仓"的交易才会计入——这样能看出某次改动到底有没有让胜率变好，而不用去猜某笔交易是哪个版本触发的。</div>
          {Object.entries(versionStats).map(([ver, s]) => (
            <div key={ver} className="row">
              <div className="k">{ver}</div>
              <div className="v">{fmt((s.wins / s.count) * 100, 0)}%（{s.wins}/{s.count}）· <span className={s.pnl >= 0 ? "up" : "down"}>${fmt(s.pnl)}</span></div>
            </div>
          ))}
        </div>
      )}

      <div className="section">
        <div className="secTitle">量化候选池</div>
        <div className="note">把想让策略引擎自动扫描的股票加进来（用价格页面上方的"🤖 量化"按钮切换），引擎会按"VCP波动收敛突破"策略自动开仓/止盈/止损。</div>
        <div className="wlSymbols" style={{ marginTop: 8 }}>
          {(quant.list || []).length === 0 && <span className="wlEmpty">候选池是空的</span>}
          {(quant.list || []).map((s) => (
            <span key={s} className="wlChip">
              <span>{s}</span>
              <i onClick={() => onToggleList(s)}>×</i>
            </span>
          ))}
        </div>
      </div>

      <BacktestAllPanel symbols={quant.list || []} />
      <BacktestPanel currentSymbol={currentSymbol} />

      <div className="section">
        <div className="secTitle">交易记录</div>
        <div className="tabs">
          <button className={filter === "open" ? "tab active" : "tab"} onClick={() => setFilter("open")}>持仓中 ({openCampaigns.length})</button>
          <button className={filter === "closed" ? "tab active" : "tab"} onClick={() => setFilter("closed")}>已平仓 ({closedCampaigns.length})</button>
          <button className={filter === "all" ? "tab active" : "tab"} onClick={() => setFilter("all")}>全部 ({campaigns.length})</button>
        </div>
        {shownCampaigns.length === 0 && <div className="wlEmpty">暂无记录</div>}
        {shownCampaigns
          .slice()
          .sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt))
          .map((c) => {
            const buyCost = c.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.price * e.shares, 0);
            const sellRevenue = c.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.price * e.shares, 0);
            const buys = c.executions.filter((e) => e.type === "entry" || e.type === "add").reduce((a, e) => a + e.shares, 0);
            const sells = c.executions.filter((e) => e.type === "exit").reduce((a, e) => a + e.shares, 0);
            const held = buys - sells;
            const price = quantPrices[c.symbol];
            const unrealized = c.status === "open" && price ? (price - buyCost / buys) * held : 0;
            const pnl = c.status === "closed" ? sellRevenue - buyCost : unrealized;
            const chart = quantCharts[c.symbol];
            const entryExec = c.executions.find((e) => e.type === "entry");
            let chartPattern = null;
            if (chart && entryExec) {
              const dateToIdx = (dateStr) => {
                const localIdx = chart.dates.findIndex((d) => d.slice(0, 10) >= dateStr.slice(0, 10));
                return (localIdx === -1 ? chart.dates.length - 1 : localIdx) + (chart.offset || 0);
              };
              const entryIdx = dateToIdx(entryExec.date);
              const patternPoints =
                c.points && c.points.length
                  ? c.points.map((p) => ({ i: dateToIdx(p.date), price: p.price, label: p.label }))
                  : [{ i: entryIdx, price: entryExec.price, label: c.strategy }];
              chartPattern = { points: patternPoints, stop: c.plannedStop, target: c.plannedTarget, target2: c.plannedTarget2 };
            }
            const conf = confluenceCount(c);
            return (
              <details key={c.id} className={"campaignCard" + (conf ? " confluence" : "")}>
                <summary>
                  <span className={"campaignStatus " + (c.status === "open" ? "open" : "closed")}>{c.status === "open" ? "持仓中" : "已平仓"}</span>
                  {conf && <span className="confluenceBadge">{conf.stars} {conf.label}</span>}
                  <b>{c.symbol}</b> · {c.strategy} · <span className={pnl >= 0 ? "up" : "down"}>${fmt(pnl)}</span>
                </summary>
                <div className="note">开仓：{fmtDateTime(c.openedAt)}{c.closedAt ? ` · 平仓：${fmtDateTime(c.closedAt)}` : ""}</div>
                {c.bothMAFired && <div className="note">⭐ 触发当天MA50和MA200同时被上穿——{c.secondaryMAStrategy}同一天也满足条件（止损${fmt(c.secondaryMAStop)}），实际按风险更小的一个开仓，另一个作为多重确认参考</div>}
                {c.confluenceWith && c.confluenceWith.length > 0 && <div className="note">⭐ 同一天这支股票还触发了：{c.confluenceWith.join("、")}</div>}
                <button className="wlSmallBtn" style={{ color: "var(--down)", borderColor: "var(--down)", marginBottom: 8 }} onClick={() => onDeleteCampaign(c.id, c.symbol)}>删除这笔记录</button>
                <div className="note">买入价 ${fmt(entryExec ? entryExec.price : null)} · {c.dynamicStop ? `止损：跌破MA${c.trailAnchorPeriod}（动态，开仓时约$${fmt(c.plannedStop)}）` : `计划止损 $${fmt(c.plannedStop)}`} · {c.plannedTarget ? `目标1 $${fmt(c.plannedTarget)}${c.plannedTarget2 ? ` · 目标2 $${fmt(c.plannedTarget2)}` : ""}` : "无固定目标价，持有至跌破止损锚点"}{c.rewardRiskRatio ? ` · 盈亏比 1:${c.rewardRiskRatio}` : ""}</div>
                {c.marketRegimeAtEntry && <div className="note">开仓时大盘环境：{c.marketRegimeAtEntry === "healthy" ? "健康（SPY站上50日均线）" : c.marketRegimeAtEntry === "weak" ? "偏弱（SPY跌破50日均线，仅放行趋势型策略）" : "未知"}</div>}
                {entryExec && entryExec.reason && <div className="note">开仓依据：{entryExec.reason}</div>}
                {c.executions.map((e) => (
                  <div key={e.id} className="row">
                    <div className="k">{fmtDateTime(e.date)} · {e.type === "entry" ? "建仓" : e.type === "add" ? "加仓" : "减仓/平仓"}</div>
                    <div className="v">${fmt(e.price)} × {e.shares}</div>
                  </div>
                ))}
                {chart ? (
                  <Chart chart={chart} sup={null} res={null} pattern={chartPattern} />
                ) : (
                  <div className="note">图表加载中...</div>
                )}
              </details>
            );
          })}
      </div>
    </div>
  );
}

export default function Home() {
  const [lang, setLang] = useState("zh");
  useEffect(() => {
    const saved = typeof window !== "undefined" ? window.localStorage.getItem("lang") : null;
    if (saved === "en" || saved === "zh") setLang(saved);
  }, []);
  function toggleLang() {
    const next = lang === "zh" ? "en" : "zh";
    setLang(next);
    if (typeof window !== "undefined") window.localStorage.setItem("lang", next);
  }

  const [symbolInput, setSymbolInput] = useState("");
  const [recent, setRecent] = useState([]);
  const [status, setStatus] = useState("输入股票代码开始分析（数据延迟约几分钟到十几分钟，非逐笔实时）");
  const [statusErr, setStatusErr] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [clock, setClock] = useState("");
  const [askClaudeStatus, setAskClaudeStatus] = useState("");
  const chartRef = useRef(null);
  const [copyImgStatus, setCopyImgStatus] = useState("");

  async function copyChartImage() {
    if (!chartRef.current) return;
    setCopyImgStatus("处理中...");
    const result = await chartRef.current.copyImage();
    if (result.ok && !result.downloaded) setCopyImgStatus("图表已复制，直接粘贴（Ctrl/Cmd+V）给 Claude 即可");
    else if (result.ok && result.downloaded) setCopyImgStatus("你的浏览器不支持直接复制图片，已改为下载，手动发给 Claude 即可");
    else setCopyImgStatus("复制失败：" + (result.error || "未知错误"));
    setTimeout(() => setCopyImgStatus(""), 6000);
  }

  const [tab, setTab] = useState("swing");
  const [mainTab, setMainTab] = useState("basic");
  const [hz, setHz] = useState("swing");
  const [mktFocus, setMktFocus] = useState(null); // 从个股页点行业/概念标签跳到市场温度时，要自动展开哪个板块
  const [stockSub, setStockSub] = useState("analysis"); // analysis=分析 / position=持仓
  const [lastFetch, setLastFetch] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const lastFetchRef = useRef(0); // 个股分析当前看哪个维度：day / swing / long
  const [appTab, setAppTab] = useState("stock"); // stock=个股分析 / market=市场温度 / screener=screener / quant=量化交易
  const [quant, setQuant] = useState(null);
  const [quantPrices, setQuantPrices] = useState({});
  const [quantCharts, setQuantCharts] = useState({});
  const [quantStatus, setQuantStatus] = useState("");

  async function loadQuant() {
    try {
      const res = await fetch("/api/quant");
      const d = await res.json();
      if (d.ok) {
        setQuant(d);
        // fetch full data (price + chart) for every symbol that has ANY campaign
        // (open or closed), so campaign cards can show a real chart with the
        // entry/stop/target marked, not just a price number.
        const symbols = [...new Set(d.campaigns.map((c) => c.symbol))];
        symbols.forEach(async (s) => {
          try {
            const r = await fetch(`/api/analyze?symbol=${encodeURIComponent(s)}`);
            const j = await r.json();
            if (j.price) setQuantPrices((p) => ({ ...p, [s]: j.price }));
            if (j.chart) setQuantCharts((p) => ({ ...p, [s]: j.chart }));
          } catch (e) {}
        });
      }
    } catch (e) {}
  }

  async function adjustQuantCapital() {
    const amountStr = window.prompt("输入调整金额（正数=入金，负数=出金）：");
    if (!amountStr) return;
    const amount = Number(amountStr);
    if (!amount) return;
    try {
      const res = await fetch("/api/quant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "adjustCapital", amount }),
      });
      const d = await res.json();
      if (d.ok) { setQuantStatus("已更新"); loadQuant(); } else setQuantStatus(d.error || "未配置数据库");
    } catch (e) { setQuantStatus("失败：" + e.message); }
    setTimeout(() => setQuantStatus(""), 3000);
  }

  async function resetQuantAccount() {
    if (!window.confirm("会清空所有模拟交易记录并把现金重置为初始金额，无法撤销，确定吗？")) return;
    const startingStr = window.prompt("重置后的初始资金：", "10000");
    if (!startingStr) return;
    const startingCapital = Number(startingStr);
    if (!startingCapital) return;
    try {
      const res = await fetch("/api/quant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset", startingCapital }),
      });
      const d = await res.json();
      if (d.ok) { setQuantStatus("已重置"); loadQuant(); } else setQuantStatus(d.error || "未配置数据库");
    } catch (e) { setQuantStatus("失败：" + e.message); }
    setTimeout(() => setQuantStatus(""), 3000);
  }

  async function deleteQuantCampaign(campaignId, symbol) {
    if (!window.confirm(`删除 ${symbol} 这笔交易记录？会同步撤销它对现金余额的影响，无法撤销。`)) return;
    try {
      const res = await fetch("/api/quant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deleteCampaign", campaignId }),
      });
      const d = await res.json();
      if (d.ok) { setQuantStatus("已删除"); loadQuant(); } else setQuantStatus(d.error || "未配置数据库");
    } catch (e) { setQuantStatus("失败：" + e.message); }
    setTimeout(() => setQuantStatus(""), 3000);
  }

  async function toggleQuantList(symbol) {
    if (!quant) return;
    const list = quant.list.includes(symbol) ? quant.list.filter((s) => s !== symbol) : [...quant.list, symbol];
    try {
      const res = await fetch("/api/quant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "setList", list }),
      });
      const d = await res.json();
      if (d.ok) setQuant((q) => ({ ...q, list: d.list }));
    } catch (e) {}
  }

  useEffect(() => { loadQuant(); }, []);
  //手机和电脑各自的浏览器只在打开页面那一刻拉取一次数据，之后各自缓存在本地
  // state 里——如果两边都开着页面，其中一边成交/平仓后，另一边不会自动感知，
  // 这就是"手机已平仓，电脑还没显示"的原因。每次切换进"模拟量化"tab时重新拉
  // 一次最新数据，缓解这个问题（不是bug，是刷新时机的问题）。
  useEffect(() => { if (mainTab === "quant") loadQuant(); }, [mainTab]);
  useEffect(() => { if (appTab === "quant") loadQuant(); }, [appTab]);

  const [positions, setPositions] = useState({});
  const [txnForm, setTxnForm] = useState({ type: "buy", price: "", shares: "", date: new Date().toISOString().slice(0, 10) });
  const [txnStatus, setTxnStatus] = useState("");
  const [chartMode, setChartMode] = useState("D");

  async function loadPositions(symbol) {
    try {
      const res = await fetch(`/api/positions?symbol=${encodeURIComponent(symbol)}`);
      const d = await res.json();
      if (d.ok) setPositions((p) => ({ ...p, [symbol]: d.transactions }));
    } catch (e) {}
  }

  async function addTransaction(symbol) {
    if (!txnForm.price || !txnForm.shares) { setTxnStatus("请填写价格和股数"); return; }
    setTxnStatus("保存中...");
    try {
      const res = await fetch("/api/positions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol, type: txnForm.type, price: txnForm.price, shares: txnForm.shares,
          date: txnForm.date ? new Date(txnForm.date).toISOString() : new Date().toISOString(),
        }),
      });
      const d = await res.json();
      if (d.ok) {
        setPositions((p) => ({ ...p, [symbol]: d.transactions }));
        setTxnForm({ type: "buy", price: "", shares: "", date: new Date().toISOString().slice(0, 10) });
        setTxnStatus("已记录");
      } else {
        setTxnStatus(d.error || "未配置数据库，无法保存");
      }
    } catch (e) {
      setTxnStatus("保存失败：" + e.message);
    }
    setTimeout(() => setTxnStatus(""), 4000);
  }

  async function deleteTransaction(symbol, id) {
    try {
      const res = await fetch("/api/positions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol, id }),
      });
      const d = await res.json();
      if (d.ok) setPositions((p) => ({ ...p, [symbol]: d.transactions }));
    } catch (e) {}
  }

  function positionSummary(symbol) {
    const txns = positions[symbol] || [];
    let shares = 0, cost = 0;
    const realized = [];
    let realizedPnl = 0;
    for (const t of txns) {
      if (t.type === "buy") {
        cost += t.price * t.shares;
        shares += t.shares;
      } else {
        const avgCostBefore = shares > 0 ? cost / shares : 0;
        realizedPnl += (t.price - avgCostBefore) * t.shares;
        cost -= avgCostBefore * t.shares;
        shares -= t.shares;
      }
    }
    const avgCost = shares > 0 ? cost / shares : null;
    return { txns, shares, avgCost, realizedPnl };
  }

  const [selectedPatternType, setSelectedPatternType] = useState(null);
  const [folders, setFolders] = useState([{ id: "default", name: "我的自选", symbols: [] }]);
  const [alerts, setAlerts] = useState([]);
  const [alertEmail, setAlertEmail] = useState("");
  const [alertEnabled, setAlertEnabled] = useState(false);
  const [alertStatus, setAlertStatus] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState("watchlist");

  useEffect(() => {
    loadWatchlistServer().then((f) => { if (f) setFolders(f); });
    fetch("/api/alert-settings").then((r) => r.json()).then((d) => {
      if (d.ok !== false) { setAlertEmail(d.email || ""); setAlertEnabled(!!d.enabled); }
    }).catch(() => {});
    refreshAlerts();
  }, []);

  function refreshAlerts() {
    fetch("/api/alerts").then((r) => r.json()).then((d) => setAlerts(d.alerts || [])).catch(() => {});
  }

  function updateFolders(next) {
    setFolders(next);
    saveWatchlistServer(next);
  }

  async function saveAlertSettings() {
    setAlertStatus("保存中...");
    try {
      const res = await fetch("/api/alert-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: alertEmail, enabled: alertEnabled }),
      });
      const d = await res.json();
      setAlertStatus(d.ok === false ? "未配置数据库，暂时无法保存（见下方说明）" : "已保存");
    } catch (e) {
      setAlertStatus("保存失败：" + e.message);
    }
  }

  useEffect(() => {
    const tick = () => setClock(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      const r = JSON.parse(localStorage.getItem("recent-symbols") || "[]");
      setRecent(r);
    } catch (e) {}
  }, []);

  function saveRecent(sym) {
    const list = [sym, ...recent.filter((s) => s !== sym)].slice(0, 8);
    setRecent(list);
    try { localStorage.setItem("recent-symbols", JSON.stringify(list)); } catch (e) {}
  }

  async function runAnalysis(rawSym) {
    const symbol = (rawSym || symbolInput).trim().toUpperCase();
    if (!symbol) return;
    setLoading(true);
    setData(null);
    setStatusErr(false);
    setStatus(`正在获取 ${symbol} 数据...`);
    try {
      const res = await fetch(`/api/analyze?symbol=${encodeURIComponent(symbol)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "请求失败");
      setData(json);
      setLastFetch(Date.now()); lastFetchRef.current = Date.now();
      loadPositions(json.symbol);
      setStatus("");
      saveRecent(symbol);
    } catch (e) {
      setStatusErr(true);
      setStatus(`获取失败：${e.message}`);
    } finally {
      setLoading(false);
    }
  }

  // 美股盘中（美东 9:30–16:00 周一至周五）；加密货币/外汇24小时都算开盘
  function isLive(sym) {
    if (/-USD$|=X$/.test(sym || "")) return true;
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
      const g = (t) => parts.find((p) => p.type === t).value;
      const mins = (parseInt(g("hour"), 10) % 24) * 60 + parseInt(g("minute"), 10);
      return !["Sat", "Sun"].includes(g("weekday")) && mins >= 570 && mins < 960;
    } catch (e) { return true; }
  }
  // 静默刷新：不清空页面，只换数据；放大/平移的位置保持不变
  async function silentRefresh(sym) {
    if (!sym) return;
    setRefreshing(true);
    try {
      const res = await fetch(`/api/analyze?symbol=${encodeURIComponent(sym)}&_t=${Date.now()}`);
      const json = await res.json();
      if (res.ok) {
        setData((prev) => (prev && prev.symbol === json.symbol ? json : prev));
        setLastFetch(Date.now()); lastFetchRef.current = Date.now();
      }
    } catch (e) { /* 网络抖动就等下一轮 */ }
    setRefreshing(false);
  }
  const liveSym = data ? data.symbol : null;
  useEffect(() => {
    if (appTab !== "stock" || !liveSym || hz !== "day" || stockSub !== "analysis") return;
    const tick = () => { if (!document.hidden && isLive(liveSym)) silentRefresh(liveSym); };
    // 切到日内、或从后台切回来时，如果数据超过20秒就立刻更新一次
    if (Date.now() - lastFetchRef.current > 20000) tick();
    const id = setInterval(tick, 45000);
    const vis = () => { if (!document.hidden && Date.now() - lastFetchRef.current > 20000) tick(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", vis); };
  }, [appTab, hz, stockSub, liveSym]);

  const tf = data ? data.timeframes[tab] : null;
  const isDayTab = tab === "day";
  const dayUnavailable = isDayTab && tf && tf.available === false;
  const actionableBuyPatterns = data ? (data.chartPatterns?.buyPatterns || []).filter((p) => p.fired) : [];
  const actionableWarnPatterns = data ? (data.chartPatterns?.warnPatterns || []).filter((p) => p.fired) : [];

  async function askClaude() {
    if (!data || !data.horizons) return;
    const lines = [];
    lines.push(`股票：${data.symbol}（${data.name}）`);
    lines.push(`现价：$${fmt(data.price)}，今日 ${fmtPct(data.dayChangePct)}，本月 ${fmtPct(data.mtdPct)}，今年 ${fmtPct(data.ytdPct)}`);
    lines.push(`时间：${new Date(data.marketTime).toLocaleString("zh-CN")}（${data.dataDelayNote}）`);
    [["day", "日内(5分钟线)"], ["swing", "波段(日线)"], ["long", "长线(周线)"]].forEach(([k, label]) => {
      const v = data.horizons[k];
      lines.push("");
      if (!v || !v.available) { lines.push(`【${label}】暂无数据`); return; }
      lines.push(`【${label}】结构：${v.structure.label}（${v.structure.modeText}）`);
      v.structure.reasons.forEach((r) => lines.push(`- ${r}`));
      v.volume.notes.forEach((r) => lines.push(`- 量价：${r}`));
      const lv = v.overlays.levels.map((l) => `${l.kind === "support" ? "支撑" : "压力"} $${fmt(l.price)}`).join("，");
      if (lv) lines.push(`- 关键位：${lv}`);
      if (v.overlays.platform) lines.push(`- 平台：$${fmt(v.overlays.platform.bottom)}–$${fmt(v.overlays.platform.top)}（${v.overlays.platform.bars}根，${{ inside: "仍在平台内", up: "已向上突破", down: "已向下跌破" }[v.overlays.platform.status]}）`);
      v.overlays.lines.forEach((l) => lines.push(`- ${l.label}：现在约 $${fmt(l.y2)}`));
      lines.push(`- 建议：${v.advice.verdict}。${v.advice.headline}` + (v.advice.entry ? `（买点 $${fmt(v.advice.entry)}，止损 $${fmt(v.advice.stop)}，目标 $${fmt(v.advice.target)}）` : ""));
      (v.advice.gapNotes || []).forEach((g) => lines.push(`- ${g}`));
    });
    const quantSig = data.quantSignalsToday || [];
    if (quantSig.length) {
      lines.push("");
      lines.push("今日触发的量化信号：");
      quantSig.forEach((s2) => lines.push(`- ${s2.strategy}：买 $${fmt(s2.buy)}，止损 $${fmt(s2.stop)}，目标 $${fmt(s2.target)}`));
    }
    lines.push("");
    lines.push("以上是我的股票分析工具给出的数据，请结合这些信息帮我分析一下。");
    const summary = lines.join("\n");
    try {
      await navigator.clipboard.writeText(summary);
      setAskClaudeStatus("已复制分析摘要，Claude 已在新标签页打开，直接粘贴（Ctrl/Cmd+V）提问即可");
    } catch (e) {
      setAskClaudeStatus("复制失败，请手动截图或复制页面内容");
    }
    window.open("https://claude.ai/new", "_blank");
    setTimeout(() => setAskClaudeStatus(""), 6000);
  }

  return (
    <div className="wrap">
      <Head><title>股票量价分析终端</title></Head>
      <header>
        <button className="hamburgerBtn" onClick={() => setDrawerOpen(true)} aria-label="菜单">☰</button>
        <h1>{tr(lang, "量价分析终端 · US", "Price/Volume Terminal · US")}</h1>
        <button className="langToggleBtn" onClick={toggleLang} aria-label="Toggle language">{lang === "zh" ? "EN" : "中"}</button>
        <div className="clock">{clock} ({tr(lang, "本地", "local")})</div>
      </header>

      <div className="mainTabs appTopTabs">
        <button className={appTab === "stock" ? "active" : ""} onClick={() => setAppTab("stock")}>{tr(lang, "个股分析", "Stock")}</button>
        <button className={appTab === "market" ? "active" : ""} onClick={() => setAppTab("market")}>{tr(lang, "市场温度", "Market")}</button>
        <button className={appTab === "screener" ? "active" : ""} onClick={() => setAppTab("screener")}>{tr(lang, "Screener", "Screener")}</button>
        <button className={appTab === "quant" ? "active" : ""} onClick={() => setAppTab("quant")}>{tr(lang, "量化交易", "Quant")}</button>
      </div>

      {appTab === "market" && <MarketTempTab lang={lang} focus={mktFocus} onPickSymbol={(sym) => { setAppTab("stock"); setSymbolInput(sym); runAnalysis(sym); }} />}
      {appTab === "screener" && <ScreenerTab quant={quant} lang={lang} onGoSector={(f) => { setMktFocus({ ...f, n: Date.now() }); setAppTab("market"); }} onPickSymbol={(sym) => { setAppTab("stock"); setSymbolInput(sym); runAnalysis(sym); }} />}
      {appTab === "quant" && (
        <QuantTab quant={quant} quantPrices={quantPrices} quantCharts={quantCharts} onRefresh={loadQuant} onAdjustCapital={adjustQuantCapital} onReset={resetQuantAccount} onDeleteCampaign={deleteQuantCampaign} quantStatus={quantStatus} currentSymbol={data ? data.symbol : null} onToggleList={toggleQuantList} lang={lang} />
      )}

      {appTab === "stock" && (<>
      {drawerOpen && (
        <div className="drawerOverlay" onClick={() => setDrawerOpen(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawerTabs">
              <button className={drawerTab === "watchlist" ? "active" : ""} onClick={() => setDrawerTab("watchlist")}>{tr(lang, "自选股", "Watchlist")}</button>
              <button className={drawerTab === "quant" ? "active" : ""} onClick={() => setDrawerTab("quant")}>{tr(lang, "量化候选池", "Quant Pool")}</button>
              <button className={drawerTab === "alerts" ? "active" : ""} onClick={() => setDrawerTab("alerts")}>{tr(lang, "预警提醒", "Alerts")}</button>
              <button className={drawerTab === "cheatsheet" ? "active" : ""} onClick={() => setDrawerTab("cheatsheet")}>策略手册</button>
              <button className="drawerClose" onClick={() => setDrawerOpen(false)}>✕</button>
            </div>
            <div className="drawerBody">
              {drawerTab === "cheatsheet" && <StrategyCheatSheet />}
              {drawerTab === "watchlist" && (
                <Watchlist folders={folders} onPick={(s) => { setSymbolInput(s); runAnalysis(s); setDrawerOpen(false); }} onChange={updateFolders} currentSymbol={data ? data.symbol : null} />
              )}
              {drawerTab === "quant" && (
                <div className="watchlistBox">
                  <div className="watchlistHeader">
                    <span>量化候选池</span>
                    {data && (
                      <button className="wlSmallBtn" onClick={() => toggleQuantList(data.symbol)}>
                        {quant && quant.list.includes(data.symbol) ? `− 移除 ${data.symbol}` : `+ 加入 ${data.symbol}`}
                      </button>
                    )}
                  </div>
                  <div className="note">这里的股票会被"模拟量化"的策略引擎自动扫描交易。点上面的按钮把当前正在看的股票加进来，或点下面每个代码旁边的 × 移除。</div>
                  <div className="wlSymbols" style={{ marginTop: 10 }}>
                    {(!quant || quant.list.length === 0) && <span className="wlEmpty">候选池是空的</span>}
                    {quant && quant.list.map((s) => (
                      <span key={s} className="wlChip">
                        <span onClick={() => { setSymbolInput(s); runAnalysis(s); setDrawerOpen(false); }}>{s}</span>
                        <i onClick={() => toggleQuantList(s)}>×</i>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {drawerTab === "alerts" && (
                <div className="watchlistBox">
                  <div className="watchlistHeader">
                    <span>预警提醒</span>
                    <button className="wlSmallBtn" onClick={refreshAlerts}>刷新</button>
                  </div>
                  <div className="alertSettingsRow">
                    <input
                      className="alertEmailInput"
                      placeholder="提醒邮箱地址（发给你自己，需要先填这里）"
                      value={alertEmail}
                      onChange={(e) => setAlertEmail(e.target.value)}
                    />
                    <label className="alertToggle">
                      <input type="checkbox" checked={alertEnabled} onChange={(e) => setAlertEnabled(e.target.checked)} />
                      开启邮件提醒
                    </label>
                    <button className="wlSmallBtn" onClick={saveAlertSettings}>保存</button>
                  </div>
                  {alertStatus && <div className="note">{alertStatus}</div>}
                  <div className="note">
                    触发规则：只扫描"自选股"里的代码；命中经典买法（ID/TR/VCP/动量/52周新高）或经典形态"已确认"（价格放量突破关键位）时触发一条提醒，同一支股票同一种信号3天内不会重复提醒。开启邮件后会同步发到你的邮箱。
                  </div>
                  <div className="alertList">
                    {alerts.length === 0 && <div className="wlEmpty">暂无触发记录</div>}
                    {alerts.map((a, i) => {
                      const isSell = a.kind === "sell";
                      return (
                        <div
                          key={i}
                          className={"signalCard clickable " + (isSell ? "down" : "buy")}
                          onClick={() => { setSymbolInput(a.symbol); runAnalysis(a.symbol); setDrawerOpen(false); }}
                        >
                          <div className="signalName">{isSell ? "⚠️ 持仓卖出信号 · " : ""}{a.symbol} · {a.type}</div>
                          <div className="signalRow"><span>触发时价格</span><span>${fmt(a.price)}</span></div>
                          {isSell ? (
                            <div className="signalRow"><span>止损/关键位</span><span>${fmt(a.stop)}</span></div>
                          ) : (
                            <div className="signalRow"><span>买入 / 止损 / 目标</span><span>${fmt(a.buy)} / ${fmt(a.stop)} / ${fmt(a.target)}</span></div>
                          )}
                          <div className="signalRow"><span>时间</span><span>{new Date(a.at).toLocaleString("zh-CN")}</span></div>
                          <div className="note">点击查看这支股票的完整分析</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="search-row">
        <input
          id="symbolInput"
          placeholder="输入代码 如 AAPL"
          value={symbolInput}
          onChange={(e) => setSymbolInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runAnalysis()}
          autoCapitalize="characters"
          autoComplete="off"
        />
        <button id="goBtn" onClick={() => runAnalysis()} disabled={loading}>分析</button>
      </div>
      <div className="recent">
        {recent.map((s) => (
          <button key={s} onClick={() => { setSymbolInput(s); runAnalysis(s); }}>{s}</button>
        ))}
      </div>

      {status && <div className={"status" + (statusErr ? " err" : "")}>{status}</div>}

      {data && (
        <div>
          <div className="priceHead">
            <div>
              <div className="symRow">
                <span className="sym">{data.symbol}</span>
                <button
                  className={"iconToggleBtn" + (folders.some((f) => f.symbols.includes(data.symbol)) ? " on" : "")}
                  title="自选"
                  onClick={() => {
                    const has = folders.some((f) => f.symbols.includes(data.symbol));
                    const next = has
                      ? folders.map((f) => ({ ...f, symbols: f.symbols.filter((s) => s !== data.symbol) }))
                      : folders.map((f, i) => (i === 0 ? { ...f, symbols: [...new Set([...f.symbols, data.symbol])] } : f));
                    updateFolders(next);
                  }}
                >⭐</button>
                <button className={"iconToggleBtn" + (quant && quant.list.includes(data.symbol) ? " on" : "")} title="量化" onClick={() => toggleQuantList(data.symbol)}>🤖</button>
              </div>
              <div className="name">{data.name}</div>
              {(() => {
                const si = sectorInfoOf(data.symbol);
                if (!si.etf && si.themes.length === 0) return null;
                const go = (f) => { setMktFocus({ ...f, n: Date.now() }); setAppTab("market"); };
                return (
                  <div className="sectorChips">
                    {si.etf && <span className="sectorChip" onClick={() => go({ kind: "industry", symbol: si.etf })}>{si.sec} · {si.etf} ›</span>}
                    {si.themes.map((t) => <span key={t.id} className="sectorChip theme" onClick={() => go({ kind: "theme", id: t.id })}>{t.name.split(" ")[0]} ›</span>)}
                  </div>
                );
              })()}
            </div>
            <div className="px">
              <div className="val">${fmt(data.price)}</div>
              <div className="chgRow">
                <span className={"chg " + (data.dayChangePct >= 0 ? "up" : "down")}>今日 {fmtPct(data.dayChangePct)}</span>
                <span className={"chg " + (data.mtdPct >= 0 ? "up" : "down")}>本月 {fmtPct(data.mtdPct)}</span>
                <span className={"chg " + (data.ytdPct >= 0 ? "up" : "down")}>今年 {fmtPct(data.ytdPct)}</span>
              </div>
            </div>
          </div>
          <div className="delayNote">{data.exchange} · {new Date(data.marketTime).toLocaleString("zh-CN")} · {data.dataDelayNote}</div>

          <button className="askClaudeBtn" onClick={askClaude}>💬 复制分析摘要 + 问 Claude</button>
          {askClaudeStatus && <div className="note" style={{ marginBottom: 10 }}>{askClaudeStatus}</div>}

          <div className="stockSubTabs">
            <button className={stockSub === "analysis" ? "active" : ""} onClick={() => setStockSub("analysis")}>分析</button>
            <button className={stockSub === "position" ? "active" : ""} onClick={() => setStockSub("position")}>持仓</button>
          </div>
          {stockSub === "position" ? (
            <AnalysisTab
              data={data}
              tf={data.timeframes.swing}
              summary={positionSummary(data.symbol)}
              txnForm={txnForm}
              setTxnForm={setTxnForm}
              onAdd={() => addTransaction(data.symbol)}
              onDelete={(id) => deleteTransaction(data.symbol, id)}
              txnStatus={txnStatus}
              chartMode={chartMode}
              setChartMode={setChartMode}
              lang={lang}
            />
          ) : (
            <StockView data={data} lang={lang} hz={hz} setHz={setHz} live={{ open: isLive(data.symbol), last: lastFetch, busy: refreshing, onRefresh: () => silentRefresh(data.symbol) }} />
          )}
        </div>
      )}
      </>)}

      <div className="disclaimer">数据来自 Yahoo Finance（延迟数据，非投资建议）。形态/阶段/日内判断为规则算法近似，请结合自身判断与风险管理。</div>
    </div>
  );
}
