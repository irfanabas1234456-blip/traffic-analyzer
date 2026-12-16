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

// Small sites: Ahrefs live check gives visits only. Fill DR / organic / keywords from the
// sian.agency actor (Google-search based estimate, per market). Costs ~$0.04 per market.
const SEARCH_ACTOR = "sian.agency~similarweb-website-traffic-scraper";
async function searchFill(domain, token) {
  const markets = (process.env.SEARCH_MARKETS || "US,GB,IN,PK").split(",").map(x => x.trim()).filter(Boolean);
  const rows = await Promise.all(markets.map(async market => {
    try {
      const r = await fetch(`https://api.apify.com/v2/acts/${SEARCH_ACTOR}/run-sync-get-dataset-items?timeout=60`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ operation: "trafficEstimates", domain, market })
      });
      if (!r.ok) return null;
      const items = JSON.parse(await r.text());
      const it = Array.isArray(items) ? items[0] : null;
      return it ? { market, total: Number(it.totalMonthlyVisits) || 0, organic: Number(it.organicMonthlyVisits) || 0, kw: Number(it.organicKeywordCount) || 0, da: it.domainAuthority != null ? Number(it.domainAuthority) : null } : null;
    } catch (e) { return null; }
  }));
  const ok = rows.filter(Boolean);
  if (!ok.length) return null;
  const organic = ok.reduce((t, m) => t + m.organic, 0);
  const da = ok.map(m => m.da).filter(x => x != null && isFinite(x));
  return {
    totalVisits: ok.reduce((t, m) => t + (m.total || m.organic), 0),
    organicTraffic: organic,
    organicKeywords: Math.max(0, ...ok.map(m => m.kw)),
    domainRating: da.length ? Math.max(...da) : null,
    countryTraffic: ok.filter(m => m.organic > 0).sort((a, b) => b.organic - a.organic)
      .map(m => ({ country: m.market, organicTraffic: m.organic, sharePercent: organic ? +(m.organic / organic * 100).toFixed(1) : 0 })),
    _enriched: ok.map(m => m.market).join(",")
  };
}

// Ahrefs Domain Rating (cheap and fast: ~$0.0005 per domain).
const DR_ACTOR = "datascraperes~bulk-domain-rating-checker";
async function callDR(domain, token) {
  try {
    const r = await fetch(`https://api.apify.com/v2/acts/${DR_ACTOR}/run-sync-get-dataset-items?timeout=60`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ targets: [domain] })
    });
    if (!r.ok) return null;
    const items = JSON.parse(await r.text());
    const v = Array.isArray(items) && items[0] ? Number(items[0].domainRating) : NaN;
    return isFinite(v) ? v : null;
  } catch (e) { return null; }
}

// ---- Limits + saved results (Upstash Redis, free). Without it the tool still works, no limits. ----
function redisClient() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const tk = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !tk) return null;
  return async cmd => {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j.result;
  };
}

// One user (browser id) may check DAILY_LIMIT new domains per day. Checked-before domains are free.
async function admit(rd, domain, cid, ip, day) {
  const PER = Number(process.env.DAILY_LIMIT) || 8;
  const PER_IP = Number(process.env.IP_DAILY_LIMIT) || 40;
  const GLOBAL = Number(process.env.GLOBAL_DAILY_MAX) || 20;
  try {
    const uk = "lim:" + (cid || ip || "anon") + ":" + day, ik = "ip:" + ip + ":" + day, gk = "glob:" + day;
    if (await rd(["SISMEMBER", uk, domain])) return { ok: true };
    if ((await rd(["SCARD", uk])) >= PER)
      return { ok: false, msg: `Aaj ki limit poori ho gayi: ek din mein sirf ${PER} nayi domains check ho sakti hain. Pehle check ki hui domains dobara free khulti hain. Kal dobara koshish karein.` };
    if (ip && (await rd(["SCARD", ik])) >= PER_IP && !(await rd(["SISMEMBER", ik, domain])))
      return { ok: false, msg: "Is network se aaj bohat zyada checks ho chuke hain. Kal dobara koshish karein." };
    if ((Number(await rd(["GET", gk])) || 0) >= GLOBAL)
      return { ok: false, msg: "Aaj is tool ki total limit poori ho gayi. Pehle check ki hui domains free hain, nayi domains kal check karein." };
    const added = await rd(["SADD", uk, domain]);
    await rd(["EXPIRE", uk, 172800]);
    if (ip) { await rd(["SADD", ik, domain]); await rd(["EXPIRE", ik, 172800]); }
    if (added === 1) { await rd(["INCR", gk]); await rd(["EXPIRE", gk, 172800]); }
    return { ok: true };
  } catch (e) { return { ok: true }; } // Redis problem: never block the user
}

