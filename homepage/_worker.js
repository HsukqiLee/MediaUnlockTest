export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    const repo = env.REPO || 'HsukqiLee/MediaUnlockTest';
    const fallbackVer = env.FALLBACK_VERSION || 'v1.9.10-1788951725';
    const token = env.GITHUB_TOKEN || '';

    if (pathname === '/api/ip-info') {
      const data = {
        ip: request.headers.get('cf-connecting-ip') || 'Unknown',
        country: request.cf?.country || 'Unknown',
        region: request.cf?.region || 'Unknown',
        city: request.cf?.city || 'Unknown',
        timezone: request.cf?.timezone || 'Unknown',
        asn: request.cf?.asn || 'Unknown',
        organization: request.cf?.asOrganization || 'Unknown'
      };

      return new Response(JSON.stringify(data, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    if (pathname === '/api/stats/challenge') {
      return issueStatsChallenge(request, env);
    }

    if (pathname === '/api/stats') {
      return handleStats(request, env);
    }

    if (pathname.startsWith('/test/latest/version') || pathname.startsWith('/monitor/latest/version')) {
      const latestVersion = await getLatestVersion(repo, token, fallbackVer);
      return new Response(latestVersion.trim(), { status: 200 });
    }

    if (pathname === '/api/release-notes') {
      const notes = await getLatestReleaseNotes(repo, token);
      return new Response(notes, { status: 200, headers: {'Content-Type': 'text/plain; charset=utf-8'} });
    }

    const regex = /^\/(test|monitor)\/([^/]+)\/(.*)$/;
    const match = pathname.match(regex);
    if (match) {
      const [, type, version, filename] = match;

      let githubUrl;
      if (version === 'latest') {
        githubUrl = `https://github.com/${repo}/releases/latest/download/${filename}`;
      } else {
        githubUrl = `https://github.com/${repo}/releases/download/${version}/${filename}`;
      }

      return await fetch(githubUrl);
    }

    // Otherwise, serve static assets
    return env.ASSETS.fetch(request);
  }
};

async function issueStatsChallenge(request, env) {
  if (request.method !== 'GET' || !env.STATS_KV || !env.STATS_SIGNING_SECRET) {
    return new Response('', { status: env.STATS_KV && env.STATS_SIGNING_SECRET ? 405 : 503 });
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const expires = Math.floor(Date.now() / 1000) + 120;
  const payload = `${expires}.${await sha256(ip)}`;
  const token = `${base64url(payload)}.${base64url(await hmac(payload, env.STATS_SIGNING_SECRET))}`;
  return new Response(JSON.stringify({ token, expires }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function handleStats(request, env) {
  if (request.method !== 'POST' || !env.STATS_KV || !env.STATS_SIGNING_SECRET) {
    return new Response('', { status: env.STATS_KV && env.STATS_SIGNING_SECRET ? 405 : 503 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response('', { status: 400 });
  }
  if (typeof body?.token !== 'string' || typeof body?.nonce !== 'string' || !/^[A-Za-z0-9_-]{22,128}$/.test(body.nonce)) {
    return new Response('', { status: 400 });
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const fingerprint = await sha256(ip);
  const parts = body.token.split('.');
  if (parts.length !== 2) return new Response('', { status: 401 });
  const payload = decodeBase64url(parts[0]);
  if (!payload) return new Response('', { status: 401 });
  const [expiresText, tokenFingerprint] = payload.split('.');
  const expires = Number.parseInt(expiresText, 10);
  if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000) || tokenFingerprint !== fingerprint ||
      !constantTimeEqual(parts[1], base64url(await hmac(payload, env.STATS_SIGNING_SECRET)))) {
    return new Response('', { status: 401 });
  }

  // The nonce is the replay barrier. A fresh nonce represents a fresh run,
  // including repeated runs from the same IP on the same day.
  const nonceKey = `stats:nonce:${fingerprint}:${body.nonce}`;
  if (await env.STATS_KV.get(nonceKey)) return new Response('', { status: 409 });
  await env.STATS_KV.put(nonceKey, '1', { expirationTtl: 172800 });

  const hour = new Date().toISOString().slice(0, 13);
  const rateKey = `stats:rate:${hour}:${fingerprint}`;
  const rate = Number.parseInt((await env.STATS_KV.get(rateKey)) || '0', 10);
  if (rate >= 120) return new Response('', { status: 429 });
  await env.STATS_KV.put(rateKey, String(rate + 1), { expirationTtl: 7200 });

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  await increment(env.STATS_KV, `stats:day:${day}`);
  await increment(env.STATS_KV, `stats:month:${month}`);
  await increment(env.STATS_KV, 'stats:total');

  return statsResponse(env.STATS_KV, day, month);
}

async function increment(kv, key) {
  const current = Number.parseInt((await kv.get(key)) || '0', 10);
  const value = String(Number.isFinite(current) ? current + 1 : 1);
  if (key === 'stats:total') {
    await kv.put(key, value);
  } else {
    await kv.put(key, value, { expirationTtl: 400 * 24 * 60 * 60 });
  }
}

async function statsResponse(kv, day, month) {
  const [daily, monthly, total] = await Promise.all([
    kv.get(`stats:day:${day}`),
    kv.get(`stats:month:${month}`),
    kv.get('stats:total')
  ]);
  return new Response(JSON.stringify({
    day: Number.parseInt(daily || '0', 10),
    month: Number.parseInt(monthly || '0', 10),
    total: Number.parseInt(total || '0', 10)
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function sha256(value) {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
}

function base64url(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64url(value) {
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
    return new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

async function getLatestVersion(repo, token, fallbackVer) {
  const headers = {
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'MediaUnlockTest-CF-Worker',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/releases/latest`,
      { headers }
    );

    if (response.ok) {
      const data = await response.json();
      return data.tag_name;
    }
  } catch (e) {
    console.error('GitHub API error:', e);
  }

  try {
    const fallbackResponse = await fetch(
      `https://raw.githubusercontent.com/${repo}/refs/heads/main/VERSION`
    );
    if (fallbackResponse.ok) {
      return (await fallbackResponse.text()).trim();
    }
  } catch (e) {
    console.error('Fallback fetch error:', e);
  }

  return fallbackVer;
}

async function getLatestReleaseNotes(repo, token) {
  const headers = {
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'MediaUnlockTest-CF-Worker',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/releases/latest`,
      { headers }
    );

    if (response.ok) {
      const data = await response.json();
      return data.body || 'No release notes available.';
    }
  } catch (e) {
    console.error('GitHub API error:', e);
  }
  return 'Failed to fetch release notes.';
}
