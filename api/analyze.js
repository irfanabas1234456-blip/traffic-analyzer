// Vercel serverless function: /api/analyze?domain=example.com
// Needs env var APIFY_TOKEN (Vercel > Project > Settings > Environment Variables)
// Tries several Apify Similarweb actors one after another until one returns data.
const ACTORS = [
  "meka.im~similarweb-scraper",
  "lagenuina_agency~similarweb-scraper",
  "verbatim-labs~similarweb-traffic"
];

async function runActor(actor, domain, token) {
  const r = await fetch(
    `https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=25`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ domains: [domain], maxItems: 1, maxDomains: 1 })
    }
  );
  const text = await r.text();
  if (!r.ok) throw new Error(`Apify ${r.status}: ${text.slice(0, 120)}`);
  let items = [];
  try { items = JSON.parse(text); } catch (e) {}
  const it = items[0];
  if (!it) throw new Error("khali result");
  if (it.status === "error") throw new Error(String(it.error || it.message || "error row").slice(0, 120));
  if (it.status !== "no_data" && !it.estimatedMonthlyVisits && it.totalVisits == null)
    throw new Error("result ka format alag hai");
  return it;
}

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  const tried = [];
  for (const actor of ACTORS) {
    try {
      const item = await runActor(actor, domain, token);
      item._actor = actor;
      // Cache 24h on Vercel's edge so repeated lookups do not use Apify credit
      res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
      return res.status(200).json(item);
    } catch (e) {
      tried.push(actor + " -> " + e.message);
    }
  }
  return res.status(502).json({ error: "Kisi actor se data nahi mila", tried });
};
