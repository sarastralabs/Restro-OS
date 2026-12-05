// Talking to Restro OS for the offline counter: is the server reachable, refresh the snapshot, upload offline orders.
// Uses the computer's device token (like the print agent), so it works whether or not anyone is signed in.

async function request(apiUrl, token, pathname, { method = "GET", body, timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(new URL(pathname, apiUrl), {
      method, signal: ctrl.signal,
      headers: { "content-type": "application/json", ...(token ? { "x-device-token": token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(t);
  }
}

/** The server answers within 4 seconds. */
async function reachable(apiUrl) {
  try {
    await request(apiUrl, null, "/health", { timeoutMs: 4000 });
    return true;
  } catch {
    return false;
  }
}

async function refreshSnapshot(apiUrl, token, store) {
  const s = await request(apiUrl, token, "/offline/snapshot", { timeoutMs: 15000 });
  store.setSnapshot(s);
  return s;
}

/**
 * Uploads every order not yet uploaded, 20 at a time. Each comes back created, duplicate (already there) or
 * rejected (kept here with the reason, tried again next time). Returns what happened.
 */
async function upload(apiUrl, token, store) {
  const out = { created: 0, duplicate: 0, rejected: 0, issues: [] };
  const pending = store.pending();
  for (let i = 0; i < pending.length; i += 20) {
    const batch = pending.slice(i, i + 20);
    const { results } = await request(apiUrl, token, "/offline/sync", { method: "POST", body: { orders: batch.map((o) => store.toUpload(o)) }, timeoutMs: 30000 });
    for (const r of results) {
      store.markUploaded(r.clientId, r);
      out[r.status] = (out[r.status] || 0) + 1;
      if (r.issues && r.issues.length) out.issues.push(...r.issues);
    }
  }
  await reportStatus(apiUrl, token, store).catch(() => {});
  return out;
}

async function reportStatus(apiUrl, token, store) {
  return request(apiUrl, token, "/offline/status", { method: "POST", body: { pending: store.pending().length }, timeoutMs: 5000 });
}

module.exports = { request, reachable, refreshSnapshot, upload, reportStatus };
