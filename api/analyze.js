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

module.exports = async (req, res) => {
  const host = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return res.status(400).json({ error: "Sahi domain likhein" });
  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });
  const domain = rootOf(host);
  const t0 = Date.now();
  try {
    let item, raw = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt && Date.now() - t0 > 20000) break; // no time left for a retry
      const r = await fetch(`https://api.apify.com/v2/acts/${ACTOR}/run-sync-get-dataset-items?timeout=${attempt ? 30 : 55}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ targets: [domain] })
      });
      raw = await r.text();
      if (!r.ok) return res.status(502).json({ error: `Apify ${r.status}: ${raw.slice(0, 200)}` });
      item = JSON.parse(raw)[0];
      if (item && (item.visits != null || item.organicTraffic != null)) {
        res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
        return res.status(200).json({ _source: "ahrefs", domain, item });
      }
    }
    return res.status(422).json({ error: `${domain} ka traffic data actor se nahi mila. Actor ka jawab: ${raw.slice(0, 400)}` });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
