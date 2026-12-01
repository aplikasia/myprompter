/**
 * MyPrompter: pelayan bayaran Premium (Cloudflare Workers, pelan percuma).
 *
 * Laluan:
 *   POST /create-bill  { plan: "monthly" | "yearly" }   (perlu log masuk)
 *   POST /verify       { paymentId }                    (perlu log masuk)
 *   POST /callback     dihantar oleh ToyyibPay selepas bayaran
 *   POST /ai           { prompt }  jana skrip dengan Google Gemini (perlu log masuk, had harian)
 *   GET  /             semakan kesihatan
 *
 * Tetapan (Settings > Variables and Secrets dalam Cloudflare):
 *   SERVICE_ACCOUNT      (Secret)  isi penuh fail JSON service account Firebase
 *   TOYYIBPAY_SECRET     (Secret)  User Secret Key ToyyibPay
 *   TOYYIBPAY_CATEGORY   (Text)    Kod kategori ToyyibPay
 *   TOYYIBPAY_BASE       (Text)    https://dev.toyyibpay.com (ujian) atau https://toyyibpay.com
 *   APP_URL              (Text)    https://aplikasia.github.io/myprompter/
 *   ALLOWED_ORIGIN       (Text)    https://aplikasia.github.io
 *   GEMINI_API_KEY       (Secret)  kunci API Google AI Studio (percuma)
 *   AI_DAILY_LIMIT       (Text)    had skrip AI sehari bagi setiap pengguna, lalai 10
 *   GEMINI_MODEL         (Text)    pilihan, lalai gemini-flash-latest
 *
 * Premium hanya diberi selepas API getBillTransactions ToyyibPay mengesahkan
 * bayaran berjaya dengan amaun yang betul. Harga dibaca dari Firestore, bukan dari app.
 */

const DEFAULT_PRICING = { premiumEnabled: false, monthly: 9.9, yearly: 79, yearlyEnabled: true, monthlyDays: 30, yearlyDays: 365 };

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
    const cors = {
      "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0] || "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Vary": "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

    try {
      if (req.method === "GET" && url.pathname === "/") return json({ ok: true, service: "MyPrompter pay" });

      if (req.method === "POST" && url.pathname === "/callback") {
        const form = await req.formData().catch(() => null);
        if (!form) return new Response("Bad request", { status: 400 });
        const id = String(form.get("order_id") || "");
        const status = String(form.get("status") || form.get("status_id") || "");
        const expected = md5(`${env.TOYYIBPAY_SECRET}${status}${id}${String(form.get("refno") || "")}ok`);
        // Tolak panggilan palsu sebelum menyentuh pangkalan data
        if (String(form.get("hash") || "").toLowerCase() !== expected) return new Response("Invalid hash", { status: 400 });
        if (status === "1" && /^[A-Za-z0-9]{10,40}$/.test(id)) await settle(env, id);
        return new Response("OK");
      }

      if (req.method === "POST" && (url.pathname === "/create-bill" || url.pathname === "/verify")) {
        const user = await verifyIdToken(env, req.headers.get("Authorization"));
        if (!user) return json({ error: "Sila log masuk semula." }, 401);
        const body = await req.json().catch(() => ({}));
        if (url.pathname === "/create-bill") return json(await createBill(env, user, body, url.origin));
        const id = String(body.paymentId || "");
        if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return json({ error: "Rujukan bayaran tidak sah." }, 400);
        const p = await fsGet(env, `payments/${id}`);
        if (!p || p.data.uid !== user.uid) return json({ error: "Bayaran tidak dijumpai." }, 404);
        return json(await settle(env, id));
      }
      if (req.method === "POST" && url.pathname === "/ai") {
        const user = await stage("AUTH", () => verifyIdToken(env, req.headers.get("Authorization")));
        if (!user) return json({ error: "Sila log masuk untuk menjana skrip." }, 401);
        if (!env.GEMINI_API_KEY) return json({ error: "Jana AI belum disambungkan. Guna pilihan ChatGPT." }, 503);
        const body = await req.json().catch(() => ({}));
        const prompt = String(body.prompt || "").slice(0, 6000);
        if (prompt.length < 20) return json({ error: "Arahan tidak lengkap." }, 400);
        const limit = Math.max(1, +(env.AI_DAILY_LIMIT || 10));
        const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
        const u = await stage("DB1", () => fsGet(env, `users/${user.uid}`));
        const d = (u && u.data) || {};
        const used = d.aiDay === today ? +d.aiCount || 0 : 0;
        if (used >= limit) return json({ error: `Had ${limit} skrip AI sehari telah dicapai. Cuba lagi esok, atau guna ChatGPT.` }, 429);
        const text = await stage("AI", () => gemini(env, prompt));
        await stage("DB2", () => fsPatch(env, `users/${user.uid}`, { aiDay: today, aiCount: used + 1 }));
        return json({ text, left: limit - used - 1 });
      }
      return json({ error: "Tidak dijumpai" }, 404);
    } catch (e) {
      if (!(e && e.userMessage)) console.error(e && e.stack || e);
      // kod peringkat (AUTH, DB1, AI, DB2) membantu kesan punca dari skrin pengguna; butiran penuh ada dalam log Worker
      return json({ error: e && e.userMessage ? e.userMessage : `Ralat pelayan${e && e.stage ? " (" + e.stage + ")" : ""}. Cuba lagi.` }, e && e.status || 500);
    }
  },
};

