// Avisos al móvil (Firebase Cloud Messaging).
import { getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getMessaging, getToken, isSupported } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import { VAPID_KEY } from "./config.js";

const P = { disponible: false, activo: false, motivo: "" };
window.PUSH = P;
const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;

P.init = async (db, uid) => {
  P.db = db; P.uid = uid;
  let ok = false;
  try { ok = await isSupported(); } catch (_) { ok = false; }
  if (!ok || !("serviceWorker" in navigator) || !("Notification" in window)) {
    P.motivo = ios && !standalone()
      ? "Para recibir avisos en el iPhone, instala la app (Compartir → «Añadir a pantalla de inicio») y ábrela desde el icono."
      : "Este navegador no admite avisos. Prueba con Chrome o instala la app.";
    return;
  }
  if (String(VAPID_KEY).includes("PEGA_AQUI")) { P.motivo = "Los avisos aún no están configurados (falta la clave VAPID en config.js)."; return; }
  P.disponible = true;
  if (Notification.permission === "granted") {
    try {
      const s = await db.doc("push/" + uid).get();
      P.activo = s.exists;
      if (P.activo) {
        // refresca el token en silencio por si ha cambiado
        const reg = await navigator.serviceWorker.ready;
        const token = await getToken(getMessaging(getApp()), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
        if (token && token !== s.data().token) await db.doc("push/" + uid).set({ ...s.data(), token, actualizado: new Date().toISOString() });
      }
    } catch (_) {}
  }
};

P.activar = async (nombre) => {
  if (!P.disponible) throw new Error(P.motivo || "Avisos no disponibles");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Has bloqueado las notificaciones. Actívalas en los ajustes del móvil para esta app.");
  const reg = await navigator.serviceWorker.ready;
  const token = await getToken(getMessaging(getApp()), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
  if (!token) throw new Error("No se pudo obtener el permiso de avisos.");
  await P.db.doc("push/" + P.uid).set({ token, nombre, actualizado: new Date().toISOString(), dispositivo: navigator.userAgent.slice(0, 120) });
  P.activo = true;
};
