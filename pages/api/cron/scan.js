const { getClient } = require("../../../lib/store");
const { fetchYahoo, toSeries } = require("../../../lib/fetchYahoo");
const { analyzeStock } = require("../../../lib/analyze");
const { runQuantEngine } = require("../../../lib/quantEngine");

export const config = { maxDuration: 60 };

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