const stage = async (tag, fn) => { try { return await fn(); } catch (e) { if (e && typeof e === "object" && !e.stage) e.stage = tag; throw e; } };
const fail = (status, userMessage) => Object.assign(new Error(userMessage), { status, userMessage });

/* ---------------- AI (Google Gemini) ---------------- */

async function gemini(env, prompt) {
  const models = [env.GEMINI_MODEL || "gemini-flash-latest", "gemini-flash-lite-latest"];
  let last = 0;
  for (const m of models) {
    let r;
    try {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
      method: "POST",
      signal: AbortSignal.timeout(60000),
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.8, maxOutputTokens: 8192 } }),
    });
    } catch (e) {
      console.error("Gemini fetch", m, e && e.message);
      last = e && e.name === "TimeoutError" ? 504 : 503;
      continue;
    }
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      const t = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
      if (t.trim()) return t;
      last = 502;
      continue;
    }
    last = r.status;
    console.error("Gemini", m, r.status, JSON.stringify(d).slice(0, 300));
    if (r.status !== 429 && r.status !== 404 && r.status < 500) break;
  }
  if (last === 429) throw fail(429, "AI sedang sibuk. Cuba sebentar lagi, atau guna ChatGPT.");
  if (last === 504) throw fail(504, "AI mengambil masa terlalu lama. Cuba lagi, atau guna ChatGPT.");
  throw fail(502, "AI tidak dapat menjana skrip sekarang. Cuba lagi, atau guna ChatGPT.");
}

/* ---------------- Bayaran ---------------- */

async function createBill(env, user, body, selfOrigin) {
  const plan = body.plan === "yearly" ? "yearly" : "monthly";
  const ps = await fsGet(env, "settings/pricing");
  const p = { ...DEFAULT_PRICING, ...(ps ? ps.data : {}) };
  if (plan === "yearly" && !p.yearlyEnabled) throw fail(400, "Pelan tahunan tidak ditawarkan.");
  const price = Math.round(Number(p[plan]) * 100) / 100;
  if (!(price >= 1)) throw fail(400, "Harga belum ditetapkan oleh admin.");
  const days = Math.max(1, Math.round(Number(plan === "yearly" ? p.yearlyDays : p.monthlyDays) || 30));

  const prof = (await fsGet(env, `users/${user.uid}`))?.data || {};
  // Had kadar: satu bil setiap 20 saat bagi setiap pengguna
  if (prof.lastBillAt instanceof Date && Date.now() - prof.lastBillAt.getTime() < 20000) throw fail(429, "Tunggu sebentar sebelum cuba lagi.");
  await fsPatch(env, `users/${user.uid}`, { lastBillAt: new Date() });
  const email = user.email || prof.email || "";
  if (!email) throw fail(400, "Akaun anda tiada e-mel.");

  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  await fsCommit(env, [{
    update: { name: docName(env, `payments/${id}`), fields: enc({ uid: user.uid, email, plan, amount: price, days, status: "pending" }) },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }],
    currentDocument: { exists: false },
  }]);

  const res = await toyyib(env, "createBill", {
    userSecretKey: env.TOYYIBPAY_SECRET,
    categoryCode: env.TOYYIBPAY_CATEGORY,
    billName: "MyPrompter Premium",
    billDescription: plan === "yearly" ? "Langganan tahunan MyPrompter" : "Langganan bulanan MyPrompter",
    billPriceSetting: 1,
    billPayorInfo: prof.phone ? 1 : 0,
    billAmount: Math.round(price * 100),
    billReturnUrl: env.APP_URL,
    billCallbackUrl: `${selfOrigin}/callback`,
    billExternalReferenceNo: id,
    billTo: String(prof.name || "Pengguna MyPrompter").replace(/[^A-Za-z0-9 _]/g, "").slice(0, 60) || "Pengguna MyPrompter",
    billEmail: email,
    billPhone: prof.phone || "",
    billPaymentChannel: 2,
    billExpiryDays: 3,
  });
  const code = Array.isArray(res) && res[0] && res[0].BillCode;
  if (!code) {
    await fsPatch(env, `payments/${id}`, { status: "error", error: typeof res === "string" ? res.slice(0, 300) : JSON.stringify(res).slice(0, 300) });
    throw fail(502, "Bil tidak dapat dibuat. Cuba lagi atau hubungi admin.");
  }
  await fsPatch(env, `payments/${id}`, { billCode: code });
  return { url: `${env.TOYYIBPAY_BASE}/${code}`, paymentId: id };
}

