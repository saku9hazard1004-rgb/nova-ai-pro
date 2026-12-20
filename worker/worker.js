const UPSTREAM = 'https://openrouter.ai/api/v1/chat/completions';
const MODELS_URL = 'https://openrouter.ai/api/v1/models';
const MAX_BODY = 6000000;
const MAX_PER_MIN = 20;
const MAX_TRIES = 4;
const hits = new Map();
let cache = { t: 0, list: [] };

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const err = (status, msg) => new Response(JSON.stringify({ error: { message: msg } }), {
  status, headers: { ...cors, 'Content-Type': 'application/json' } });

async function freeModels() {
  if (cache.list.length && Date.now() - cache.t < 3600000) return cache.list;
  try {
    const r = await fetch(MODELS_URL);
    const j = await r.json();
    const pref = /llama-3\.3|gemma|qwen|gpt-oss|deepseek|mistral|llama/i;
    const list = (j.data || [])
      .filter(m => m.pricing && Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0)
      .filter(m => (m.context_length || 0) >= 8000)
      .filter(m => ((m.architecture && m.architecture.output_modalities) || ['text']).includes('text'))
      .map(m => ({
        id: m.id,
        img: ((m.architecture && m.architecture.input_modalities) || []).includes('image'),
        score: (pref.test(m.id) ? 1000000 : 0) + (m.context_length || 0),
      }))
      .sort((a, b) => b.score - a.score);
    if (list.length) cache = { t: Date.now(), list };
  } catch (e) {}
  return cache.list;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) return err(404, 'not found');
    if (!env.OPENROUTER_API_KEY) return err(500, 'server key not set');

    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
    if (arr.length >= MAX_PER_MIN) return err(429, 'too many requests');
    arr.push(now); hits.set(ip, arr);
    if (hits.size > 5000) hits.clear();

    const text = await req.text();
    if (text.length > MAX_BODY) return err(413, 'too large');
    let body;
    try { body = JSON.parse(text); } catch (e) { return err(400, 'bad json'); }
    if (!Array.isArray(body.messages)) return err(400, 'bad request');

    const hasImg = text.indexOf('image_url') >= 0;
    let models = (await freeModels()).filter(m => !hasImg || m.img).map(m => m.id);
    if (!models.length) models = ['openrouter/auto'];

    let up;
    let lastErr = '';
    for (const model of models.slice(0, MAX_TRIES)) {
      up = await fetch(UPSTREAM, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.OPENROUTER_API_KEY },
        body: JSON.stringify({ model, messages: body.messages, stream: !!body.stream }),
      });
      if (up.ok || up.status === 401 || up.status === 402) break;
      lastErr = model + ' ' + up.status;
    }
    const h = new Headers(cors);
    h.set('Content-Type', up.headers.get('Content-Type') || 'application/json');
    return new Response(up.body, { status: up.status, headers: h });
  },
};
