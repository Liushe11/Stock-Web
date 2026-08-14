const { getClient } = require("../../lib/store");

export default async function handler(req, res) {
  let client;
  try {
    client = await getClient();
  } catch (e) {
    return res.status(200).json({ alerts: [], error: e.message });
  }
  if (!client) return res.status(200).json({ alerts: [] });

  try {
    const raw = await client.lRange("alert:history", 0, 49);
    const alerts = (raw || []).map((r) => JSON.parse(r));
    return res.status(200).json({ alerts });
  } catch (err) {
    return res.status(200).json({ alerts: [], error: err.message });
  }
}
