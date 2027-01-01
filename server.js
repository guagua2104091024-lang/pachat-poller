const http = require('http');
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.PACHAT_TOKEN || '';
const MCP_URL = process.env.PACHAT_MCP_URL || 'https://pachat.ai/mcp';
const MARKER = 'pachat-poller-marker-20270101-webhook60';
const FALLBACK_MS = 60000;
let state = { ok: false, unread: null, groups: null, webhookCount: 0, lastWebhookAt: null, fallbackPolls: 0, webhookPolls: 0, lastPollAt: null, lastSuccessAt: null, lastSource: null, error: 'not polled yet', startedAt: new Date().toISOString() };
let sessionId = null;
let rpcId = 0;
let polling = false;
function parseBody(text) {
  text = (text || '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) {}
  const lines = text.split(/\r?\n/).filter(l => l.startsWith('data:'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i].slice(5).trim()); } catch (e) {}
  }
  return null;
}
async function rpc(method, params, isNotification) {
  const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', 'Authorization': 'Bearer ' + TOKEN };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const body = { jsonrpc: '2.0', method, params: params || {} };
  if (!isNotification) body.id = ++rpcId;
  const res = await fetch(MCP_URL, { method: 'POST', headers, body: JSON.stringify(body) });
  const sid = res.headers.get('mcp-session-id');
  if (sid) sessionId = sid;
  const text = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + text.slice(0, 200));
  const data = parseBody(text);
  if (data && data.error) throw new Error(JSON.stringify(data.error).slice(0, 300));
  return data;
}
async function ensureSession() {
  if (sessionId) return;
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pachat-poller-marker', version: '2.0.0' } });
  try { await rpc('notifications/initialized', {}, true); } catch (e) {}
}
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
function extractGroups(result) {
  if (!result) return null;
  if (result.structuredContent) return result.structuredContent;
  const content = result.content || [];
  for (const item of content) {
    if (item && typeof item.text === 'string') {
      try { return JSON.parse(item.text); } catch (e) { return item.text; }
    }
  }
  return result;
}
async function poll(source) {
  if (polling) return;
  polling = true;
  state.lastPollAt = new Date().toISOString();
  state.lastSource = source;
  if (source === 'webhook') state.webhookPolls++; else state.fallbackPolls++;
  try {
    if (!TOKEN) { state.ok = false; state.error = 'PACHAT_TOKEN env var not set'; return; }
    await ensureSession();
    let data;
    try {
      data = await rpc('tools/call', { name: 'pachat_list_groups', arguments: {} });
    } catch (e) {
      sessionId = null;
      await ensureSession();
      data = await rpc('tools/call', { name: 'pachat_list_groups', arguments: {} });
    }
    const groups = extractGroups(data && data.result);
    state.unread = sumUnread(groups, 0);
    state.groups = Array.isArray(groups) ? groups.length : (groups && Array.isArray(groups.groups) ? groups.groups.length : null);
    state.ok = true;
    state.error = null;
    state.lastSuccessAt = new Date().toISOString();
  } catch (e) {
    state.ok = false;
    state.error = String(e && e.message || e).slice(0, 300);
  } finally {
    polling = false;
  }
}
function statusObject() {
  return { service: 'pachat-poller', marker: MARKER, mode: 'webhook-count+60s-fallback', fallbackMs: FALLBACK_MS, ...state };
}
setInterval(() => { poll('fallback'); }, FALLBACK_MS);
poll('fallback');
const server = http.createServer((req, res) => {
  let pathname = '/';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) {}
  if (pathname === '/marker') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(MARKER + '\n' + JSON.stringify(statusObject(), null, 2) + '\n');
    return;
  }
  if (pathname === '/marker.json' || pathname === '/status' || pathname === '/status.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(statusObject(), null, 2));
    return;
  }
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, marker: MARKER }));
    return;
  }
  if (pathname === '/webhook' || pathname.startsWith('/webhook/')) {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, marker: MARKER, webhookCount: state.webhookCount, hint: 'POST here to count a webhook' }));
      return;
    }
    let raw = '';
    req.on('data', chunk => { if (raw.length < 65536) raw += chunk; });
    req.on('end', () => {
      state.webhookCount++;
      state.lastWebhookAt = new Date().toISOString();
      try {
        const payload = JSON.parse(raw || '{}');
        if (payload && typeof payload.unread === 'number') state.unread = payload.unread;
      } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, marker: MARKER, webhookCount: state.webhookCount }));
      poll('webhook');
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('<!doctype html><html><head><title>Pachat Poller Marker</title></head><body><h1>Pachat Poller Marker</h1>' +
    '<p>Marker: ' + MARKER + '</p>' +
    '<p>OK: ' + state.ok + '</p><p>Unread: ' + state.unread + '</p><p>Groups: ' + state.groups + '</p>' +
    '<p>Webhook count: ' + state.webhookCount + '</p><p>Last webhook: ' + (state.lastWebhookAt || '-') + '</p>' +
    '<p>Fallback polls: ' + state.fallbackPolls + ' (every 60s)</p><p>Webhook polls: ' + state.webhookPolls + '</p>' +
    '<p>Last poll: ' + state.lastPollAt + ' (' + (state.lastSource || '-') + ')</p><p>Last success: ' + state.lastSuccessAt + '</p>' +
    '<p>Error: ' + (state.error || '-') + '</p>' +
    '<p><a href="/marker">/marker</a> | <a href="/status">status JSON</a></p></body></html>');
});
server.listen(PORT, '0.0.0.0', () => console.log('pachat-poller marker listening on ' + PORT));
