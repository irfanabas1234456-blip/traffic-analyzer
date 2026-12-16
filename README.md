# Traffic Analyzer

Static dashboard (`index.html`) + one serverless function (`api/analyze.js`).

## Deploy (free)
1. Upload this whole folder to a GitHub repo (keep the `api` folder and `vercel.json`).
2. vercel.com > Add New > Project > import the repo > Framework "Other" > Deploy.
3. Add the token: Project > Settings > Environment Variables > `APIFY_TOKEN` = your Apify API token
   (Apify Console > Settings > API & Integrations). Then Redeploy.

Without the token the dashboard shows demo data. With it, each new domain uses Apify credit
(Free plan: $5/month); results are cached for 24 hours.

Data source: Similarweb public estimates via the Apify actor `lagenuina_agency/similarweb-scraper`.
Only the last 3 months, up to 5 keywords. DR, per-page traffic and Top Articles are not available.