// Convert the Ahrefs actor's answer into the Similarweb-style shape the dashboard reads.
function toDashboard(domain, a) {
  const num = v => (typeof v === "number" && isFinite(v) ? v : 0);
  const visits = num(a.visits);
  const est = {};
  (a.visitsHistory || []).forEach(h => { if (h && h.month) est[h.month + "-01"] = num(h.visits); });
  if (!Object.keys(est).length && a.dataMonth) est[a.dataMonth + "-01"] = visits;

  const map = { direct: "Direct", search: "SearchOrganic", referral: "Referrals", social: "SocialOrganic", llm: "GenAi" };
  const ch = a.trafficChannels || [];
  const total = ch.reduce((t, c) => t + num(c.visits), 0);
  const sources = {};
  if (total > 0) ch.forEach(c => {
    const k = map[String(c.channel).toLowerCase()] || c.channel;
    sources[k] = (sources[k] || 0) + num(c.visits) / total;
  });

  // Shares per country: Ahrefs gives them for organic search traffic only.
  const countries = (a.countryTraffic || []).map(c => ({ CountryCode: c.country, Value: num(c.sharePercent) / 100 }));
  const kws = a.topKeywords || [];

  return Object.assign({}, a, {
    domain,
    title: a.siteTitle || domain,
    description: "",
    visits,
    estimatedMonthlyVisits: est,
    trafficSources: sources,
    topCountryShares: countries,
    topKeywords: kws.map(k => ({ name: k.keyword, esitmatedValue: num(k.traffic), cpc: null })),
    keywordVolumes: kws.map(k => ({ name: k.keyword, volume: num(k.volume) })),
    globalRank: a.trafficRank || null,
    pagesPerVisit: visits && a.pageViews ? num(a.pageViews) / visits : null,
    dataAvailable: true,
    snapshotDate: (a.dataMonth || "") + "-01T00:00:00+00:00"
  });
}

module.exports = async (req, res) => {
  const domain = String(req.query.domain || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain))
    return res.status(400).json({ error: "Sahi domain likhein, jaise example.com" });

  const token = process.env.APIFY_TOKEN;
  if (!token) return res.status(503).json({ code: "NO_TOKEN", error: "APIFY_TOKEN set nahi hai" });

  const rd = redisClient();
  if (rd && !req.query.raw) {
    const day = new Date().toISOString().slice(0, 10);
    const cid = String(req.headers["x-client-id"] || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 64);
    const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    // 1) Checked before: free and instant, no limit counted.
    try {
      const c = await rd(["GET", "res:" + domain]);
      if (c) {
        const o = JSON.parse(c); o._cached = true;
        res.setHeader("Cache-Control", "s-maxage=86400");
        return res.status(200).json(o);
      }
    } catch (e) {}
    // 2) New domain: count it against the daily limit.
    const adm = await admit(rd, domain, cid, ip, day);
    if (!adm.ok) { res.setHeader("Cache-Control", "no-store"); return res.status(429).json({ error: adm.msg }); }
  }

  // FAST mode (~10s): DR + Google-search estimate, shown first while the full Ahrefs check runs.
  if (req.query.fast) {
    const [dr, fill] = await Promise.all([callDR(domain, token), searchFill(domain, token)]);
    if (!fill && dr == null) return res.status(502).json({ error: "fast data nahi mila" });
    res.setHeader("Cache-Control", "s-maxage=3600");
    return res.status(200).json(Object.assign({ domain, _source: "fast", _fast: true, _enriched: fill ? fill._enriched : "" },
      fill ? { visits: fill.totalVisits, organicTraffic: fill.organicTraffic, organicKeywords: fill.organicKeywords, countryTraffic: fill.countryTraffic } : {},
      { domainRating: dr != null ? dr : fill ? fill.domainRating : null }));
  }

  const drP = callDR(domain, token);
  const result = await firstWithData(ACTORS.map(a => callActor(a, domain, token)));
  if (!result.ok) {
    const detail = ACTORS.map((a, i) => a.split("~")[0] + ": " + result.fails[i]).join(" | ");
    return res.status(502).json({ error: `${domain} ka traffic data nahi mila. ${detail}` });
  }
  const it = result.it;

  // Fill what the Ahrefs live check leaves empty for small sites.
  if (!(Number(it.domainRating) > 0)) { const dr = await drP; if (dr != null) it.domainRating = dr; }
  if (!(Number(it.organicKeywords) > 0) || !(it.countryTraffic || []).length) {
    const fill = await searchFill(domain, token);
    if (fill) {
      if (!(Number(it.organicKeywords) > 0)) it.organicKeywords = fill.organicKeywords;
      if (!(it.countryTraffic || []).length) it.countryTraffic = fill.countryTraffic;
      if (!(Number(it.domainRating) > 0) && fill.domainRating != null) it.domainRating = fill.domainRating;
      if (!(Number(it.organicTraffic) > 0)) it.organicTraffic = fill.organicTraffic;
      it._enriched = fill._enriched;
    }
  }
  // Real organic = the "search" channel of the Ahrefs live check.
  if (!(Number(it.organicTraffic) > 0) || it._enriched) {
    const sc = (it.trafficChannels || []).find(c => String(c.channel).toLowerCase() === "search");
    if (sc && Number(sc.visits) > 0) it.organicTraffic = Math.round(Number(sc.visits));
  }

  if (req.query.raw) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ _actor: ACTORS[result.i], raw: it });
  }
  const out = Object.assign(toDashboard(domain, it), { _source: "ahrefs", _actor: ACTORS[result.i] });
  if (rd) {
    const days = Number(process.env.RESULT_TTL_DAYS) || 7;
    try { await rd(["SET", "res:" + domain, JSON.stringify(out), "EX", days * 86400]); } catch (e) {}
  }
  res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=604800");
  return res.status(200).json(out);
};

module.exports._toDashboard = toDashboard;
