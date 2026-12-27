// pages/api/screener.js
// 选股器的存档（存在 Redis，手机电脑通用）：个人选股预设、量化选池（规则 + 当前名单）、是否自动喂给量化引擎。
//   GET                          → { presets, poolRule, pool, auto }
//   POST {action:"savePresets", presets:[{name, sel}]}
//   POST {action:"savePool", rule:{...}, rows:[指标行...]}   保存选池名单（记录新增/移出）
//   POST {action:"setAuto", auto:true|false}                 开=选池同步写进量化引擎的候选池 quant:list
const { getClient } = require("../../lib/store");
const { savePoolState } = require("../../lib/screenCore");

export default async function handler(req, res) {
  let client;
  try { client = await getClient(); } catch (e) { return res.status(200).json({ ok: false, reason: "redis-connect-failed", error: e.message }); }
  if (!client) return res.status(200).json({ ok: false, reason: "redis-not-configured" });
  try {
    if (req.method === "GET") {
      const [p, r, pool, auto] = await Promise.all([client.get("screener:presets"), client.get("screener:poolRule"), client.get("screener:pool"), client.get("screener:poolAuto")]);
      return res.status(200).json({ ok: true, presets: p ? JSON.parse(p) : [], poolRule: r ? JSON.parse(r) : null, pool: pool ? JSON.parse(pool) : null, auto: auto === "1" });
    }
    const body = req.body || {};
    if (body.action === "savePresets") {
      const presets = Array.isArray(body.presets) ? body.presets.filter((x) => x && x.name && x.sel).slice(0, 50) : [];
      await client.set("screener:presets", JSON.stringify(presets));
      return res.status(200).json({ ok: true, presets });
    }
    if (body.action === "savePool") {
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 300) : [];
      const { pool, auto } = await savePoolState(client, body.rule || {}, rows);
      return res.status(200).json({ ok: true, pool, auto });
    }
    if (body.action === "setAuto") {
      const auto = !!body.auto;
      await client.set("screener:poolAuto", auto ? "1" : "0");
      if (auto) {
        const poolRaw = await client.get("screener:pool");
        if (poolRaw) await client.set("quant:list", JSON.stringify(JSON.parse(poolRaw).symbols));
      }
      return res.status(200).json({ ok: true, auto });
    }
    return res.status(400).json({ ok: false, error: "unknown action" });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