/** Sahkan dengan ToyyibPay dan beri Premium. Selamat dipanggil berkali-kali. */
async function settle(env, id) {
  const snap = await fsGet(env, `payments/${id}`);
  if (!snap) return { status: "missing" };
  const pay = snap.data;
  if (pay.status === "paid") return { status: "paid" };
  if (!pay.billCode) return { status: pay.status };

  const txs = await toyyib(env, "getBillTransactions", { billCode: pay.billCode, userSecretKey: env.TOYYIBPAY_SECRET });
  const list = Array.isArray(txs) ? txs : [];
  const ok = list.find((t) => String(t.billpaymentStatus) === "1" &&
    (!t.billExternalReferenceNo || t.billExternalReferenceNo === id) &&
    parseFloat(t.billpaymentAmount) + 0.001 >= Number(pay.amount));
  if (!ok) {
    const failed = list.length > 0 && list.every((t) => String(t.billpaymentStatus) === "3");
    if (failed) await fsPatch(env, `payments/${id}`, { status: "failed" });
    return { status: failed ? "failed" : "pending" };
  }

  const u = await fsGet(env, `users/${pay.uid}`);
  const prev = u && u.data.premiumUntil instanceof Date ? u.data.premiumUntil.getTime() : 0;
  const until = new Date(Math.max(Date.now(), prev) + Number(pay.days) * 86400000);
  try {
    await fsCommit(env, [
      {
        update: { name: docName(env, `payments/${id}`), fields: enc({ status: "paid", refNo: String(ok.billpaymentInvoiceNo || ""), channel: String(ok.billpaymentChannel || ""), premiumUntil: until }) },
        updateMask: { fieldPaths: ["status", "refNo", "channel", "premiumUntil"] },
        updateTransforms: [{ fieldPath: "paidAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: { updateTime: snap.updateTime },
      },
      {
        update: { name: docName(env, `users/${pay.uid}`), fields: enc({ premiumUntil: until, plan: pay.plan }) },
        updateMask: { fieldPaths: ["premiumUntil", "plan"] },
      },
    ]);
  } catch (e) {
    if (e && e.precondition) return { status: "paid" }; // sudah diproses oleh panggilan lain
    throw e;
  }
  return { status: "paid", premiumUntil: until.getTime() };
}

async function toyyib(env, endpoint, params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) body.set(k, String(v ?? ""));
  const r = await fetch(`${env.TOYYIBPAY_BASE}/index.php/api/${endpoint}`, { method: "POST", body });
  const text = await r.text();
  try { return JSON.parse(text); } catch (e) { return text; }
}

/* ---------------- Token log masuk Firebase ---------------- */

let jwksCache = { at: 0, keys: [] };
async function verifyIdToken(env, header) {
  const m = /^Bearer (.+)$/.exec(header || "");
  if (!m) return null;
  const parts = m[1].split(".");
  if (parts.length !== 3) return null;
  const head = JSON.parse(b64urlText(parts[0]));
  const claims = JSON.parse(b64urlText(parts[1]));
  const pid = sa(env).project_id;
  const now = Math.floor(Date.now() / 1000);
  if (head.alg !== "RS256" || claims.aud !== pid || claims.iss !== `https://securetoken.google.com/${pid}` ||
      !(claims.exp > now) || !(claims.iat <= now + 300) || typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128) return null;
  if (Date.now() - jwksCache.at > 3600e3 || (!jwksCache.keys.some((k) => k.kid === head.kid) && Date.now() - jwksCache.at > 60e3)) {
    const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const okSig = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  return okSig ? { uid: claims.sub, email: claims.email || "" } : null;
}

/* ---------------- Firestore REST (service account) ---------------- */

let saCache = null;
function sa(env) {
  if (!saCache) saCache = JSON.parse(env.SERVICE_ACCOUNT);
  return saCache;
}
let tokenCache = { token: "", exp: 0 };
async function accessToken(env) {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60e3) return tokenCache.token;
  const s = sa(env);
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlJson({ alg: "RS256", typ: "JWT" });
  const body = b64urlJson({ iss: s.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const pem = s.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`)));
  const jwt = `${head}.${body}.${b64urlFromBytes(sig)}`;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const t = await r.json();
  if (!t.access_token) throw new Error("Token Google gagal: " + JSON.stringify(t));
  tokenCache = { token: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
  return tokenCache.token;
}
const docsBase = (env) => `projects/${sa(env).project_id}/databases/(default)/documents`;
const docName = (env, path) => `${docsBase(env)}/${path}`;

async function fsGet(env, path) {
  const r = await fetch(`https://firestore.googleapis.com/v1/${docName(env, path)}`, { headers: { Authorization: `Bearer ${await accessToken(env)}` } });
  if (r.status === 404) return null;
  const d = await r.json();
  if (!r.ok) throw new Error("Firestore get: " + JSON.stringify(d));
  return { data: dec(d.fields || {}), updateTime: d.updateTime };
}
async function fsPatch(env, path, obj) {
  const mask = Object.keys(obj).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
  const r = await fetch(`https://firestore.googleapis.com/v1/${docName(env, path)}?${mask}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: enc(obj) }),
  });
  if (!r.ok) throw new Error("Firestore patch: " + (await r.text()));
}
async function fsCommit(env, writes) {
  const r = await fetch(`https://firestore.googleapis.com/v1/${docsBase(env)}:commit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ writes }),
  });
  if (!r.ok) {
    const t = await r.text();
    const err = new Error("Firestore commit: " + t);
    if (/FAILED_PRECONDITION|ALREADY_EXISTS/.test(t)) err.precondition = true;
    throw err;
  }
}

function enc(obj) {
  const f = {};
  for (const [k, v] of Object.entries(obj)) f[k] = encVal(v);
  return f;
}
function encVal(v) {
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v === null || v === undefined) return { nullValue: null };
  return { stringValue: String(v) };
}
function dec(fields) {
  const o = {};
  for (const [k, v] of Object.entries(fields)) {
    if ("stringValue" in v) o[k] = v.stringValue;
    else if ("integerValue" in v) o[k] = Number(v.integerValue);
    else if ("doubleValue" in v) o[k] = v.doubleValue;
    else if ("booleanValue" in v) o[k] = v.booleanValue;
    else if ("timestampValue" in v) o[k] = new Date(v.timestampValue);
    else o[k] = null;
  }
  return o;
}

/* ---------------- base64url ---------------- */
function b64urlBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
const b64urlText = (s) => new TextDecoder().decode(b64urlBytes(s));
function b64urlFromBytes(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const b64urlJson = (o) => b64urlFromBytes(new TextEncoder().encode(JSON.stringify(o)));

/* ---------------- MD5 (untuk semakan hash ToyyibPay) ---------------- */
function md5(str) {
  const b = new TextEncoder().encode(str);
  const n = ((b.length + 8) >>> 6) + 1, x = new Uint32Array(n * 16);
  for (let i = 0; i < b.length; i++) x[i >> 2] |= b[i] << ((i % 4) * 8);
  x[b.length >> 2] |= 0x80 << ((b.length % 4) * 8);
  x[n * 16 - 2] = b.length * 8;
  const K = [], S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < x.length; o += 16) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const s = S[(i >> 4) * 4 + (i % 4)];
      const t = (A + F + K[i] + x[o + g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((t << s) | (t >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 255).toString(16).padStart(2, "0")).join("")).join("");
}
