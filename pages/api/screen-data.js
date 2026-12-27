// pages/api/screen-data.js
// 选股器的数据：把股票宇宙分批算指标快照（每批40只），前端一批一批拉，拼成全量后在手机上直接筛选。
//   GET /api/screen-data?meta=1      → 宇宙概况（总数、批数、板块列表、概念列表）
//   GET /api/screen-data?batch=0     → 第0批的指标行
const { universe, universeMeta, computeRows, BATCH_SIZE } = require("../../lib/screenCore");

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  try {
    if (req.query.meta) {
      res.setHeader("Cache-Control", "s-maxage=3600");
      return res.status(200).json({ ok: true, ...universeMeta() });
    }
    const b = parseInt(req.query.batch, 10);
    const u = universe();
    if (isNaN(b) || b < 0 || b * BATCH_SIZE >= u.length) return res.status(400).json({ ok: false, error: "batch 超出范围" });
    const rows = await computeRows(u.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE), 10);
    res.setHeader("Cache-Control", "s-maxage=900, stale-while-revalidate=1800");
    return res.status(200).json({ ok: true, batch: b, requested: Math.min(BATCH_SIZE, u.length - b * BATCH_SIZE), rows });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || "选股数据获取失败" });
  }
}
