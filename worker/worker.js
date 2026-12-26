const C = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Nova-Id, X-Nova-Kind', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const B = 'https://api.groq.com/openai/v1/';
const hits = new Map();
const LIM = { chat: 2000, img: 9, vid: 5, vimg: 40, tts: 600, pub: 6, apk: 3, stt: 60 };
const mem = new Map();
const day = () => new Date(Date.now() + 12600000).toISOString().slice(0, 10);
const who = req => (req.headers.get('X-Nova-Id') || '').replace(/[^\w-]/g, '').slice(0, 64) || 'ip' + (req.headers.get('CF-Connecting-IP') || 'x');
async function qget(env, id, k) {
  const key = id + ':' + k + ':' + day();
  let v = mem.get(key);
  if (v === undefined) { v = 0; if (env.KV) { try { v = +(await env.KV.get(key)) || 0; } catch (e) {} } mem.set(key, v); if (mem.size > 20000) mem.clear(); }
  return [key, v];
}
const PM = { chat: 3, img: 8, vid: 6, vimg: 8, tts: 3, pub: 6, apk: 5, stt: 8 };
const subc = new Map();
async function subUntil(env, id) {
  if (!env.KV || !/^g[0-9a-f]{30}-[0-9a-f]{16}$/.test(id)) return 0;
  const c = subc.get(id); if (c && Date.now() - c[0] < 60000) return c[1];
  let u = 0; try { u = +(await env.KV.get('sub:' + id)) || 0; } catch (e) {}
  subc.set(id, [Date.now(), u]); if (subc.size > 5000) subc.clear(); return u;
}
async function lim(env, id, k) { return (await subUntil(env, id)) > Date.now() ? LIM[k] * (PM[k] || 1) : LIM[k]; }
async function qok(env, id, k) { const [, v] = await qget(env, id, k); return v < (await lim(env, id, k)); }
async function qinc(env, id, k) {
  const [key, v] = await qget(env, id, k); const n = v + 1; mem.set(key, n);
  if (env.KV && (k !== 'chat' || n % 10 === 0)) { try { await env.KV.put(key, String(n), { expirationTtl: 172800 }); } catch (e) {} }
}
async function usage(env, id) { const o = {}; for (const k in LIM) o[k] = [(await qget(env, id, k))[1], await lim(env, id, k)]; o.plus = (await subUntil(env, id)) > Date.now() ? await subUntil(env, id) : 0; return new Response(JSON.stringify(o), { headers: { ...C, 'Content-Type': 'application/json' } }); }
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
const dec = t => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
async function search(req) {
  let j;
  try { j = await req.json(); } catch (e) { return err(400, 'bad json'); }
  const q = String(j.q || '').slice(0, 200);
  if (!q) return err(400, 'no query');
  const r = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.8' } });
  const html = await r.text();
  const out = [];
  for (const part of html.split('class="result__a"').slice(1)) {
    if (out.length >= 6) break;
    const hm = /href="([^"]+)"/.exec(part), tm = /^[^>]*>([\s\S]*?)<\/a>/.exec(part), sm = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    if (!hm || !tm) continue;
    let u = hm[1].replace(/&amp;/g, '&');
    const k = /[?&]uddg=([^&]+)/.exec(u);
    if (k) u = decodeURIComponent(k[1]);
    if (u.startsWith('//')) u = 'https:' + u;
    if (!/^https?:/.test(u)) continue;
    out.push({ title: dec(tm[1]).slice(0, 160), url: u, snippet: dec(sm ? sm[1] : '').slice(0, 300) });
  }
  return new Response(JSON.stringify({ results: out }), { headers: { ...C, 'Content-Type': 'application/json' } });
}
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
async function image(req, env) {
  if (!env.AI) return err(501, 'no image model');
  const id = who(req), kind = req.headers.get('X-Nova-Kind') === 'video' ? 'vimg' : 'img';
  if (!(await qok(env, id, kind))) return err(429, 'limit:' + kind);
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
  const neg = String(j.negative || '').slice(0, 300) || 'blurry, low quality, deformed, disfigured, bad anatomy, extra fingers, extra limbs, watermark, text, logo, cropped, jpeg artifacts';
  const sdxl = async () => {
    const r = await env.AI.run('@cf/bytedance/stable-diffusion-xl-lightning', { prompt, negative_prompt: neg, width: w, height: h, num_steps: 8 });
    const u8 = new Uint8Array(await new Response(r).arrayBuffer());
    return u8.length > 1000 ? 'data:' + (u8[0] === 0xFF ? 'image/jpeg' : 'image/png') + ';base64,' + b64(u8) : null;
  };
  const flux = async () => {
    const r = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', { prompt, steps: 8 });
    return r && r.image ? 'data:image/jpeg;base64,' + r.image : null;
  };
  const real = /^(photo|cinema|portrait|product|arch|interior|fantasy)$/.test(String(j.style || ''));
  for (const run of real ? [flux, sdxl] : [sdxl, flux]) {
    try {
      const d = await run();
      if (d) { await qinc(env, id, kind); return new Response(JSON.stringify({ image: d }), { headers: { ...C, 'Content-Type': 'application/json' } }); }
    } catch (e) { last = last + ' | ' + String(e); }
  }
  return err(502, 'image failed: ' + last.slice(0, 200));
}
async function tts(req, env) {
  const id = who(req);
  if (!(await qok(env, id, 'tts'))) return err(429, 'limit:tts');
  let j;
  try { j = await req.json(); } catch (e) { return err(400, 'bad json'); }
  const q = String(j.text || '').slice(0, 200);
  if (!q) return err(400, 'no text');
  const r = await fetch('https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=' + (j.lang === 'fa' ? 'fa' : 'en') + '&q=' + encodeURIComponent(q), { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Safari/537.36' } });
  if (!r.ok) return err(502, 'tts ' + r.status);
  const u8 = new Uint8Array(await r.arrayBuffer());
  if (u8.length < 500) return err(502, 'tts empty');
  await qinc(env, id, 'tts');
  return new Response(JSON.stringify({ audio: b64(u8) }), { headers: { ...C, 'Content-Type': 'application/json' } });
}
const GH = 'saku9hazard1004-rgb/nova-ai-pro';
const gh = (env, path, init = {}) => fetch('https://api.github.com/repos/' + GH + path, { ...init, headers: { Authorization: 'Bearer ' + env.GH_TOKEN, 'User-Agent': 'nova-ai', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
const jr = o => new Response(JSON.stringify(o), { headers: { ...C, 'Content-Type': 'application/json' } });
async function publish(req, env) {
  if (!env.GH_TOKEN) return err(501, 'publishing not set up');
  const uid = who(req);
  let j;
  try { j = await req.json(); } catch (e) { return err(400, 'bad json'); }
  const apk = j.kind === 'app', k = apk ? 'apk' : 'pub';
  if (!(await qok(env, uid, k))) return err(429, 'limit:' + k);
  const html = String(j.html || '');
  if (html.length < 20 || html.length > 700000) return err(400, 'bad size');
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), x => (x % 36).toString(36)).join('');
  const name = String(j.name || 'App').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 30) || 'App';
  const dir = (apk ? 'apps/' : 'sites/') + id;
  const r = await gh(env, '/contents/' + dir + '/index.html', { method: 'PUT', body: JSON.stringify({ message: 'publish ' + id, branch: 'pub', content: b64(new TextEncoder().encode(html)) }) });
  if (!r.ok) return err(502, 'github ' + r.status + ' ' + (await r.text()).slice(0, 150));
  if (apk) {
    const d = await gh(env, '/actions/workflows/app.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { id, name } }) });
    if (!d.ok) return err(502, 'dispatch ' + d.status + ' ' + (await d.text()).slice(0, 150));
  }
  await qinc(env, uid, k);
  return jr({ id, url: 'https://saku9hazard1004-rgb.github.io/nova-ai-pro/' + dir + '/', apk: apk ? 'https://github.com/' + GH + '/releases/download/app-' + id + '/app.apk' : '' });
}
async function apkReady(req, env) {
  const id = (new URL(req.url).searchParams.get('id') || '').replace(/[^a-z0-9]/g, '').slice(0, 12);
  if (!id || !env.GH_TOKEN) return err(400, 'bad id');
  const r = await gh(env, '/releases/tags/app-' + id);
  return jr({ ready: r.ok });
}
async function stt(req, env) {
  if (!env.AI) return err(501, 'AI binding missing');
  const id = who(req);
  if (!(await qok(env, id, 'stt'))) return err(429, 'limit:stt');
  let j;
  try { j = await req.json(); } catch (e) { return err(400, 'bad json'); }
  const a = String(j.audio || '');
  if (a.length < 2000 || a.length > 9000000) return err(400, 'bad size');
  const lang = String(j.lang || '').replace(/[^a-z]/g, '').slice(0, 3);
  const inp = { audio: a, task: 'transcribe', vad_filter: true };
  if (lang) inp.language = lang;
  let r;
  try { r = await env.AI.run('@cf/openai/whisper-large-v3-turbo', inp); } catch (e) { return err(502, 'stt ' + String(e && e.message || e).slice(0, 150)); }
  await qinc(env, id, 'stt');
  const segs = (r.segments || []).map(s => ({ s: +(+s.start).toFixed(2), e: +(+s.end).toFixed(2), t: String(s.text || '').trim() })).filter(s => s.t);
  if (!segs.length && r.text) segs.push({ s: 0, e: 0, t: String(r.text).trim() });
  return jr({ language: (r.transcription_info && r.transcription_info.language) || '', segments: segs });
}

// ---- Google sign-in (optional): the secret stays here, the app only gets a random state and later a public identity ----
const hx = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hx(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)));
}
const jres = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { ...C, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const authPage = (ok, a, b) => new Response('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><body style="font-family:system-ui,sans-serif;background:#0f1115;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:20px"><div><div style="font-size:56px">' + (ok ? '✅' : '⚠️') + '</div><h2>' + a + '</h2><p style="opacity:.8;line-height:1.8">' + b + '</p></div>', { status: ok ? 200 : 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'" } });
const validId = async (env, id) => { const m = /^(g[0-9a-f]{30})-([0-9a-f]{16})$/.exec(id || ''); return !!m && (await hmac(env.GOOGLE_CLIENT_SECRET, 't:' + m[1])).slice(0, 16) === m[2]; };
const authHits = new Map();
async function authStart(req, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.KV) return err(501, 'login not set up');
  const ip = req.headers.get('CF-Connecting-IP') || 'x', now = Date.now(), a = (authHits.get(ip) || []).filter(t => now - t < 3600000);
  if (a.length >= 20) return err(429, 'limit:auth');
  a.push(now); authHits.set(ip, a); if (authHits.size > 5000) authHits.clear();
  const state = hx(crypto.getRandomValues(new Uint8Array(16)));
  await env.KV.put('as:' + state, JSON.stringify({ st: 'wait' }), { expirationTtl: 600 });
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  u.searchParams.set('redirect_uri', new URL(req.url).origin + '/v1/auth/cb');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  u.searchParams.set('prompt', 'select_account');
  return jres({ url: u.toString(), state });
}
async function authCb(req, env) {
  const q = new URL(req.url).searchParams, state = q.get('state') || '', code = q.get('code') || '';
  const raw = /^[0-9a-f]{32}$/.test(state) && env.KV ? await env.KV.get('as:' + state) : null;
  if (!raw || !code) return authPage(false, 'ورود ناموفق بود', 'این لینک منقضی شده یا لغو شد. به برنامه برگردید و دوباره روی ورود بزنید.');
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: new URL(req.url).origin + '/v1/auth/cb', grant_type: 'authorization_code' }) });
    const j = await r.json();
    if (!r.ok || !j.id_token) throw new Error('token');
    const b = j.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b + '='.repeat((4 - b.length % 4) % 4)), c => c.charCodeAt(0))));
    if (o.aud !== env.GOOGLE_CLIENT_ID || !/^(https:\/\/)?accounts\.google\.com$/.test(o.iss) || o.email_verified === false || !o.sub) throw new Error('claims');
    const g0 = 'g' + (await hmac(env.GOOGLE_CLIENT_SECRET, 'u:' + o.sub)).slice(0, 30);
    const uid = g0 + '-' + (await hmac(env.GOOGLE_CLIENT_SECRET, 't:' + g0)).slice(0, 16);
    await env.KV.put('as:' + state, JSON.stringify({ st: 'ok', uid, email: String(o.email || '').slice(0, 120), name: String(o.name || '').slice(0, 80), pic: /^https:\/\//.test(o.picture || '') ? String(o.picture).slice(0, 300) : '' }), { expirationTtl: 300 });
    return authPage(true, 'ورود انجام شد', 'حالا به برنامه NOVA برگردید. این صفحه را می‌توانید ببندید.');
  } catch (e) { return authPage(false, 'ورود ناموفق بود', 'گوگل ورود را تأیید نکرد. دوباره تلاش کنید.'); }
}
async function authPoll(req, env) {
  const state = new URL(req.url).searchParams.get('state') || '';
  if (!/^[0-9a-f]{32}$/.test(state) || !env.KV) return jres({ st: 'gone' });
  const raw = await env.KV.get('as:' + state);
  if (!raw) return jres({ st: 'gone' });
  const o = JSON.parse(raw);
  if (o.st === 'ok') { await env.KV.delete('as:' + state); return jres(o); }
  return jres({ st: 'wait' });
}

// ---- Plus subscription (Zarinpal). Keys stay here: ZARINPAL_MERCHANT, optional PLUS_PRICE (toman), ADMIN_KEY ----
const ZP = 'https://api.zarinpal.com/pg/v4/payment/';
const price = (env, months) => { const p = Math.max(1000, parseInt(env.PLUS_PRICE, 10) || 150000); return months === 12 ? Math.round(p * 9) : months === 3 ? Math.round(p * 2.5) : p; };
async function subInfo(req, env) {
  const id = req.headers.get('X-Nova-Id') || '', u = await subUntil(env, id);
  return jres({ plus: u > Date.now() ? u : 0, pay: !!(env.ZARINPAL_MERCHANT && env.KV), price: { 1: price(env, 1), 3: price(env, 3), 12: price(env, 12) } });
}
async function payStart(req, env) {
  if (!env.ZARINPAL_MERCHANT || !env.KV || !env.GOOGLE_CLIENT_SECRET) return err(501, 'payments not set up');
  const id = req.headers.get('X-Nova-Id') || '';
  if (!(await validId(env, id))) return err(401, 'login required');
  let j = {}; try { j = await req.json(); } catch (e) {}
  const months = [1, 3, 12].includes(+j.months) ? +j.months : 1, amount = price(env, months);
  let r, d;
  try {
    r = await fetch(ZP + 'request.json', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ merchant_id: env.ZARINPAL_MERCHANT, amount: amount * 10, currency: 'IRR', description: 'NOVA AI Plus ' + months + ' month', callback_url: new URL(req.url).origin + '/v1/pay/cb' }) });
    d = await r.json();
  } catch (e) { return err(502, 'gateway unreachable'); }
  const au = d && d.data && d.data.authority;
  if (!au || !/^[A-Za-z0-9]{10,60}$/.test(au)) return err(502, 'gateway refused ' + JSON.stringify((d && d.errors) || '').slice(0, 120));
  await env.KV.put('pay:' + au, JSON.stringify({ uid: id, amount, months, st: 'wait' }), { expirationTtl: 3600 });
  return jres({ url: 'https://www.zarinpal.com/pg/StartPay/' + au });
}
async function payCb(req, env) {
  const q = new URL(req.url).searchParams, au = q.get('Authority') || '';
  const raw = /^[A-Za-z0-9]{10,60}$/.test(au) && env.KV ? await env.KV.get('pay:' + au) : null;
  if (!raw) return authPage(false, 'پرداخت پیدا نشد', 'این لینک منقضی شده است. به برنامه برگردید و دوباره تلاش کنید.');
  const o = JSON.parse(raw);
  if (o.st === 'done') return authPage(true, 'اشتراک فعال است', 'به برنامه NOVA برگردید. این صفحه را می‌توانید ببندید.');
  if (q.get('Status') !== 'OK') return authPage(false, 'پرداخت انجام نشد', 'پرداخت لغو شد. پولی کسر نشده است. به برنامه برگردید و دوباره تلاش کنید.');
  try {
    const r = await fetch(ZP + 'verify.json', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ merchant_id: env.ZARINPAL_MERCHANT, amount: o.amount * 10, authority: au }) });
    const d = await r.json(), code = d && d.data && d.data.code;
    if (code !== 100 && code !== 101) throw new Error('verify');
    if (code === 100) {
      const cur = +(await env.KV.get('sub:' + o.uid)) || 0, base = Math.max(cur, Date.now()), until = base + o.months * 30 * 86400000;
      await env.KV.put('sub:' + o.uid, String(until)); subc.delete(o.uid);
      await env.KV.put('pay:' + au, JSON.stringify({ ...o, st: 'done', ref: d.data.ref_id || 0 }), { expirationTtl: 2592000 });
    }
    return authPage(true, 'اشتراک فعال شد', 'پرداخت موفق بود. به برنامه NOVA برگردید. این صفحه را می‌توانید ببندید.');
  } catch (e) { return authPage(false, 'تأیید پرداخت انجام نشد', 'اگر پولی کسر شده، تا ۷۲ ساعت به حسابتان برمی‌گردد. دوباره تلاش کنید.'); }
}
async function adminGrant(req, env) {
  const k = env.ADMIN_KEY || '', a = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (k.length < 16 || a.length !== k.length || (await hmac(k, 'a')) !== (await hmac(a, 'a'))) return err(403, 'forbidden');
  let j = {}; try { j = await req.json(); } catch (e) {}
  const uid = String(j.uid || ''), days = Math.min(3650, Math.max(0, +j.days || 0));
  if (!/^g[0-9a-f]{30}-[0-9a-f]{16}$/.test(uid) || !env.KV) return err(400, 'bad uid');
  const until = days ? Math.max(+(await env.KV.get('sub:' + uid)) || 0, Date.now()) + days * 86400000 : 0;
  if (until) await env.KV.put('sub:' + uid, String(until)); else await env.KV.delete('sub:' + uid);
  subc.delete(uid); return jres({ ok: true, until });
}
export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: C });
    const pth = new URL(req.url).pathname;
    if (req.method === 'POST' && pth.endsWith('/auth/start')) return authStart(req, env);
    if (req.method === 'GET' && pth.endsWith('/auth/cb')) return authCb(req, env);
    if (req.method === 'GET' && pth.endsWith('/auth/poll')) return authPoll(req, env);
    if (req.method === 'GET' && pth.endsWith('/pay/cb')) return payCb(req, env);
    if (req.method === 'POST' && pth.endsWith('/admin/grant')) return adminGrant(req, env);
    if (env.REQUIRE_LOGIN === '1' && env.GOOGLE_CLIENT_SECRET && !(await validId(env, req.headers.get('X-Nova-Id')))) return err(401, 'login required');
    if (req.method === 'GET' && pth.endsWith('/sub')) return subInfo(req, env);
    if (req.method === 'POST' && pth.endsWith('/pay/start')) return payStart(req, env);
    if (req.method === 'POST' && pth.endsWith('/images')) return image(req, env);
    if (req.method === 'GET' && pth.endsWith('/usage')) return usage(env, who(req));
    if (req.method === 'POST' && pth.endsWith('/video')) { const id = who(req); if (!(await qok(env, id, 'vid'))) return err(429, 'limit:vid'); await qinc(env, id, 'vid'); return usage(env, id); }
    if (req.method === 'POST' && pth.endsWith('/publish')) return publish(req, env);
    if (req.method === 'GET' && pth.endsWith('/apk')) return apkReady(req, env);
    if (req.method === 'POST' && pth.endsWith('/tts')) return tts(req, env);
    if (req.method === 'POST' && pth.endsWith('/stt')) return stt(req, env);
    if (req.method === 'POST' && pth.endsWith('/search')) return search(req);
    if (req.method === 'GET' && pth.endsWith('/models')) {
      if (!env.GROQ_API_KEY) return err(500, 'server key not set');
      const l = await listModels(env.GROQ_API_KEY);
      return new Response(JSON.stringify({ models: l }), { headers: { ...C, 'Content-Type': 'application/json' } });
    }
    if (req.method !== 'POST' || !new URL(req.url).pathname.endsWith('/chat/completions')) return err(404, 'not found');
    if (!env.GROQ_API_KEY) return err(500, 'server key not set');
    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const now = Date.now();
    const a = (hits.get(ip) || []).filter(t => now - t < 60000);
    if (a.length >= 20) return err(429, 'too many requests');
    a.push(now); hits.set(ip, a);
    if (hits.size > 5000) hits.clear();
    const uid = who(req);
    if (!(await qok(env, uid, 'chat'))) return err(429, 'limit:chat');
    await qinc(env, uid, 'chat');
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
    if (body.model && ids.includes(body.model)) ids = [body.model, ...ids.filter(x => x !== body.model)];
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
