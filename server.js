// server-final.js - pure webhook version (no token, no polling)
const http = require('http');
const PORT = process.env.PORT || 3000;
const MARKER = 'pachat-poller-marker-20270101-final';
const MODE = 'webhook-only';
let state = {
  ok: true,
  unread: null,
  groups: null,
  webhookCount: 0,
  lastWebhookAt: null,
  lastEvent: null,
  lastSource: null,
  error: null
};
function sumUnread(node, depth) {
  if (!node || depth > 8) return 0;
  if (Array.isArray(node)) return node.reduce((a, x) => a + sumUnread(x, depth + 1), 0);
  if (typeof node === 'object') {
    let total = 0;
    for (const pair of Object.entries(node)) {
      const k = pair[0]; const v = pair[1];
      if (/unread/i.test(k) && typeof v === 'number') total += v;
      else total += sumUnread(v, depth + 1);
    }
    return total;
  }
  return 0;
}
function hasUnread(node, depth) {
  if (!node || depth > 8) return false;
  if (Array.isArray(node)) return node.some(x => hasUnread(x, depth + 1));
  if (typeof node === 'object') {
    return Object.entries(node).some(pair =>
      (/unread/i.test(pair[0]) && typeof pair[1] === 'number') || hasUnread(pair[1], depth + 1));
  }
  return false;
}
function findGroups(node, depth) {
  if (!node || depth > 8) return null;
  if (Array.isArray(node)) {
    for (const x of node) { const g = findGroups(x, depth + 1); if (g !== null) return g; }
    return null;
  }
  if (typeof node === 'object') {
    for (const pair of Object.entries(node)) {
      if (/^groups?$/i.test(pair[0])) {
        if (typeof pair[1] === 'number') return pair[1];
        if (Array.isArray(pair[1])) return pair[1].length;
      }
      const g = findGroups(pair[1], depth + 1);
      if (g !== null) return g;
    }
  }
  return null;
}
function applyWebhook(payload) {
  state.webhookCount += 1;
  state.lastWebhookAt = new Date().toISOString();
  state.lastSource = 'webhook';
  state.ok = true;
  state.error = null;
  if (payload && typeof payload === 'object') {
    const ev = payload.event || payload.type || payload.eventType || null;
    state.lastEvent = typeof ev === 'string' ? ev.slice(0, 100) : null;
    if (hasUnread(payload, 0)) state.unread = sumUnread(payload, 0);
    const g = findGroups(payload, 0);
    if (g !== null) state.groups = g;
  }
}
function sendJson(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj, null, 2));
}
function statusObj() {
  return Object.assign({ marker: MARKER, mode: MODE, tokenRequired: false }, state);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') return sendJson(res, { ok: true, marker: MARKER, mode: MODE });
  if (url.pathname === '/marker' || url.pathname === '/marker.json') return sendJson(res, statusObj());
  if (url.pathname === '/status') return sendJson(res, statusObj());
  if (url.pathname === '/webhook') {
    if (req.method === 'GET') return sendJson(res, { ok: true, marker: MARKER, mode: MODE, accepts: 'POST' });
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1048576) req.destroy(); });
    req.on('end', () => {
      let payload = null;
      try { payload = body ? JSON.parse(body) : null; } catch (e) { payload = null; }
      applyWebhook(payload);
      sendJson(res, { ok: true, marker: MARKER, mode: MODE, webhookCount: state.webhookCount, unread: state.unread, groups: state.groups });
    });
    return;
  }
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>Pachat status</title></head><body>' +
      '<h1>Pachat status</h1>' +
      '<p>Marker: ' + MARKER + '</p>' +
      '<p>Mode: ' + MODE + ' (no token, no polling)</p>' +
      '<p>Unread: ' + (state.unread === null ? 'unknown (waiting for webhook)' : state.unread) + '</p>' +
      '<p>Groups: ' + (state.groups === null ? 'unknown' : state.groups) + '</p>' +
      '<p>Webhooks received: ' + state.webhookCount + '</p>' +
      '<p>Last webhook: ' + (state.lastWebhookAt || 'never') + '</p>' +
      '<p><a href="/marker">/marker</a> <a href="/status">/status</a></p>' +
      '</body></html>');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, error: 'not found', marker: MARKER }));
});
server.listen(PORT, () => console.log(MARKER + ' listening on ' + PORT));
