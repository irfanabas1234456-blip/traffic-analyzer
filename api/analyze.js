// Vercel function: /api/analyze?domain=example.com
// Env: APIFY_TOKEN (required)
// Ahrefs scrapers need 30-60s per live check, so they get a 280s run timeout.
const ACTORS = [
  "s_actors~ahrefs-traffic-checker",
  "piotrv1001~ahrefs-traffic-scraper"
];
const RUN_TIMEOUT = 280; // seconds given to the Apify run

async function callActor(actor, domain, token) {
  const input = { domains: [domain], targets: [domain], urls: [domain], domain, maxItems: 1 };
  const r = await fetch(
    `https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=${RUN_TIMEOUT}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input)
    }
  );
  const text = await r.text();
  if (!r.ok) throw new Error(`Apify ${r.status}: ${text.slice(0, 150)}`);
  let items = [];
  try { items = JSON.parse(text); } catch (e) {}
  if (!Array.isArray(items) || !items[0]) throw new Error("khali result []");
  return items[0];
}

// Real data = at least one number > 0 anywhere in the result (strings/dates don't count).
function hasData(it) {
  const walk = v => {
    if (typeof v === "number") return v > 0;
    if (Array.isArray(v)) return v.some(walk);
    if (v && typeof v === "object") return Object.values(v).some(walk);
    return false;
  };
  return walk(it);
}

// First actor that returns real data wins.
function firstWithData(promises) {
  return new Promise(resolve => {
    const fails = new Array(promises.length).fill(null);
    let left = promises.length;
    promises.forEach((p, i) => {
      p.then(it => {
        if (hasData(it)) resolve({ ok: true, it, i });
        else { fails[i] = "data nahi"; if (--left === 0) resolve({ ok: false, fails }); }
      }).catch(e => {
        fails[i] = e.message; if (--left === 0) resolve({ ok: false, fails });
      });
    });
  });
}

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  const result = await firstWithData(ACTORS.map(a => callActor(a, domain, token)));
  if (!result.ok) {
    const detail = ACTORS.map((a, i) => a.split("~")[0] + ": " + result.fails[i]).join(" | ");
    return res.status(502).json({ error: `${domain} ka traffic data nahi mila. ${detail}` });
  }
  if (req.query.raw) {
    // Debug: /api/analyze?domain=x.com&raw=1 shows exactly what the actor returned (no cache).
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ _actor: ACTORS[result.i], raw: result.it });
  }
  const out = Object.assign({ domain }, result.it, { _source: "ahrefs", _actor: ACTORS[result.i] });
  res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
  return res.status(200).json(out);
};
