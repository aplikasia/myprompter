/**
 * MyPrompter: fungsi pelayan untuk langganan Premium melalui ToyyibPay.
 *
 * createBill      - pengguna log masuk minta bil; harga diambil dari settings/pricing (bukan dari app)
 * toyyibpayCallback - ToyyibPay hantar status bayaran; hash disemak, kemudian disahkan semula dengan API
 * verifyPayment   - app semak status bila pengguna kembali dari halaman bayaran
 *
 * Premium hanya diberi selepas getBillTransactions mengesahkan bayaran berjaya dengan amaun yang betul.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2");
const { defineSecret, defineString } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();
const { FieldValue, Timestamp } = admin.firestore;

const REGION = "asia-southeast1";
setGlobalOptions({ region: REGION, maxInstances: 10 });

const TP_SECRET = defineSecret("TOYYIBPAY_SECRET");
const TP_CATEGORY = defineString("TOYYIBPAY_CATEGORY");
const TP_BASE = defineString("TOYYIBPAY_BASE", { default: "https://dev.toyyibpay.com" });
const APP_URL = defineString("APP_URL");

const DEFAULT_PRICING = { premiumEnabled: false, monthly: 9.9, yearly: 79, yearlyEnabled: true, monthlyDays: 30, yearlyDays: 365 };

async function getPricing() {
  const d = await db.doc("settings/pricing").get();
  return { ...DEFAULT_PRICING, ...(d.exists ? d.data() : {}) };
}

async function toyyib(endpoint, params) {
  const r = await fetch(`${TP_BASE.value()}/index.php/api/${endpoint}`, {
    method: "POST",
    body: new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])),
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch (e) { return text; }
}

const clean = (s, max) => String(s || "").replace(/[^A-Za-z0-9 _]/g, "").slice(0, max).trim();

exports.createBill = onCall({ secrets: [TP_SECRET] }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sila log masuk dahulu.");
  const uid = req.auth.uid;
  const plan = req.data && req.data.plan === "yearly" ? "yearly" : "monthly";
  const p = await getPricing();
  if (plan === "yearly" && !p.yearlyEnabled) throw new HttpsError("failed-precondition", "Pelan tahunan tidak ditawarkan.");
  const price = Math.round(Number(p[plan]) * 100) / 100;
  if (!(price >= 1)) throw new HttpsError("failed-precondition", "Harga belum ditetapkan oleh admin.");
  const days = Math.max(1, Math.round(Number(plan === "yearly" ? p.yearlyDays : p.monthlyDays) || 30));

  const prof = (await db.doc(`users/${uid}`).get()).data() || {};
  const email = req.auth.token.email || prof.email || "";
  if (!email) throw new HttpsError("failed-precondition", "Akaun anda tiada e-mel.");

  const ref = db.collection("payments").doc();
  await ref.set({ uid, email, plan, amount: price, days, status: "pending", createdAt: FieldValue.serverTimestamp() });

  const project = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || "{}").projectId;
  const res = await toyyib("createBill", {
    userSecretKey: TP_SECRET.value(),
    categoryCode: TP_CATEGORY.value(),
    billName: "MyPrompter Premium",
    billDescription: plan === "yearly" ? "Langganan tahunan MyPrompter" : "Langganan bulanan MyPrompter",
    billPriceSetting: 1,
    billPayorInfo: prof.phone ? 1 : 0,
    billAmount: Math.round(price * 100),
    billReturnUrl: APP_URL.value(),
    billCallbackUrl: `https://${REGION}-${project}.cloudfunctions.net/toyyibpayCallback`,
    billExternalReferenceNo: ref.id,
    billTo: clean(prof.name || "Pengguna MyPrompter", 60) || "Pengguna MyPrompter",
    billEmail: email,
    billPhone: prof.phone || "",
    billPaymentChannel: 2,
    billExpiryDays: 3,
  });

  const code = Array.isArray(res) && res[0] && res[0].BillCode;
  if (!code) {
    await ref.update({ status: "error", error: typeof res === "string" ? res : JSON.stringify(res) });
    throw new HttpsError("internal", "Bil tidak dapat dibuat. Cuba lagi atau hubungi admin.");
  }
  await ref.update({ billCode: code });
  return { url: `${TP_BASE.value()}/${code}`, paymentId: ref.id };
});

/** Sahkan dengan ToyyibPay, kemudian beri Premium. Selamat dipanggil berkali-kali. */
async function settle(paymentId) {
  const ref = db.doc(`payments/${paymentId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: "missing" };
  const pay = snap.data();
  if (pay.status === "paid") return { status: "paid" };
  if (!pay.billCode) return { status: pay.status };

  const txs = await toyyib("getBillTransactions", { billCode: pay.billCode, userSecretKey: TP_SECRET.value() });
  const list = Array.isArray(txs) ? txs : [];
  const ok = list.find((t) => String(t.billpaymentStatus) === "1" &&
    (!t.billExternalReferenceNo || t.billExternalReferenceNo === paymentId) &&
    parseFloat(t.billpaymentAmount) + 0.001 >= pay.amount);
  if (!ok) {
    const failed = list.length && list.every((t) => String(t.billpaymentStatus) === "3");
    if (failed) await ref.update({ status: "failed" });
    return { status: failed ? "failed" : "pending" };
  }

  return db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (cur.data().status === "paid") return { status: "paid" };
    const uref = db.doc(`users/${pay.uid}`);
    const u = await tx.get(uref);
    const now = Date.now();
    const prev = u.exists && u.data().premiumUntil ? u.data().premiumUntil.toMillis() : 0;
    const until = Timestamp.fromMillis(Math.max(now, prev) + pay.days * 86400000);
    tx.set(uref, { premiumUntil: until, plan: pay.plan }, { merge: true });
    tx.update(ref, { status: "paid", paidAt: FieldValue.serverTimestamp(), refNo: ok.billpaymentInvoiceNo || "", channel: ok.billpaymentChannel || "", premiumUntil: until });
    return { status: "paid", premiumUntil: until.toMillis() };
  });
}

exports.toyyibpayCallback = onRequest({ secrets: [TP_SECRET] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("Method not allowed"); return; }
  const b = req.body || {};
  const expected = crypto.createHash("md5").update(`${TP_SECRET.value()}${b.status || b.status_id || ""}${b.order_id || ""}${b.refno || ""}ok`).digest("hex");
  if (!b.hash || String(b.hash).toLowerCase() !== expected) { res.status(400).send("Invalid hash"); return; }
  try {
    if (String(b.status || b.status_id) === "1" && b.order_id) await settle(String(b.order_id));
    else if (String(b.status || b.status_id) === "3" && b.order_id) await db.doc(`payments/${b.order_id}`).update({ status: "failed", reason: String(b.reason || "") }).catch(() => {});
    res.send("OK");
  } catch (e) {
    console.error(e);
    res.status(500).send("Error");
  }
});

exports.verifyPayment = onCall({ secrets: [TP_SECRET] }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sila log masuk dahulu.");
  const id = req.data && String(req.data.paymentId || "");
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new HttpsError("invalid-argument", "Rujukan bayaran tidak sah.");
  const snap = await db.doc(`payments/${id}`).get();
  if (!snap.exists || snap.data().uid !== req.auth.uid) throw new HttpsError("not-found", "Bayaran tidak dijumpai.");
  return settle(id);
});
