const { createClient } = require("redis");

// Vercel's native Redis storage product hands you a standard REDIS_URL
// (TCP connection string), not an HTTP REST API — so we use node-redis here.
// The client is cached at module scope so warm serverless invocations reuse
// the same connection instead of reconnecting every request.
let clientPromise = null;

function getClient() {
  if (!process.env.REDIS_URL) return null;
  if (!clientPromise) {
    const client = createClient({ url: process.env.REDIS_URL });
    client.on("error", (err) => console.error("Redis Client Error", err));
    clientPromise = client.connect().then(() => client).catch((err) => {
      clientPromise = null; // allow retry on next call if the initial connect failed
      throw err;
    });
  }
  return clientPromise;
}

module.exports = { getClient };
