// Last 24 hours of estimated installer clicks. Requires Zone Analytics Read on vaak.dev.
// Web Analytics page views, GitHub asset downloads and installations are separate metrics.
const { CLOUDFLARE_ZONE_ID: zoneTag, CLOUDFLARE_API_TOKEN: token } = process.env;
if (!zoneTag || !token) throw new Error("Set CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN for vaak.dev");

const end = Date.now();
const filter = {
  datetime_geq: new Date(end - 86400000).toISOString().slice(0, 19) + "Z",
  datetime_lt: new Date(end).toISOString().slice(0, 19) + "Z",
  requestSource: "eyeball",
  clientRequestHTTPHost_in: ["vaak.dev", "www.vaak.dev"],
  clientRequestHTTPMethodName: "GET",
  clientRequestPath_in: ["windows", "mac-apple-silicon", "mac-intel"].map(os => `/signals/download/${os}.txt`),
  edgeResponseStatus: 200,
};
const query = `query InstallerClicks($zoneTag: string, $filter: filter) {
  viewer {
    zones(filter: {zoneTag: $zoneTag}) {
      httpRequestsAdaptiveGroups(limit: 3, filter: $filter) {
        count
        dimensions { clientRequestPath }
      }
    }
  }
}`;
const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ query, variables: { zoneTag, filter } }),
});
if (!response.ok) throw new Error(`Cloudflare Analytics HTTP ${response.status}`);
const { data, errors } = await response.json();
if (errors?.length) throw new Error(errors.map(error => error.message).join(", "));
const rows = data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups;
if (!rows) throw new Error("No Cloudflare zone data returned. Check zone and permissions.");
console.log("Estimated installer clicks from sampled HTTP requests", filter.datetime_geq, "to", filter.datetime_lt);
console.table(rows.map(({ dimensions, count }) => ({ path: dimensions.clientRequestPath, requests: count })));
