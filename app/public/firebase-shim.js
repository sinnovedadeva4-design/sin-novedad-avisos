// Capa que conecta la app con Firebase (registro + base de datos).
// Ofrece a la app la misma interfaz que usaba la versión web: claude.use("db"), claude.use("user").
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification,
  updateProfile, signOut, browserLocalPersistence, setPersistence
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  waitForPendingWrites, clearIndexedDbPersistence,
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, onSnapshot, query, orderBy, limit, where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { FIREBASE_CONFIG, ADMIN_EMAIL } from "./config.js";

const configurado = !String(FIREBASE_CONFIG.apiKey).includes("PEGA_AQUI");
let app, auth, fs;
if (configurado) {
  app = initializeApp(FIREBASE_CONFIG);
  auth = getAuth(app);
  setPersistence(auth, browserLocalPersistence).catch(() => {});
  try {
    fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch (_) {
    fs = initializeFirestore(app, {});
  }
}
const conTope = (p, ms) => Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(new Error("tiempo")), ms))]);
// Botón «Reparar»: vacía la copia local de la base de datos antes de usarla (la sesión no se toca).
let limpieza = Promise.resolve();
try {
  if (fs && localStorage.getItem("sn_limpiar") === "1") {
    localStorage.removeItem("sn_limpiar");
    limpieza = conTope(clearIndexedDbPersistence(fs), 5000).catch((e) => console.error("Reparar", e));
  }
} catch (_) {}

// ---------- errores con los mismos códigos que esperaba la app ----------
const mapErr = (e) => ({
  code: e && e.code === "permission-denied" ? "permission"
      : e && e.code === "unavailable" ? "unavailable"
      : e && e.code === "resource-exhausted" ? "quota_exceeded"
      : (e && e.code) || "upstream_error",
  message: (e && e.message) || String(e)
});
const meta = (m) => ({ fromCache: !!m.fromCache, hasPendingWrites: !!m.hasPendingWrites });
const wrapDoc = (s) => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: meta(s.metadata) });
const wrapQ = (q) => ({ docs: q.docs.map(wrapDoc), size: q.size, empty: q.empty, metadata: meta(q.metadata), docChanges: () => [] });
const fail = (e) => { throw mapErr(e); };

function docRef(path) {
  const r = doc(fs, path);
  return {
    id: r.id, path,
    get: () => getDoc(r).then(wrapDoc, fail),
    set: (d, op) => (op ? setDoc(r, d, op) : setDoc(r, d)).catch(fail), // op = { merge: true }: cambia solo esos campos y conserva el resto
    update: (d) => updateDoc(r, d).catch(fail),
    delete: () => deleteDoc(r).catch(fail),
    onSnapshot: (next, err) => onSnapshot(r, (s) => next(wrapDoc(s)), (e) => err && err(mapErr(e))),
    collection: (p) => collRef(path + "/" + p)
  };
}
function qWrap(q) {
  return {
    where: (f, o, v) => qWrap(query(q, where(f, o, v))),
    orderBy: (f, d) => qWrap(query(q, orderBy(f, d || "asc"))),
    limit: (n) => qWrap(query(q, limit(n))),
    get: () => getDocs(q).then(wrapQ, fail),
    onSnapshot: (next, err) => onSnapshot(q, (s) => next(wrapQ(s)), (e) => err && err(mapErr(e)))
  };
}
function collRef(path) {
  const c = collection(fs, path);
  return {
    ...qWrap(c), path,
    doc: (id) => docRef(id ? path + "/" + id : doc(c).path),
    add: (d) => addDoc(c, d).then((r) => docRef(r.path), fail)
  };
}
const DB = { doc: docRef, collection: collRef };

// ---------- sesión ----------
const esAdmin = (u) => !!u && !!u.email && u.email.toLowerCase() === ADMIN_EMAIL.toLowerCase() && u.emailVerified;
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;

let resolveReady;
const ready = new Promise((r) => (resolveReady = r));
window.AUTH = {
  configurado, user: null, isAdmin: false, ready,
  async google() {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ prompt: "select_account" });
    // En la app instalada (pantalla completa) las ventanas emergentes fallan: usamos redirección.
    try { await signInWithPopup(auth, p); }
    catch (e) {
      if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) { try { sessionStorage.setItem("sn_redir", "1"); } catch (_) {} return signInWithRedirect(auth, p); }
      throw e;
    }
  },
  async entrar(email, pass) { await signInWithEmailAndPassword(auth, email, pass); },
  async crear(email, pass, nombre) {
    const c = await createUserWithEmailAndPassword(auth, email, pass);
    if (nombre) await updateProfile(c.user, { displayName: nombre }).catch(() => {});
    await sendEmailVerification(c.user).catch(() => {});
  },
  async recuperar(email) { await sendPasswordResetEmail(auth, email); },
  async salir() { await signOut(auth); },
  // true = no queda nada sin enviar; false = queda algo o no se ha podido comprobar a tiempo
  sinPendientes: (ms) => conTope(waitForPendingWrites(fs), ms).then(() => true, () => false),
  async llamar(nombre, datos) {
    const f = httpsCallable(getFunctions(app, "europe-west1"), nombre);
    const r = await f(datos || {});
    return r.data;
  }
};

if (configurado) {
  // Only check for a redirect sign-in if we started one: otherwise it loads Google's iframe and delays startup by seconds.
  let redir = false; try { redir = sessionStorage.getItem("sn_redir") === "1"; sessionStorage.removeItem("sn_redir"); } catch (_) {}
  if (redir) getRedirectResult(auth).catch((e) => { window.AUTH.redirectError = e; console.error("Login redirect", e); });
  let first = true;
  onAuthStateChanged(auth, (u) => {
    window.AUTH.user = u;
    window.AUTH.isAdmin = esAdmin(u);
    if (first) { first = false; limpieza.then(() => resolveReady(u)); }
    else location.reload();
  });
} else {
  resolveReady(null);
}

// ---------- la interfaz que usa la app ----------
window.claude = {
  async use(name) {
    await ready;
    const u = window.AUTH.user;
    if (name === "db") return u ? DB : null;
    if (name === "user") return u ? {
      isOwner: () => window.AUTH.isAdmin,
      canEdit: () => window.AUTH.isAdmin,
      id: async () => u.uid,
      can: async () => true,
      me: async () => ({ id: u.uid, name: u.displayName || u.email }),
      profiles: async () => ({})
    } : null;
    return null; // "sample" (IA) y otros no existen fuera de Claude
  }
};
