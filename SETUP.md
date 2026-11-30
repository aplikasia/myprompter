> **Tiada kad untuk pelan Blaze?** Ikut [SETUP-CLOUDFLARE.md](SETUP-CLOUDFLARE.md) untuk pelayan bayaran percuma. Langkah 1, 2, 5 dan 6 di bawah masih sama; langkah 4 (Cloud Functions) tidak diperlukan.

# Panduan pasang langganan Premium MyPrompter

Selagi langkah ini belum siap, app berjalan dalam **mod percuma**: tiada log masuk, dan semua ciri boleh digunakan.

Ciri Premium:
- Sunting terus di skrin bacaan
- Skrip ikut suara (mikrofon)

Sistem ini terdiri daripada:
- **Firebase Auth**: daftar dan log masuk (e-mel atau Google)
- **Firestore**: profil pengguna, status Premium, harga dan rekod bayaran
- **Cloud Functions**: cipta bil ToyyibPay dan sahkan bayaran (kunci rahsia ToyyibPay disimpan di sini, bukan dalam app)
- **ToyyibPay**: terima bayaran FPX dan kad
- **admin.html**: halaman admin untuk tetapkan caj, lihat bayaran dan beri Premium secara manual

Anda perlukan komputer, atau **Google Cloud Shell** (terminal dalam pelayar di shell.cloud.google.com), untuk langkah 4.

---

## 1. Cipta projek Firebase

1. Buka **console.firebase.google.com** dan tekan **Add project**. Namakan `myprompter`.
2. **Build → Authentication → Get started**. Hidupkan **Email/Password** dan **Google**.
3. **Authentication → Settings → Authorized domains**. Tambah `salehudin84-ctrl.github.io`.
4. **Build → Firestore Database → Create database**. Pilih lokasi `asia-southeast1 (Singapore)` dan mula dalam **production mode**.
5. **Project settings → General → Your apps → ikon Web `</>`**. Daftar app, kemudian salin nilai `firebaseConfig`.
6. Tukar pelan projek kepada **Blaze** (bayar ikut guna). Cloud Functions memerlukannya. Penggunaan kecil biasanya dalam kuota percuma, tetapi kad perlu didaftarkan. Tetapkan **budget alert** (contoh RM10) di Google Cloud Billing.

## 2. Isi config.js

Di GitHub, buka `config.js`, tekan ikon pensel, dan gantikan semua nilai `ISI_...` dengan nilai dari langkah 1.5. Tekan **Commit changes**.

Nilai ini selamat didedahkan. Keselamatan dijaga oleh `firestore.rules` dan Cloud Functions.

## 3. Sediakan ToyyibPay

1. Daftar di **toyyibpay.com**. Untuk ujian dahulu, daftar juga di **dev.toyyibpay.com** (sandbox, tiada wang sebenar).
2. Cipta **Kategori** baharu, contoh "Langganan MyPrompter". Salin **Kod Kategori**.
3. Salin **User Secret Key** dari profil akaun. **Jangan letak kunci ini dalam app atau GitHub.**

## 4. Pasang Cloud Functions dan peraturan Firestore

Dalam terminal (komputer atau Cloud Shell):

```bash
git clone https://github.com/salehudin84-ctrl/mc-prompter.git
cd mc-prompter
npm install -g firebase-tools
firebase login
firebase use --add            # pilih projek myprompter

cp functions/.env.example functions/.env
nano functions/.env           # isi TOYYIBPAY_CATEGORY, TOYYIBPAY_BASE, APP_URL

firebase functions:secrets:set TOYYIBPAY_SECRET   # tampal User Secret Key
cd functions && npm install && cd ..
firebase deploy --only functions,firestore:rules
```

Mula dengan `TOYYIBPAY_BASE=https://dev.toyyibpay.com` dan kunci serta kategori dari sandbox. Bila ujian berjaya, tukar kepada `https://toyyibpay.com` dengan kunci dan kategori sebenar, kemudian deploy semula.

## 5. Jadikan diri anda admin

1. Buka app dan **daftar akaun** dengan e-mel anda.
2. Firebase Console → **Authentication → Users**. Salin **User UID** akaun anda.
3. **Firestore → Start collection** → nama koleksi `admins` → Document ID: tampal UID tadi → tambah satu medan, contoh `role` = `admin` → Save.
4. Buka **https://salehudin84-ctrl.github.io/mc-prompter/admin.html** dan log masuk.

## 6. Tetapkan caj di halaman admin

Di halaman admin anda boleh:
- Tetapkan **harga bulanan** dan **tempoh hari**
- Hidupkan atau tutup **pelan tahunan** dan harganya
- Tutup **Wajibkan Premium** untuk buka semua ciri secara percuma (contoh: promosi)
- **Beri Premium secara manual** kepada pengguna yang bayar tunai atau pindahan bank
- Lihat **pelanggan aktif**, **kutipan 30 hari** dan **bayaran terkini**

Harga lalai jika admin belum simpan: RM9.90 sebulan (30 hari), RM79 setahun (365 hari).

## Cara bayaran berfungsi

1. Pengguna tekan **Langgan sekarang**.
2. Fungsi `createBill` baca harga dari Firestore (bukan dari app, jadi harga tidak boleh diubah oleh pengguna) dan cipta bil ToyyibPay.
3. Pengguna bayar di halaman ToyyibPay, kemudian dibawa kembali ke app.
4. ToyyibPay hantar notifikasi ke `toyyibpayCallback`. Hash disemak, kemudian status disahkan semula dengan API `getBillTransactions` sebelum Premium diberi.
5. App juga panggil `verifyPayment` bila pengguna kembali, sekiranya notifikasi lambat.
6. Premium ditambah dari tarikh tamat semasa, jadi pengguna boleh lanjutkan awal tanpa rugi hari.

## Had yang perlu tahu

- **Langganan tidak diperbaharui automatik.** ToyyibPay menggunakan bil sekali bayar, jadi pengguna perlu bayar semula bila tempoh tamat.
- **Skrip ikut suara** menggunakan pengecaman suara pelayar. Ia paling baik di **Chrome (Android atau komputer)**. Sokongan di iPhone terhad, dan ia perlukan internet.
- Kunci ciri dalam app hanya menyembunyikan ciri. Pengguna yang sangat teknikal mungkin boleh memintasnya, tetapi status Premium dan bayaran sentiasa disahkan di pelayan.
