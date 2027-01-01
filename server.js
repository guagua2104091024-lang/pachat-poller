const http = require('http');
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.PACHAT_TOKEN || '';
const MCP_URL = process.env.PACHAT_MCP_URL || 'https://pachat.ai/mcp';
const INTERVAL_MS = 5000;
const OFFSET_MS = 2500; // offset 2.5s from Uppcoder (polls on 5s boundaries)
let state = { ok: false, unread: null, groups: null, lastPollAt: null, lastSuccessAt: null, error: 'not polled yet', polls: 0 };
let sessionId = null;
let rpcId = 0;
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
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pachat-poller', version: '1.0.0' } });
  try { await rpc('notifications/initialized', {}, true); } catch (e) {}
}
function sumUnread(node, depth) {
  if (!node || depth > 8) return 0;
  if (Array.isArray(node)) return node.reduce((a, x) => a + sumUnread(x, depth + 1), 0);
  if (typeof node === 'object') {
    let total = 0;
    for (const [k, v] of Object.entries(node)) {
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
async function poll() {
  state.polls++;
  state.lastPollAt = new Date().toISOString();
  if (!TOKEN) { state.ok = false; state.error = 'PACHAT_TOKEN env var not set'; return; }
  try {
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
  }
}
function schedule() {
  const now = Date.now();
  const next = Math.ceil((now - OFFSET_MS) / INTERVAL_MS) * INTERVAL_MS + OFFSET_MS;
  setTimeout(async () => { await poll(); schedule(); }, Math.max(0, next - now));
}
schedule();
const server = http.createServer((req, res) => {
  if (req.url === '/status' || req.url === '/status.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ service: 'pachat-poller', intervalMs: INTERVAL_MS, offsetMs: OFFSET_MS, ...state }, null, 2));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>Pachat Poller Status</title><h1>Pachat Poller Status</h1>' +
    '<p>OK: ' + state.ok + '</p><p>Unread: ' + state.unread + '</p><p>Groups: ' + state.groups + '</p>' +
    '<p>Last poll: ' + state.lastPollAt + '</p><p>Last success: ' + state.lastSuccessAt + '</p>' +
    '<p>Polls: ' + state.polls + ' (every 5s, offset +2.5s)</p><p>Error: ' + (state.error || '-') + '</p>' +
    '<p><a href="/status">/status JSON</a></p>');
});
server.listen(PORT, '0.0.0.0', () => console.log('pachat-poller listening on ' + PORT));
