// pages/api/cron/pool.js
// 每天开盘前自动更新量化选池：扫整个股票宇宙 → 用保存的选池规则筛 → 存名单（开了"自动喂给量化引擎"就同步写 quant:list）。
// 鉴权跟 cron/scan.js 一样（CRON_SECRET）。时间不够时会跳过剩下的批次，保留上一次名单，不会写一个残缺名单。
const { getClient } = require("../../../lib/store");
const { universe, computeRows, savePoolState, universeMeta, BATCH_SIZE } = require("../../../lib/screenCore");
const { buildFilters, applyFilters, DEFAULT_POOL_RULE } = require("../../../lib/screenFilters");

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  const valid = [process.env.CRON_SECRET, process.env.SCAN_SECRET].filter(Boolean);
  if (!valid.length || !valid.includes(token)) return res.status(401).json({ error: "unauthorized" });
  let client;
  try { client = await getClient(); } catch (e) { return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message }); }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });

  const started = Date.now();
  const u = universe();
  const rows = [];
  let done = 0;
  for (let i = 0; i < u.length; i += BATCH_SIZE) {
    if (Date.now() - started > 42000) break; // 留足余量写库
    rows.push(...(await computeRows(u.slice(i, i + BATCH_SIZE), 12)));
    done = Math.min(u.length, i + BATCH_SIZE);
  }
  if (done < u.length) return res.status(200).json({ ok: false, reason: "time-budget", scanned: done, total: u.length, note: "时间不够没扫完，保留上一次选池不变" });

  const ruleRaw = await client.get("screener:poolRule");
  const rule = ruleRaw ? JSON.parse(ruleRaw) : DEFAULT_POOL_RULE;
  const defs = buildFilters(universeMeta());
  const picked = applyFilters(rows, defs, rule).sort((a, b) => b.score - a.score).slice(0, 150);
  const { pool, auto } = await savePoolState(client, rule, picked);
  return res.status(200).json({ ok: true, scanned: rows.length, pool: pool.symbols.length, added: pool.added, removed: pool.removed, syncedToQuant: auto });
}
