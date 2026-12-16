// /api/analyze?domain=example.com  (same Ahrefs actor as the Traffic SEO worker)
// Env var: APIFY_TOKEN
const ACTOR = "s_actors~ahrefs-traffic-checker";
const SHARED = ["blogspot.com", "wordpress.com", "github.io", "vercel.app", "netlify.app", "great-site.net", "wixsite.com", "pages.dev"];

function rootOf(host) {
  const p = host.split(".");
  if (p.length <= 2) return host;
  if (SHARED.includes(p.slice(-2).join(".")) || /^(co|com|org|net|gov|edu)$/.test(p[p.length - 2])) return p.slice(-3).join(".");
  return p.slice(-2).join(".");
}

// Both actors run together; the first one that has data wins.
const SOURCES = [
  { actor: ACTOR, input: d => ({ targets: [d] }),
    map: x => x && (x.visits != null || x.organicTraffic != null) ? x : null },
  { actor: "piotrv1001~ahrefs-traffic-scraper", input: d => ({ domains: [d], maxItems: 1, country: "us" }),
    map: x => x && x.organicTrafficMonthly != null ? {
      organicTraffic: x.organicTrafficMonthly,
      trafficValueUsd: x.trafficValueUsdMonthly,
      trafficHistory12Months: x.trafficHistory || [],
      topVisitorCountries: (x.topCountries || []).map(c => ({ country: c.country, share: c.sharePercent })),
      topKeywords: x.topKeywords || []
    } : null }
];

async function ask(source, domain, token) {
  const name = source.actor.split("~")[0];
  const r = await fetch(`https://api.apify.com/v2/acts/${source.actor}/run-sync-get-dataset-items?timeout=50`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(source.input(domain))
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`${name}: Apify ${r.status} ${raw.slice(0, 150)}`);
  const item = source.map(JSON.parse(raw)[0]);
  if (!item) throw new Error(`${name}: ${raw.slice(0, 200)}`);
  return item;
}

module.exports = async (req, res) => {
  const host = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return res.status(400).json({ error: "Sahi domain likhein" });
  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });
  const domain = rootOf(host);
  try {
    const item = await Promise.any(SOURCES.map(s => ask(s, domain, token)));
    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
    return res.status(200).json({ _source: "ahrefs", domain, item });
  } catch (e) {
    const why = (e.errors || [e]).map(x => x.message).join(" | ");
    return res.status(422).json({ error: `${domain} ka traffic data nahi mila. ${why}` });
  }
};
