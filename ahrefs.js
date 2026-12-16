// Shows Ahrefs results on the existing dashboard. Load after the main script.
(function () {
  const previous = fromApify;
  const num = v => typeof v === "number" && isFinite(v) ? v : null;
  const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] != null) return o[k]; return null; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const show = v => v == null ? "—" : K(Math.round(v));
  const COLORS = ["#2563eb", "#f59e0b", "#d946ef", "#10b981", "#64748b"];
  const NAMES = { search: "Organic search", direct: "Direct", referral: "Referral", social: "Social", llm: "AI assistants", email: "Email", paid: "Paid" };
  const region = c => { try { return c.length === 2 ? RN.of(c.toUpperCase()) : c; } catch (e) { return c; } };

  fromApify = function (j, domain) {
    if (j._source !== "ahrefs") return previous(j, domain);
    const it = j.item, visits = num(it.visits), dr = num(it.domainRating), value = num(it.trafficValueUsd);

    let channels = (it.trafficChannels || []).filter(c => c && typeof c === "object").map(c => {
      const n = String(pick(c, "channel", "name", "type", "source") || "");
      return { name: NAMES[n.toLowerCase()] || n, share: num(pick(c, "share", "sharePercent", "percent", "percentage")), visits: num(pick(c, "visits", "traffic")) };
    }).filter(c => c.name);
    const total = channels.reduce((a, c) => a + (c.visits || 0), 0);
    channels.forEach(c => { if (c.share == null && total && c.visits != null) c.share = c.visits / total * 100; });
    channels = channels.filter(c => c.share != null);
    const sum = channels.reduce((a, c) => a + c.share, 0);
    if (sum > 0 && sum <= 1.5) channels.forEach(c => c.share *= 100);

    let organic = num(it.organicTraffic);
    const search = channels.find(c => /organic/i.test(c.name));
    if (organic == null && search) organic = search.visits != null ? search.visits : visits != null ? visits * search.share / 100 : null;

    const fromOrganic = num(it.organicTraffic) != null;
    const history = ((fromOrganic ? it.trafficHistory12Months : it.visitsHistory) || []).map(h => typeof h === "number" ? { v: h, m: "" } :
      { v: num(pick(h, ...(fromOrganic ? ["organicTraffic", "organic", "traffic"] : ["visits", "value", "traffic"]))), m: String(pick(h, "month", "date") || "").slice(0, 7) }).filter(h => h.v != null);
    const series = history.map(h => h.v);

    let countries = (it.topVisitorCountries || []).map(c => typeof c === "string" ? { code: c, share: null } :
      { code: pick(c, "country", "code", "countryCode"), share: num(pick(c, "share", "sharePercent", "percent", "percentage")) });
    const ct = it.countryTraffic;
    if (ct) {
      const list = (Array.isArray(ct) ? ct.map(c => [pick(c, "country", "code", "countryCode"), c]) : Object.entries(ct))
        .map(([code, v]) => ({ code, v: num(v) != null ? v : num(pick(v, "traffic", "visits", "organicTraffic", "organic")) }))
        .filter(c => c.code && c.v > 0).sort((a, b) => b.v - a.v);
      const all = list.reduce((a, c) => a + c.v, 0);
      if (all) countries = list.map(c => ({ code: c.code, share: c.v / all * 100 }));
    }
    countries = countries.filter(c => c.code).slice(0, 5);

    const main = visits != null ? visits : organic;
    const d = { domain: j.domain, visits: series, organic: fromOrganic ? series : series.map(() => 0),
      labels: history.map(h => /^\d{4}-\d{2}$/.test(h.m) ? MONTHS[+h.m.slice(5) - 1] : ""), end: main || 0, noChart: !series.length };
    const money = value == null ? "—" : "$" + K(Math.round(value));
    d.kpis = [["👥", "Total Visits", show(visits)], ["📈", "Organic Traffic", show(organic)], ["💰", "Traffic Value", money], ["🙋", "Unique Visitors", show(num(it.uniqueVisitors))], ["🛡️", "DR", dr == null ? "—" : Math.round(dr)]]
      .map((x, i) => [x[0], x[1], x[2], null, "k" + i, COLORS[i]]);
    d.ins = d.kpis.map(k => [k[0], k[1], k[2], null, k[5]]);
    const ring = (title, label, rows) => [title, rows.length ? Math.round(rows[0][1]) + "%" : "—", rows.length ? esc(rows[0][0]) : label,
      rows.slice(0, 4).map((r, i) => [esc(r[0]), Math.round(r[1]), COLORS[i]])];
    const chRows = channels.slice().sort((a, b) => b.share - a.share);
    d.donuts = [ring("Traffic Channels", "No data", chRows.map(c => [c.name, c.share])),
      ring("Country Share", "No data", countries.filter(c => c.share != null).map(c => [region(c.code), c.share]))];
    d.pt = { title: "Overview", head: ["Metric", "Value", ""], rows: [["Page views", show(num(it.pageViews))], ["Traffic value", money], ["Domain Rating", dr == null ? "—" : Math.round(dr)]] };
    d.kt = { head: "Position", rows: (it.topKeywords || []).slice(0, 5).map(k => [esc(k.keyword), show(num(pick(k, "searchVolume", "volume"))), k.position != null ? "#" + Number(k.position) : "-", ""]) };
    d.cl = countries.map(c => [esc(region(c.code)), c.share == null ? 0 : c.share.toFixed(1), FLAG(c.code)]);
    d.al = { title: "Traffic Channels", rows: chRows.map(c => [esc(c.name), Math.round(c.share) + "%"]) };
    setTimeout(() => { document.querySelector("#note").textContent = `Ahrefs estimate (via Apify) for "${d.domain}". Ye andaza hai, site ke Analytics ke asal numbers nahi.`; });
    return d;
  };
})();
