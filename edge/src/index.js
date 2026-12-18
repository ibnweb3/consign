// A short, stable address for Consign. It forwards every request to wherever the app is running right now
// (a tunnel to the distributor's machine). When the tunnel address changes, change UPSTREAM and redeploy; the public link stays the same.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    url.protocol = "https:";
    url.hostname = env.UPSTREAM;
    url.port = "";
    const headers = new Headers(request.headers);
    headers.delete("host");
    const upstream = new Request(url, { method: request.method, headers, body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body, redirect: "manual" });
    try {
      return await fetch(upstream);
    } catch {
      return new Response("Consign is offline right now. The distributor's computer is not connected. Please try again in a few minutes.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  },
};
