/*
 * Tetapan MyPrompter.
 * Isi nilai firebase dari Firebase Console > Project settings > Your apps > Web app > Config.
 * Selagi nilai bermula dengan ISI_, app berjalan dalam mod percuma (tiada log masuk, semua ciri dibuka).
 * Nilai ini selamat untuk didedahkan; keselamatan dijaga oleh firestore.rules dan Cloud Functions.
 */
window.MP_CONFIG = {
  region: "asia-southeast1",
  firebase: {
    apiKey: "ISI_API_KEY",
    authDomain: "ISI_PROJECT_ID.firebaseapp.com",
    projectId: "ISI_PROJECT_ID",
    storageBucket: "ISI_PROJECT_ID.appspot.com",
    messagingSenderId: "ISI_SENDER_ID",
    appId: "ISI_APP_ID"
  }
};
