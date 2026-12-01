# Pelayan bayaran percuma dengan Cloudflare Workers

Gantian kepada Cloud Functions (yang perlukan pelan Blaze). Firebase kekal pada pelan **Spark (percuma)**.

Kod pelayan: [`worker/worker.js`](worker/worker.js)

## 1. Muat turun kunci service account Firebase

1. Firebase Console → **Settings → General** → tab **Service accounts**.
2. Tekan **Generate new private key** → **Generate key**. Satu fail `.json` dimuat turun.
3. **Rahsiakan fail ini.** Jangan muat naik ke GitHub atau kongsi dengan sesiapa. Ia memberi akses penuh ke pangkalan data.

## 2. Sediakan ToyyibPay sandbox

1. Daftar di **dev.toyyibpay.com** (ujian, tiada wang sebenar).
2. Cipta **Kategori**, contoh "Langganan MyPrompter". Salin **Kod Kategori**.
3. Salin **User Secret Key** dari profil akaun.

## 3. Cipta Worker di Cloudflare

1. Log masuk **dash.cloudflare.com** → **Workers & Pages** → **Create** → **Start with Hello World** (atau *Create Worker*).
2. Nama: `myprompter-pay` → **Deploy**.
3. Tekan **Edit code**. Padam semua kod, tampal isi penuh `worker/worker.js` dari GitHub, kemudian tekan **Deploy**.
4. Salin alamat Worker, contoh `https://myprompter-pay.NAMA-ANDA.workers.dev`.

## 4. Isi tetapan Worker

Worker → **Settings → Variables and Secrets** → **Add**:

| Nama | Jenis | Nilai |
|---|---|---|
| `SERVICE_ACCOUNT` | Secret | Buka fail `.json` dari langkah 1 dengan Notepad, salin **semua** isinya |
| `TOYYIBPAY_SECRET` | Secret | User Secret Key ToyyibPay |
| `TOYYIBPAY_CATEGORY` | Text | Kod Kategori ToyyibPay |
| `TOYYIBPAY_BASE` | Text | `https://dev.toyyibpay.com` (ujian) |
| `APP_URL` | Text | `https://aplikasia.github.io/myprompter/` |
| `ALLOWED_ORIGIN` | Text | `https://aplikasia.github.io` |

Tekan **Deploy** selepas menyimpan.

Semak: buka alamat Worker dalam pelayar. Ia sepatutnya papar `{"ok":true,"service":"MyPrompter pay"}`.

## 5. Sambungkan app

Dalam `config.js` di GitHub, isi `api` dengan alamat Worker dari langkah 3.4, kemudian **Commit changes**.

## 6. Uji

1. Di halaman admin, tetapkan harga dan **hidupkan Wajibkan Premium**.
2. Dalam app, log masuk, tekan butang pensel atau mikrofon di skrin bacaan, kemudian **Langgan sekarang**.
3. Di halaman bayaran sandbox ToyyibPay, buat bayaran ujian.
4. Selepas kembali ke app, Premium sepatutnya aktif, dan bayaran muncul di halaman admin.

## 7. Tukar kepada bayaran sebenar

1. Dapatkan User Secret Key dan Kod Kategori dari akaun **toyyibpay.com** sebenar.
2. Kemas kini `TOYYIBPAY_SECRET`, `TOYYIBPAY_CATEGORY`, dan tukar `TOYYIBPAY_BASE` kepada `https://toyyibpay.com`.
3. Deploy semula Worker.

## Keselamatan

- Harga dibaca dari Firestore (`settings/pricing`), bukan dari app, jadi pengguna tidak boleh ubah harga.
- Setiap permintaan dari app disahkan dengan token log masuk Firebase.
- Premium hanya diberi selepas API `getBillTransactions` ToyyibPay mengesahkan bayaran berjaya dengan amaun yang betul. Notifikasi dari ToyyibPay hanya mencetuskan semakan ini, jadi notifikasi palsu tidak memberi Premium.
- Setiap bayaran hanya diproses sekali.


## Jana skrip dengan AI (Google Gemini, percuma)

1. Buka https://aistudio.google.com/apikey dan log masuk dengan akaun Google.
2. Tekan **Create API key** dan salin kunci itu.
3. Di Cloudflare, Worker **myprompter-pay** > **Settings** > **Variables and Secrets** > **Add**:
   - Jenis **Secret**, nama `GEMINI_API_KEY`, nilai: kunci tadi.
   - (Pilihan) Jenis **Text**, nama `AI_DAILY_LIMIT`, nilai `10` (had skrip sehari bagi setiap pengguna).
4. Kemas kini kod Worker: salin semua isi `worker/worker.js` dari GitHub, tampal di editor Cloudflare, tekan **Deploy**.
