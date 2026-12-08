# Cloudflare Worker deployment

The site Worker serves the static homepage and API routes from
`homepage/_worker.js`.

## Statistics API

Create a Cloudflare KV namespace and bind it to the Worker as:

```text
STATS_KV
```

Create a secret named `STATS_SIGNING_SECRET` as well. The CLI first obtains a
short-lived challenge from `GET /api/stats/challenge`, then submits a fresh
random nonce to `POST /api/stats`. The HMAC challenge binds the request to the
client IP and expires after two minutes; the nonce is stored once and rejects
replays. Every fresh nonce counts as a run, including repeated runs from the
same IP on the same day. A per-IP hourly limit of 120 accepted runs remains as
an abuse safeguard.

The endpoint returns JSON containing `day`, `month`, and `total` counters. It
returns `503` when the KV or signing-secret binding is missing and `405` for
wrong methods. Reusing a nonce returns `409`; exceeding the hourly limit
returns `429`.
The CLI treats both cases as a non-fatal statistics failure.

## Notes

KV increments are read-modify-write operations and are therefore eventually
consistent across Workers. The counters are intended for approximate usage
statistics, not billing, security decisions, or exact accounting.
