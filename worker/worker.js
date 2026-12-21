const C = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const B = 'https://api.groq.com/openai/v1/';
const hits = new Map();
const ihits = new Map();
let cache = { t: 0, ids: [] };
let dbg = '';
const err = (s, m) => new Response(JSON.stringify({ error: { message: m } }), { status: s, headers: { ...C, 'Content-Type': 'application/json' } });
async function listModels(key) {
  if (cache.ids.length && Date.now() - cache.t < 3600000) return cache.ids;
  try {
    const r = await fetch(B + 'models', { headers: { Authorization: 'Bearer ' + key } });
    const raw = await r.text();
    dbg = r.status + ' ' + raw.slice(0, 250);
    const j = JSON.parse(raw);
    const ids = (j.data || []).filter(m => m.active !== false).map(m => m.id)
      .filter(id => !/whisper|tts|guard|orpheus|playai|embed|distil/i.test(id));
    if (ids.length) cache = { t: Date.now(), ids };
  } catch (e) { dbg = dbg || String(e); }
  return cache.ids;
}
const rank = id => (/70b|120b|maverick|qwen3-32b|kimi/i.test(id) ? 3 : /scout|32b|20b|versatile/i.test(id) ? 2 : 1) * 10 + (/llama|gpt-oss|qwen|kimi/i.test(id) ? 5 : 0);
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
async function image(req, env) {
  if (!env.AI) return err(501, 'no image model');
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const now = Date.now();
  const a = (ihits.get(ip) || []).filter(t => now - t < 60000);
  if (a.length >= 10) return err(429, 'too many requests');
  a.push(now); ihits.set(ip, a);
  let j;
  try { j = await req.json(); } catch (e) { return err(400, 'bad json'); }
  const prompt = String(j.prompt || '').slice(0, 1500);
  if (!prompt) return err(400, 'no prompt');
  const w = Math.max(256, Math.min(1024, Math.round((+j.width || 1024) / 8) * 8));
  const h = Math.max(256, Math.min(1024, Math.round((+j.height || 1024) / 8) * 8));
  let last = '';
  try {
    const r = await env.AI.run('@cf/bytedance/stable-diffusion-xl-lightning', { prompt, negative_prompt: String(j.negative || '').slice(0, 300), width: w, height: h, num_steps: 8 });
    const u8 = new Uint8Array(await new Response(r).arrayBuffer());
    if (u8.length > 1000) return new Response(JSON.stringify({ image: 'data:' + (u8[0] === 0xFF ? 'image/jpeg' : 'image/png') + ';base64,' + b64(u8) }), { headers: { ...C, 'Content-Type': 'application/json' } });
  } catch (e) { last = String(e); }
  try {
    const r = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', { prompt, steps: 6 });
    if (r && r.image) return new Response(JSON.stringify({ image: 'data:image/jpeg;base64,' + r.image }), { headers: { ...C, 'Content-Type': 'application/json' } });
  } catch (e) { last = last + ' | ' + String(e); }
  return err(502, 'image failed: ' + last.slice(0, 200));
}
export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: C });
    if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/images')) return image(req, env);
    if (req.method !== 'POST' || !new URL(req.url).pathname.endsWith('/chat/completions')) return err(404, 'not found');
    if (!env.GROQ_API_KEY) return err(500, 'server key not set');
    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const now = Date.now();
    const a = (hits.get(ip) || []).filter(t => now - t < 60000);
    if (a.length >= 20) return err(429, 'too many requests');
    a.push(now); hits.set(ip, a);
    if (hits.size > 5000) hits.clear();
    const text = await req.text();
    if (text.length > 6000000) return err(413, 'too large');
    let body;
    try { body = JSON.parse(text); } catch (e) { return err(400, 'bad json'); }
    if (!Array.isArray(body.messages)) return err(400, 'bad request');
    const img = text.includes('image_url');
    const vis = id => /scout|maverick|vision|vl|llama-4|gemma|pixtral|llava|qwen3.5|kimi/i.test(id);
    let ids = await listModels(env.GROQ_API_KEY);
    if (img) ids = ids.filter(id => !/compound/i.test(id)).sort((x, y) => (vis(y) ? 100 : 0) + rank(y) - (vis(x) ? 100 : 0) - rank(x));
    else ids = ids.filter(id => !vis(id) || /gpt-oss|llama-3/i.test(id)).sort((x, y) => rank(y) - rank(x));
    if (!ids.length) return err(503, 'no model: ' + dbg);
    let up;
    const tried = [];
    for (const model of ids.slice(0, img ? 8 : 4)) {
      up = await fetch(B + 'chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.GROQ_API_KEY },
        body: JSON.stringify({ model, messages: body.messages, stream: !!body.stream }),
      });
      if (up.ok || up.status === 401) break;
      tried.push(model + ' ' + up.status);
    }
    if (!up.ok && img) return err(up.status, 'no vision model worked: ' + tried.join(', '));
    return new Response(up.body, { status: up.status, headers: { ...C, 'Content-Type': up.headers.get('Content-Type') || 'application/json' } });
  },
};
