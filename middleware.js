// Password for the whole site (needed because Analytics data is private).
// Set DASH_PASSWORD in Vercel. Any username works.
export const config = { matcher: "/:path*" };

export default function middleware(request) {
  const password = process.env.DASH_PASSWORD;
  if (!password) return; // no password set: Analytics data stays blocked in api/analyze.js
  const [type, value] = (request.headers.get("authorization") || "").split(" ");
  if (type === "Basic" && value) {
    const decoded = atob(value);
    if (decoded.slice(decoded.indexOf(":") + 1) === password) return;
  }
  return new Response("Password chahiye", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Dashboard"' } });
}
