# Cloudflare Worker deployment

The site Worker serves the static homepage and API routes from
`homepage/_worker.js`.

## Statistics API

Create a Cloudflare KV namespace and bind it to the Worker as:

```text
STATS_KV
```

`POST /api/stats` then records one run per Cloudflare client IP per UTC day.
The Worker stores only a SHA-256 digest of the client IP. It also applies an
hourly per-IP gate, so repeated requests do not continuously write counters.

The endpoint returns JSON containing `day`, `month`, and `total` counters. It
returns `503` when the KV binding is missing and `405` for non-POST requests.
The CLI treats both cases as a non-fatal statistics failure.

## Notes

KV increments are read-modify-write operations and are therefore eventually
consistent across Workers. The counters are intended for approximate usage
statistics, not billing, security decisions, or exact accounting.
