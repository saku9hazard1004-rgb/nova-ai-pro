// NOVA AI proxy for Cloudflare Workers. The API key lives only in the Worker secret GEMINI_API_KEY.
const UPSTREAM = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const MODEL = 'gemini-2.5-flash';
const MAX_BODY = 6_000_000;   // bytes (images are shrunk by the app)
const MAX_PER_MIN = 20;       // requests per IP per minute (per Worker instance)
const hits = new Map();

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const err = (status, msg) => new Response(JSON.stringify({ error: { message: msg } }), {
  status, headers: { ...cors, 'Content-Type': 'application/json' } });

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) return err(404, 'not found');
    if (!env.GEMINI_API_KEY) return err(500, 'server key not set');

    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
    if (arr.length >= MAX_PER_MIN) return err(429, 'too many requests');
    arr.push(now); hits.set(ip, arr);
    if (hits.size > 5000) hits.clear();

    const text = await req.text();
    if (text.length > MAX_BODY) return err(413, 'too large');
    let body;
    try { body = JSON.parse(text); } catch { return err(400, 'bad json'); }
    if (!Array.isArray(body.messages)) return err(400, 'bad request');

    const out = { model: MODEL, messages: body.messages, stream: !!body.stream };
    const up = await fetch(UPSTREAM, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.GEMINI_API_KEY },
      body: JSON.stringify(out),
    });
    const h = new Headers(cors);
    h.set('Content-Type', up.headers.get('Content-Type') || 'application/json');
    return new Response(up.body, { status: up.status, headers: h });
  },
};
