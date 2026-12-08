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

async function handleStats(request, env) {
  if (request.method !== 'POST' || !env.STATS_KV) {
    return new Response('', { status: env.STATS_KV ? 405 : 503 });
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  // Use only Cloudflare's client IP for the abuse key. User-Agent is fully
  // controlled by callers and would make it trivial to bypass the quota.
  const fingerprint = await sha256(ip);

  // A client may report once per day. The hourly gate also prevents a bot
  // from creating excessive KV reads/writes before the daily marker exists.
  const hour = now.toISOString().slice(0, 13);
  const rateKey = `stats:rate:${hour}:${fingerprint}`;
  if (await env.STATS_KV.get(rateKey)) {
    return statsResponse(env.STATS_KV, day, month);
  }
  await env.STATS_KV.put(rateKey, '1', { expirationTtl: 7200 });

  const seenKey = `stats:seen:${day}:${fingerprint}`;
  if (!(await env.STATS_KV.get(seenKey))) {
    await env.STATS_KV.put(seenKey, '1', { expirationTtl: 172800 });
    await increment(env.STATS_KV, `stats:day:${day}`);
    await increment(env.STATS_KV, `stats:month:${month}`);
    await increment(env.STATS_KV, 'stats:total');
  }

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
