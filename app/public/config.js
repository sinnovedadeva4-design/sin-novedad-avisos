// ============================================================
//  CONFIGURACIÓN DE SIN NOVEDAD  —  rellena estos datos
// ============================================================
// 1) Pega aquí el bloque "firebaseConfig" que te da Firebase
//    (Consola de Firebase → ⚙ Configuración del proyecto → Tus apps → Web).
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAr_bwnFo3DtW5UFZr9tEStH0vqelUjh5o",
  authDomain: "sin-novedad-eva4.web.app",
  projectId: "sin-novedad-eva4",
  storageBucket: "sin-novedad-eva4.firebasestorage.app",
  messagingSenderId: "1039881938534",
  appId: "1:1039881938534:web:48d31dc1dca36cfc44efa7"
};

// 2) Tu correo de Google: esa cuenta será la del ADMINISTRADOR.
//    Tiene que ser EXACTAMENTE el mismo que pongas en firestore.rules.
export const ADMIN_EMAIL = "eric.romrub1996@gmail.com";

// 3) (Para los avisos al móvil) Clave VAPID: Firebase → Configuración del proyecto →
//    Cloud Messaging → Certificados push web → "Generar par de claves". Pega la clave pública.
export const VAPID_KEY = "BD8pN6Yy3dDCB3ogOpzCLuqyceTgjU7T4oaRQ91597qVlsjbptEiRRTtdjzymIfUfrkhBeB90TFwQJOeO_VRiMc";

// 4) Correo automático a la oficina de seguridad cuando se aprueba un cambio (EmailJS, gratis).
//    Rellena los tres datos que te da emailjs.com. Mientras estén vacíos, no se envía nada.
export const OFICINA_EMAIL = "seguridad_eva4@mde.es";
export const EMAILJS = {
  serviceId: "service_6wl9o6o",   // Email Services → tu servicio de Gmail → "Service ID" (ej. service_abc123)
  templateId: "template_z8ucsws",  // Email Templates → tu plantilla → "Template ID" (ej. template_xyz789)
  publicKey: "K5ItY_a4sI740BX4r"    // Account → General → "Public Key"
};
