// Sin Novedad · Avisos al móvil (se ejecuta en GitHub Actions cada ~10 minutos).
// 1) Avisa a quien pidió un cambio cuando se lo aceptan o rechazan, y a quien recibe una petición nueva.
// 2) Entre las 21:00 y las 22:59 (hora de España), avisa a quien tiene guardia o imaginaria MAÑANA (una vez al día).
const admin = require("firebase-admin");
const FRASES = require("./frases.json");
const ADMIN_EMAIL = "eric.romrub1996@gmail.com";

const sa = JSON.parse(process.env.FIREBASE_SA || "{}");
if (!sa.project_id) { console.error("Falta el secreto FIREBASE_SA"); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();
const prueba = (process.env.PRUEBA || "").toLowerCase().startsWith("s");

const fmt = (d, o) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", ...o }).format(d);
const frase = () => FRASES[Math.floor(Math.random() * FRASES.length)];
const msg = (token, title, body) => ({ token, notification: { title, body }, webpush: { fcmOptions: { link: "/" } } });

const fechaCorta = (k) => { const [y, m, d] = String(k || "").split("-"); return d ? `${Number(d)}/${Number(m)}` : ""; };
const servicio = (t) => (t === "I" ? "imaginaria" : "guardia");

async function tokensDe(nombre) {
  const q = await db.collection("push").where("nombre", "==", nombre).get();
  return q.docs.filter((d) => d.data().token).map((d) => ({ token: d.data().token, ref: d.ref }));
}
// Apunta en cada móvil el último aviso (o el fallo), para que el administrador vea en la app que les llegan.
async function anotar(refs, responses, title) {
  const now = new Date().toISOString();
  await Promise.all(responses.map((x, i) => {
    if (x.success) return refs[i].update({ ultimo: now, ultimoTitulo: title, fallo: admin.firestore.FieldValue.delete() }).catch(() => {});
    if (x.error && /registration-token-not-registered|invalid-registration-token/.test(x.error.code)) return refs[i].delete().catch(() => {});
    return refs[i].update({ fallo: now, falloMotivo: String((x.error && x.error.code) || "desconocido") }).catch(() => {});
  }));
}
let ENVIADOS = 0; const ERRORES = [];
{ const ce = console.error; console.error = (...a) => { ERRORES.push(a.map((x) => String(x && x.message || x)).join(" ").slice(0, 160)); ce(...a); }; }
// 🩺 Deja en app/estado cuándo pasó, si hubo errores y cuántos avisos se mandaron (lo ve el admin en la app).
async function guardarEstado(ahora) {
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" }), ref = db.doc("app/estado");
  const prev = (await ref.get()).data() || {}, ev = prev.envios || {};
  const ayerK = (() => { const d = new Date(hoyK + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
  const envios = ev.dia === hoyK ? { dia: hoyK, hoy: (ev.hoy || 0) + ENVIADOS, ayer: ev.ayer || 0 } : { dia: hoyK, hoy: ENVIADOS, ayer: ev.dia === ayerK ? (ev.hoy || 0) : 0 };
  await ref.set({ ultimaPasada: ahora.toISOString(), version: VERSION_ROBOT, errores: ERRORES.slice(0, 5), envios }, { merge: true });
}
async function enviarA(nombre, title, body) {
  const ts = await tokensDe(nombre);
  if (!ts.length) return 0;
  const r = await admin.messaging().sendEach(ts.map((t) => msg(t.token, title, body)));
  await anotar(ts.map((t) => t.ref), r.responses, title);
  ENVIADOS += r.successCount;
  return r.successCount;
}

const movsDe = (c) => Array.isArray(c.movs) ? c.movs : [
  c.diaSolicitante && { dia: c.diaSolicitante, t: c.tipoSolicitante, sale: c.solicita, entra: c.otro },
  c.diaOtro && { dia: c.diaOtro, t: c.tipoOtro, sale: c.otro, entra: c.solicita },
  c.par && { dia: c.par.diaSolicitante, t: c.par.tipoSolicitante, sale: c.solicita, entra: c.otro },
  c.par && { dia: c.par.diaOtro, t: c.par.tipoOtro, sale: c.otro, entra: c.solicita },
  c.extra && { dia: c.extra.dia, t: c.extra.tipo, sale: c.extra.de, entra: c.extra.a },
].filter(Boolean);
const esTriple = (c) => Array.isArray(c.movs);

// Respuestas y peticiones de cambio de los últimos 2 días que aún no se han avisado.
// Pendientes que ya no se pueden aceptar (plazo cerrado o día pasado): se marcan como caducados.
async function conAnexo() { try { const s = await db.doc("app/ajustes").get(); return !!(s.exists && s.data().anexo); } catch (e) { return false; } }
async function caducarPendientes(ahora) {
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" }), P = await leerPlazos(), anexo = await conAnexo();
  const q = await db.collection("cambios").where("estado", "==", "pendiente").get();
  let n = 0;
  for (const d of q.docs) {
    const ms = movsDe(d.data()).map((m) => m.dia).filter(Boolean);
    const lim = (() => { const d = new Date(hoyK + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 2); return d.toISOString().slice(0, 10); })();
    const pasado = ms.some((k) => k < hoyK), tarde = !pasado && ms.some((k) => k < lim), plazo = !anexo && ms.some((k) => hoyK >= cierreDe(k.slice(0, 7), P)); // con Anexo A, fuera de plazo sigue valiendo
    if (!pasado && !tarde && !plazo) continue; // menos de 48 h: ya no se puede aceptar
    await d.ref.update({ estado: "caducado", resuelto: ahora.toISOString(), motivo: pasado ? "pasado" : tarde ? "antelacion" : "plazo" });
    n++;
  }
  if (n) console.log(`✔ Pendientes caducados: ${n}`);
}

async function avisosCambios(ahora) {
  const desde = new Date(ahora.getTime() - 2 * 864e5).toISOString();
  let n = 0;
  const resp = await db.collection("cambios").where("resuelto", ">=", desde).get();
  for (const doc of resp.docs) {
    const c = doc.data();
    if (c.avisadoResp || !["aceptado", "rechazado", "caducado"].includes(c.estado)) continue;
    if (c.estado === "caducado") {
      const m0c = movsDe(c)[0] || {}, txt = c.motivo === "pasado" ? "el día ya pasó sin que se aceptara" : c.motivo === "antelacion" ? "quedaban menos de 48 h y no se aceptó a tiempo" : "se cerró el plazo de cambios sin que se aceptara";
      const a = esTriple(c) ? [c.solicita, c.otro, c.tercero] : [c.solicita];
      for (const p of a) n += await enviarA(p, "⌛ Cambio caducado", `Tu cambio de la ${servicio(m0c.t)} del ${fechaCorta(m0c.dia)}${esTriple(c) ? " (a tres)" : ` con ${c.otro}`} ha caducado: ${txt}.`);
      await doc.ref.update({ avisadoResp: true });
      continue;
    }
    const m0 = movsDe(c)[0] || {}, quien = c.porAdmin && c.estado === "aceptado" ? "El administrador" : c.otro;
    if (esTriple(c)) {
      for (const p of [c.solicita, c.otro, c.tercero]) {
        n += c.estado === "aceptado"
          ? await enviarA(p, "Cambio a tres aceptado ✅", `El cambio a tres entre ${c.solicita}, ${c.otro} y ${c.tercero} ya está hecho. ¡Sin novedad!`)
          : (p === c.rechazadoPor ? 0 : await enviarA(p, "Cambio a tres rechazado ❌", `${c.rechazadoPor || "Alguien"} ha rechazado el cambio a tres.`));
      }
    } else {
      n += c.estado === "aceptado"
        ? await enviarA(c.solicita, "Cambio aceptado ✅", `${quien} ha aceptado tu cambio de la ${servicio(m0.t)} del ${fechaCorta(m0.dia)}. ¡Sin novedad!`)
        : await enviarA(c.solicita, "Cambio rechazado ❌", `${c.rechazadoPor || c.otro} ha rechazado tu cambio de la ${servicio(m0.t)} del ${fechaCorta(m0.dia)}.`);
    }
    await doc.ref.update({ avisadoResp: true });
  }
  const nuevas = await db.collection("cambios").where("creado", ">=", desde).get();
  for (const doc of nuevas.docs) {
    const c = doc.data();
    if (c.avisadoPend || c.estado !== "pendiente") continue;
    const nota = c.nota ? ` 📝 «${c.nota}»` : "";
    if (esTriple(c)) {
      for (const p of [c.otro, c.tercero]) {
        const da = movsDe(c).find((m) => m.sale === p) || {};
        n += await enviarA(p, "Te proponen un cambio a tres 🔁", `${c.solicita} propone un cambio a tres con ${p === c.otro ? c.tercero : c.otro}: tú das tu ${servicio(da.t)} del ${fechaCorta(da.dia)}. Entra para verlo.${nota}`);
      }
    } else {
      const m = movsDe(c).find((x) => x.sale === c.otro) || movsDe(c)[0] || {};
      n += await enviarA(c.otro, "Te piden un cambio 🔄", `${c.solicita} te pide un cambio por tu ${servicio(m.t)} del ${fechaCorta(m.dia)}. Entra en la app para aceptarlo o rechazarlo.${nota}`);
    }
    await doc.ref.update({ avisadoPend: true });
  }
  console.log(`✔ Avisos de cambios enviados: ${n}`);
}

// Cuando se publica un cuadrante nuevo: aviso a todos con los días que quedan hasta el 25 del mes anterior.
const MESES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
// Plazo de cambios: el día 25 del mes anterior (desde las 00:00 ya no se puede), salvo otra fecha puesta por el admin en app/plazos.
const PLAZOS_BASE = { "2027-01": "2026-11-25" };
const cierreBase = (m) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 2, 25)).toISOString().slice(0, 10); };
async function leerPlazos() { try { const s = await db.doc("app/plazos").get(); return (s.exists && s.data().meses) || {}; } catch (e) { return {}; } }
const cierreDe = (m, P) => P[m] || PLAZOS_BASE[m] || cierreBase(m);
const menos1 = (k) => new Date(Date.parse(k) - 864e5).toISOString().slice(0, 10);
const fechaTxt = (k) => `${Number(k.slice(8))} de ${MESES[Number(k.slice(5, 7)) - 1]}`;
const unir = (l) => l.length > 1 ? l.slice(0, -1).join(", ") + " y " + l[l.length - 1] : l[0];
async function avisoPublicado(ahora) {
  const ref = db.doc("app/publicado"), snap = await ref.get();
  if (!snap.exists) return;
  const d = snap.data() || {}, avisados = d.avisados || [];
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" }), cur = hoyK.slice(0, 7);
  const nuevos = (d.meses || []).filter((m) => m > cur && !avisados.includes(m)).sort();
  if (!nuevos.length) return;
  const m = nuevos[0], [y, mo] = m.split("-").map(Number);
  const P = await leerPlazos(), cierre = cierreDe(m, P), ult = menos1(cierre);
  const grupo = nuevos.filter((x) => cierreDe(x, P) === cierre), mesN = unir(grupo.map((x) => MESES[Number(x.slice(5)) - 1]));
  const dias = Math.round((Date.parse(ult) - Date.parse(hoyK)) / 864e5);
  const body = dias < 0 ? `Ya está colgado el cuadrante de ${mesN}. Entra en la app para verlo.`
    : dias === 0 ? `Ya está el cuadrante de ${mesN}. Hoy, ${fechaTxt(ult)}, es el último día para pedir cambios.`
    : `Ya está el cuadrante de ${mesN}. Tenéis hasta el ${fechaTxt(ult)} para pedir cambios: os quedan ${dias} día${dias > 1 ? "s" : ""}.`;
  const q = await db.collection("push").get();
  const nombres = [...new Set(q.docs.map((x) => (x.data() || {}).nombre).filter(Boolean))];
  let n = 0;
  for (const p of nombres) n += await enviarA(p, `📅 Cuadrante de ${mesN} publicado`, body);
  await ref.update({ avisados: [...avisados, ...nuevos] });
  console.log(`✔ Aviso de cuadrante publicado (${nuevos.join(", ")}): ${n}`);
}

// Comunicados nuevos del mando: aviso a todos (una vez por comunicado).
async function avisoComunicados(ahora) {
  const desde = new Date(ahora.getTime() - 2 * 864e5).toISOString();
  const q = await db.collection("comunicados").where("fecha", ">=", desde).get();
  const nuevos = q.docs.filter((d) => !(d.data() || {}).avisado);
  if (!nuevos.length) return;
  const push = await db.collection("push").get();
  const nombres = [...new Set(push.docs.map((x) => (x.data() || {}).nombre).filter(Boolean))];
  let n = 0;
  for (const d of nuevos) {
    const c = d.data(), txt = String(c.texto || "").replace(/\*\*/g, "");
    const cuerpo = c.titulo ? `${c.titulo} · Toca para leerlo entero` : (txt.length > 180 ? txt.slice(0, 177) + "… (toca para leer más)" : txt);
    for (const p of nombres) n += await enviarA(p, "📢 Comunicado", cuerpo);
    await d.ref.update({ avisado: true });
  }
  console.log(`✔ Comunicados avisados: ${nuevos.length} (${n} envíos)`);
}

// Último día de plazo (desde las 10:00): "hoy es el último día, mañana se cierran los cambios" a todos. Una vez por fecha de cierre.
async function avisoCierre(ahora) {
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" });
  const hora = Number(fmt(ahora, { hour: "2-digit", hour12: false }));
  if (hora < 10) return;
  const P = await leerPlazos(), cur = hoyK.slice(0, 7);
  const g = await db.collection("guardias").where(admin.firestore.FieldPath.documentId(), ">", cur + "-31").get();
  const meses = [...new Set(g.docs.map((d) => d.id.slice(0, 7)).filter((m) => /^\d{4}-\d\d$/.test(m)))].sort();
  const grupo = meses.filter((m) => menos1(cierreDe(m, P)) === hoyK);
  if (!grupo.length) { console.log("Cierre de cambios: hoy no es el último día de plazo de ningún mes (" + meses.map((m) => m + "→" + cierreDe(m, P)).join(", ") + ")."); return; }
  const cierre = cierreDe(grupo[0], P), ref = db.doc("avisosCierre/" + cierre);
  if ((await ref.get()).exists) { console.log("Cierre de cambios: el aviso del " + cierre + " ya se mandó."); return; }
  const mesN = unir(grupo.map((m) => MESES[Number(m.slice(5)) - 1]));
  const push = await db.collection("push").get();
  const nombres = [...new Set(push.docs.map((x) => (x.data() || {}).nombre).filter(Boolean))];
  let n = 0;
  for (const p of nombres) n += await enviarA(p, "⏰ Hoy es el último día para pedir cambios", (await conAnexo()) ? `Mañana, ${fechaTxt(cierre)}, se cierra el plazo de ${mesN}. Después solo se podrán hacer cambios justificados: la solicitud (Anexo A) irá automáticamente a seguridad.` : `Mañana, ${fechaTxt(cierre)}, se cierran los cambios de ${mesN}. Lo que no esté aceptado hoy ya no se podrá hacer.`);
  await ref.set({ fecha: ahora.toISOString(), meses: grupo, enviados: n });
  console.log(`✔ Aviso de cierre (${cierre}): ${n}`);
}

// Avisa al administrador si alguien queda con servicio el día que sale de guardia (una vez por fallo).
async function avisosFallos(ahora) {
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" });
  const q = await db.collection("guardias").where(admin.firestore.FieldPath.documentId(), ">=", hoyK).get();
  const g = {}; q.docs.forEach((d) => { g[d.id] = (d.data() || {}).s || {}; });
  const prev = (k) => { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
  const ap = await db.collection("aprobados").where("email", "==", ADMIN_EMAIL).get();
  if (ap.empty) return;
  const yo = ap.docs[0].data().nombre;
  let n = 0;
  for (const [k, s] of Object.entries(g)) {
    const ant = g[prev(k)];
    if (!ant) continue;
    for (const [p, t] of Object.entries(s)) {
      if (!["G", "I", "I/E"].includes(t) || ant[p] !== "G") continue;
      const id = `${k}_${p}`.replace(/[^\w-]/g, "_"), ref = db.doc("fallosAvisados/" + id);
      if ((await ref.get()).exists) continue;
      n += await enviarA(yo, "⚠️ Fallo en el cuadrante", `${p} sale de guardia el ${fechaCorta(k)} y tiene ${t === "G" ? "guardia" : "imaginaria"} ese día. Revísalo en la app.`);
      await ref.set({ fecha: ahora.toISOString() });
    }
  }
  if (n) console.log(`✔ Avisos de fallos al administrador: ${n}`);
}

// 📋 Lunes desde las 9:00: resumen de la semana para el administrador (una vez por semana).
// 📊 Día 1 (desde las 9:00): resumen del mes anterior al administrador (una vez por mes).
async function resumenMensual(ahora) {
  const dia = Number(fmt(ahora, { day: "numeric" })), hora = Number(fmt(ahora, { hour: "2-digit", hour12: false }));
  if (dia !== 1 || hora < 9) return;
  const y = Number(fmt(ahora, { year: "numeric" })), m = Number(fmt(ahora, { month: "numeric" }));
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1, mm = `${py}-${String(pm).padStart(2, "0")}`;
  const ref = db.doc("resumenes/mes-" + mm);
  if ((await ref.get()).exists) return;
  const ap = await db.collection("aprobados").where("email", "==", ADMIN_EMAIL).get();
  if (ap.empty) return;
  const yo = ap.docs[0].data().nombre;
  const q = await db.collection("guardias").where(admin.firestore.FieldPath.documentId(), ">=", mm + "-01").where(admin.firestore.FieldPath.documentId(), "<=", mm + "-31").get();
  const G = {};
  q.docs.forEach((d) => { for (const [p, t] of Object.entries((d.data() || {}).s || {})) if (t === "G") G[p] = (G[p] || 0) + 1; });
  const L = Object.entries(G).sort((a, b) => b[1] - a[1]);
  if (!L.length) { await ref.set({ fecha: ahora.toISOString(), texto: "sin datos" }); return; }
  const media = L.reduce((a, x) => a + x[1], 0) / L.length, carg = L.filter((x) => x[1] >= media + 2).map((x) => `${x[0]} (${x[1]})`);
  const MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"][pm - 1];
  const body = `${MES[0].toUpperCase() + MES.slice(1)}: más guardias ${L[0][0]} (${L[0][1]}), menos ${L[L.length - 1][0]} (${L[L.length - 1][1]}), media ${media.toFixed(1)}.${carg.length ? " ⚠️ Van cargados: " + carg.join(", ") + "." : ""} Detalle en Cambios → Resumen del mes.`;
  const n = await enviarA(yo, "📊 Resumen de " + MES, body);
  await ref.set({ fecha: ahora.toISOString(), texto: body, enviados: n });
  console.log(`✔ Resumen mensual: ${body}`);
}

async function resumenSemanal(ahora) {
  const dia = fmt(ahora, { weekday: "short" }), hora = Number(fmt(ahora, { hour: "2-digit", hour12: false }));
  if (!/^(lun|mon)/i.test(dia) || hora < 9) return;
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" }), ref = db.doc("resumenes/" + hoyK);
  if ((await ref.get()).exists) return;
  const ap = await db.collection("aprobados").where("email", "==", ADMIN_EMAIL).get();
  if (ap.empty) return;
  const yo = ap.docs[0].data().nombre, desde = new Date(ahora.getTime() - 7 * 864e5).toISOString();
  const res = await db.collection("cambios").where("resuelto", ">=", desde).get();
  const est = (x) => res.docs.filter((d) => (d.data() || {}).estado === x).length;
  const pend = (await db.collection("cambios").where("estado", "==", "pendiente").get()).size;
  // fallos de descanso en lo que queda de cuadrante
  const q = await db.collection("guardias").where(admin.firestore.FieldPath.documentId(), ">=", hoyK).get();
  const g = {}; q.docs.forEach((d) => { g[d.id] = (d.data() || {}).s || {}; });
  const prev = (k) => { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
  let fallos = 0;
  for (const [k, s] of Object.entries(g)) { const ant = g[prev(k)]; if (!ant) continue; for (const [p, t] of Object.entries(s)) if (["G", "I", "I/E"].includes(t) && ant[p] === "G") fallos++; }
  const partes = [`${est("aceptado")} cambio${est("aceptado") === 1 ? "" : "s"} aprobado${est("aceptado") === 1 ? "" : "s"}`, `${pend} pendiente${pend === 1 ? "" : "s"}`];
  if (est("rechazado")) partes.push(`${est("rechazado")} rechazado${est("rechazado") === 1 ? "" : "s"}`);
  if (est("caducado")) partes.push(`${est("caducado")} caducado${est("caducado") === 1 ? "" : "s"}`);
  const body = `Última semana: ${partes.join(" · ")}. ${fallos ? `⚠️ ${fallos} fallo${fallos === 1 ? "" : "s"} de descanso en el cuadrante.` : "✔ Sin fallos de descanso en el cuadrante."}`;
  const n = await enviarA(yo, "📋 Resumen de la semana", body);
  await ref.set({ fecha: ahora.toISOString(), texto: body, enviados: n });
  console.log(`✔ Resumen semanal: ${body}`);
}

// 🔁 Bolsa de cambios: si dos compañeros quieren soltar servicios que encajan entre sí, se les avisa (una vez por pareja de días).
const AUSENCIA = new Set(["#ed7d31", "#92d050", "#808080", "#f2f2f2", "#4472c4", "#ccccff", "#f4a6a6", "#000000"]);
async function avisosBolsa(ahora) {
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" }), P = await leerPlazos();
  const desde = (() => { const d = new Date(hoyK + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
  const q = await db.collection("guardias").where(admin.firestore.FieldPath.documentId(), ">=", desde).get();
  const G = {}; q.docs.forEach((d) => { G[d.id] = d.data() || {}; });
  const lib = {}; (await db.collection("libres").get()).docs.forEach((d) => { const v = d.data() || {}; if (v.nombre) lib[v.nombre] = v.dias || []; });
  const ocup = new Set(); (await db.collection("cambios").where("estado", "==", "pendiente").get()).docs.forEach((d) => movsDe(d.data()).forEach((m) => ocup.add(m.dia + "|" + m.sale)));
  const s = (k, p) => ((G[k] || {}).s || {})[p] || null, aus = (k, p) => AUSENCIA.has((((G[k] || {}).f) || {})[p]);
  const sum = (k, n) => { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const W = [];
  for (const [k, d] of Object.entries(G)) {
    if (k < hoyK || hoyK >= cierreDe(k.slice(0, 7), P)) continue;
    for (const [p, t] of Object.entries(d.s || {})) {
      if (!["G", "I"].includes(t) || ocup.has(k + "|" + p)) continue;
      if ((d.busca || []).includes(p) || (lib[p] || []).includes(k)) W.push([p, k, t]);
    }
  }
  // descanso: tras una guardia, el día siguiente nada; con el cambio aplicado
  const fin = (p, k, mv) => { let t = s(k, p); for (const m of mv) if (m.dia === k && m.sale === p) t = null; for (const m of mv) if (m.dia === k && m.entra === p) t = m.t; return t; };
  const okDescanso = (mv) => mv.every((m) => { const p = m.entra, a = sum(m.dia, -1), b = sum(m.dia, 1); return fin(p, a, mv) !== "G" && !(m.t === "G" && ["G", "I", "I/E"].includes(fin(p, b, mv))); });
  const push = await db.collection("push").get(), conAvisos = new Set(push.docs.map((x) => (x.data() || {}).nombre).filter(Boolean));
  let n = 0;
  for (let i = 0; i < W.length; i++) for (let j = i + 1; j < W.length; j++) {
    const [A, a, ta] = W[i], [B, b, tb] = W[j];
    if (A === B || ta !== tb || a === b || s(a, B) || s(b, A) || aus(a, B) || aus(b, A)) continue;
    const mv = [{ dia: a, t: ta, sale: A, entra: B }, { dia: b, t: tb, sale: B, entra: A }];
    if (!okDescanso(mv)) continue;
    const id = [a, A, b, B].join("_").replace(/[^\w-]/g, "_"), ref = db.doc("bolsaAvisos/" + id);
    if ((await ref.get()).exists) continue;
    const sv = servicio(ta);
    if (conAvisos.has(A)) n += await enviarA(A, "🔁 Te encaja un cambio", `Con ${B}: tú le haces la ${sv} del ${fechaCorta(b)} y te hace la tuya del ${fechaCorta(a)}. Míralo en Mis días.`);
    if (conAvisos.has(B)) n += await enviarA(B, "🔁 Te encaja un cambio", `Con ${A}: tú le haces la ${sv} del ${fechaCorta(a)} y te hace la tuya del ${fechaCorta(b)}. Míralo en Mis días.`);
    await ref.set({ fecha: ahora.toISOString() });
  }
  if (n) console.log(`✔ Avisos de la bolsa de cambios: ${n}`);
}

const FRASES_I = [
  "Que no se te olvide: mañana te toca imaginaria. ¡Sin novedad! 🫡",
  "Mañana imaginaria: móvil con batería y el uniforme a mano 🔋",
  "Imaginaria mañana: duerme bien hoy 😴",
  "Mañana te toca estar disponible: nada de planes lejos 📍",
  "Imaginaria a la vista: déjalo todo preparado esta noche 🎒",
  "Mañana imaginaria. Que no suene el teléfono… pero si suena, estás listo 📞",
];

// ✉️ Correos a la oficina de seguridad con el Anexo A adjunto (gratis, desde Gmail).
// Secretos en GitHub: GMAIL_USER (la cuenta de Gmail) y GMAIL_PASS (su "contraseña de aplicación" de 16 letras).
const OFICINA = "seguridad_eva4@mde.es";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const tipoDe = (n) => (/\.pdf$/i.test(n) ? "application/pdf" : DOCX);
async function adjuntosDe(d, x) { // Anexos A: correos/{id}/adj/{n} (Word) o, con firma digital, firmados/{id}/pdf/{n} (PDF firmados)
  const q = x.firmados ? await db.collection(`firmados/${x.cambio || d.id}/pdf`).get() : await d.ref.collection("adj").get();
  const L = q.docs.sort((a, b) => Number(a.id) - Number(b.id)).map((a) => a.data() || {});
  const adj = L.filter((a) => a.data).map((a) => { const n = String(a.nombre || "Anexo_A.docx"); return { filename: n, content: Buffer.from(a.data, "base64"), contentType: tipoDe(n) }; });
  if (!adj.length && x.docx) adj.push({ filename: String(x.nombre || "Anexo_A.docx"), content: Buffer.from(x.docx, "base64"), contentType: DOCX });
  return { adj, borrar: async () => { for (const a of q.docs) await a.ref.delete().catch(() => {}); } };
}
// 📋 Inventario del cuerpo de guardia: SOLO el robot y el administrador leen la lista; los demás solo piden que se envíe.
const MESES_R = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const ORD_R = { G: 0, I: 1, "I/E": 2, E: 3, X: 4 };
const sumaDia = (k, n) => { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function invFilasR(t) { const L = []; for (const raw of String(t || "").split(/\r?\n/)) { const l = raw.trim(); if (!l) continue;
  const parte = (x) => x.split("|").map((y) => y.trim());
  if (l.startsWith("##")) { const [a, b, c] = parte(l.replace(/^##\s*/, "")); L.push({ k: "sec", a: a || "", b: b || "CANTIDAD", c: c || "OBSERVACIONES" }); }
  else if (l.startsWith("!")) { const [a, b, c] = parte(l.replace(/^!\s*/, "")); L.push({ k: "neg", a: a || "", b: b || "", c: c || "" }); }
  else { const [a, b, c] = parte(l); L.push({ k: "it", a: a || "", b: b || "", c: c || "" }); } } return L; }
async function pdfInventario(dia, texto, firmas) {
  const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
  const cfg = (await db.doc("app/config").get()).data() || {}, miembros = cfg.miembros || [], detalle = cfg.detalle || {};
  const rango = (p) => { const i = miembros.indexOf(p); return i < 0 ? 999 : i; };
  const jefe = async (k) => { const g = await db.doc("guardias/" + k).get(), s = (g.exists && g.data().s) || {};
    const L = Object.entries(s).filter(([, t]) => t === "G").sort((a, b) => (ORD_R[a[1]] ?? 9) - (ORD_R[b[1]] ?? 9) || rango(a[0]) - rango(b[0])); return L.length ? L[0][0] : null; };
  const deG = async (k) => { const g = await db.doc("guardias/" + k).get(), s = (g.exists && g.data().s) || {}; return Object.entries(s).filter(([, t]) => t === "G").map(([p]) => p).sort((a, b) => rango(a) - rango(b)); };
  const sal = await jefe(dia), ent = await jefe(sumaDia(dia, 1)), F = {};
  // firmas nuevas: todos los de guardia con su nº de arma + VºBº del jefe de la guardia (si no vienen, se sacan del cuadrante y quedan huecos)
  const fx = firmas && typeof firmas === "object" ? firmas : {};
  const S1 = fx.sal && Object.keys(fx.sal).length ? Object.entries(fx.sal) : (await deG(dia)).map((p) => [p, ""]);
  const S2 = fx.ent && Object.keys(fx.ent).length ? Object.entries(fx.ent) : (await deG(sumaDia(dia, 1))).map((p) => [p, ""]);
  const jsal = fx.jsal || {}, jent = fx.jent || {};
  (await db.collection("firmas").get()).docs.forEach((d) => { const v = d.data() || {}; if (v.nombre && /^data:image\/png;base64,/.test(v.png || "")) F[v.nombre] = v.png; });
  const doc = await PDFDocument.create(), pg = doc.addPage([595.28, 841.89]);
  const B = await doc.embedFont(StandardFonts.HelveticaBoldOblique), BB = await doc.embedFont(StandardFonts.HelveticaBold), R = await doc.embedFont(StandardFonts.Helvetica), K = rgb(0, 0, 0);
  const limpia = (t) => String(t).replace(/[^\x20-\x7E -ÿ–—‘’“”€]/g, "");
  const fit = (t, f, sz, w) => { while (f.widthOfTextAtSize(t, sz) > w && sz > 4.5) sz -= 0.25; return sz; };
  const cen = (t, f, sz, cx, y, w) => { t = limpia(t); sz = w ? fit(t, f, sz, w) : sz; pg.drawText(t, { x: cx - f.widthOfTextAtSize(t, sz) / 2, y, size: sz, font: f, color: K }); };
  const ti = "INVENTARIO CUERPO DE GUARDIA"; cen(ti, B, 11, 297.6, 795); pg.drawLine({ start: { x: 297.6 - B.widthOfTextAtSize(ti, 11) / 2, y: 792.5 }, end: { x: 297.6 + B.widthOfTextAtSize(ti, 11) / 2, y: 792.5 }, thickness: 0.8, color: K });
  const Fl = invFilasR(texto), x0 = 58, W = 480, w1 = W * 0.5, w2 = W * 0.17, w3 = W - w1 - w2, top = 786, pie = 200, rh = Math.min(13, (top - pie) / Math.max(1, Fl.length)), fs = Math.min(8, rh * 0.68); let y = top;
  for (const f of Fl) { const yb = y - rh, ty = yb + rh * 0.27;
    if (f.k === "sec") { pg.drawRectangle({ x: x0, y: yb, width: W, height: rh, color: rgb(0.65, 0.65, 0.65), borderColor: K, borderWidth: 1.3 }); cen(f.a, B, fs, x0 + w1 / 2, ty, w1 - 6); cen(f.b, B, fs, x0 + w1 + w2 / 2, ty, w2 - 4); cen(f.c, B, fs, x0 + w1 + w2 + w3 / 2, ty, w3 - 4); }
    else { pg.drawRectangle({ x: x0, y: yb, width: W, height: rh, borderColor: K, borderWidth: 0.5 });
      if (f.k === "neg") cen(f.a, BB, fs, x0 + w1 / 2, ty, w1 - 6); else { const a = limpia(f.a), sz = fit(a, R, fs, w1 - 6); pg.drawText(a, { x: x0 + 3, y: ty, size: sz, font: R, color: K }); }
      if (f.b) cen(f.b, R, fs, x0 + w1 + w2 / 2, ty, w2 - 4); if (f.c) cen(f.c, R, fs, x0 + w1 + w2 + w3 / 2, ty, w3 - 4); }
    pg.drawLine({ start: { x: x0 + w1, y }, end: { x: x0 + w1, y: yb }, thickness: 0.5, color: K }); pg.drawLine({ start: { x: x0 + w1 + w2, y }, end: { x: x0 + w1 + w2, y: yb }, thickness: 0.5, color: K }); y = yb; }
  const d = new Date(sumaDia(dia, 1) + "T12:00:00Z"), fecha = `${d.getUTCDate()} de ${MESES_R[d.getUTCMonth()]} de ${d.getUTCFullYear()}`;
  const u = (t, x, yy, sz) => { t = limpia(t); pg.drawText(t, { x, y: yy, size: sz, font: BB, color: K }); pg.drawLine({ start: { x, y: yy - 1.5 }, end: { x: x + BB.widthOfTextAtSize(t, sz), y: yy - 1.5 }, thickness: 0.6, color: K }); };
  const tx = (t, x, yy, sz) => pg.drawText(limpia(t), { x, y: yy, size: sz, font: R, color: K });
  const empA = (e) => { const v = String(e || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); return /SARGENTO 1/.test(v) ? "SGTO 1º" : /SARGENTO/.test(v) ? "SGTO" : /CABO MAYOR/.test(v) ? "CBMY" : /CABO 1/.test(v) ? "CBO 1º" : /CABO/.test(v) ? "CBO" : /SOLDADO/.test(v) ? "SDO" : /SUBTENIENTE/.test(v) ? "STTE" : v; };
  const arma = (a) => `(${a || "EA-____________"})`, lin = (p) => `Fdo. ${empA((detalle[p] || {}).empleo)} ${String(p).toUpperCase()}  `;
  const ft = `Guardia de Seguridad del   ${d.getUTCDate()}   de   ${MESES_R[d.getUTCMonth()].toUpperCase()}   de ${d.getUTCFullYear()}`;
  y -= 16; tx(ft, 297.6 - R.widthOfTextAtSize(limpia(ft), 9.5) / 2, y, 9.5);
  const XL = x0 + 10, XR = x0 + 262; y -= 20; u("SALIENTES    ENTREGUÉ :", XL, y, 8.5); u("ENTRANTES    RECIBÍ :", XR, y, 8.5);
  const n = Math.max(S1.length, S2.length, 1); y -= 6;
  for (let i = 0; i < n; i++) { y -= 19; if (S1[i]) tx(lin(S1[i][0]) + arma(S1[i][1]), XL, y, 8.5); if (S2[i]) tx(lin(S2[i][0]) + arma(S2[i][1]), XR, y, 8.5); }
  y -= 22; u("VºBº  EL JEFE DE LA GUARDIA", XL, y, 8.5); u("VºBº  EL JEFE DE LA GUARDIA", XR, y, 8.5);
  y -= 17; tx(`Fdo.  ${jsal.n || "________________"}  ${arma(jsal.a)}`, XL, y, 8.5); tx(`Fdo.  ${jent.n || "________________"}  ${arma(jent.a)}`, XR, y, 8.5);
  const nota = "* DEBEN DE INDICAR EL NÚMERO DE ARMA QUE USEN PARA EL SERVICIO", wn = R.widthOfTextAtSize(nota, 8); y -= 30;
  tx(nota, 297.6 - wn / 2, y, 8); pg.drawLine({ start: { x: 297.6 - wn / 2, y: y - 1.5 }, end: { x: 297.6 + wn / 2, y: y - 1.5 }, thickness: 0.5, color: K });
  return { buf: Buffer.from(await doc.save()), sal, ent, fecha };
}

// 📬 marca en la app si el parte se entregó o falló (estadopartes/{dia}.{cam|veh|per|inv})
async function marcaParte(dia, tipo, ok, err) {
  const key = { camparte: "cam", vehiculos: "veh", personal: "per", inventario: "inv" }[tipo];
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(String(dia || ""))) return;
  const v = ok ? { entregado: new Date().toISOString(), error: null } : { error: String(err || "error").slice(0, 140), errorT: new Date().toISOString() };
  await db.doc("estadopartes/" + dia).set({ [key]: v }, { merge: true }).catch(() => {});
}
async function enviarCorreos() {
  const q = await db.collection("correos").get();
  if (q.empty) return;
  const user = process.env.GMAIL_USER, pass = (process.env.GMAIL_PASS || "").replace(/\s+/g, "");
  if (!user || !pass) { console.error(`Hay ${q.size} correo(s) a la oficina en cola, pero faltan los secretos GMAIL_USER y GMAIL_PASS`); return; }
  const nodemailer = require("nodemailer");
  const tx = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
  for (const d of q.docs) {
    const x = d.data() || {};
    if (x.prueba) { // 🧪 prueba del admin: va a la propia cuenta de Gmail, nunca a seguridad
      try {
        const A = await adjuntosDe(d, x), adj = A.adj;
        if (x.justi && x.justi.data) adj.push({ filename: "Justificante_" + String(x.justi.nombre || "adjunto"), content: Buffer.from(String(x.justi.data).split(",")[1] || "", "base64"), contentType: String(x.justi.tipo || "") });
        await tx.sendMail({ from: `"Sin Novedad · EVA 4" <${user}>`, to: user, subject: String(x.asunto || "[PRUEBA]"),
          text: "⚠️ CORREO DE PRUEBA: así le llegaría a la oficina de seguridad (" + OFICINA + ").\n\n" + String(x.texto || "") + (x.justi ? "\n\nSe adjunta justificante del motivo del cambio." : ""), attachments: adj });
        console.log("✔ Correo de PRUEBA enviado a", user);
        await A.borrar();
      } catch (e) { console.error("Correo de prueba:", e.message || e); }
      await d.ref.delete(); continue;
    }
    if (x.tipo === "inventario") { // 📋 lo genera el robot: nadie más lee la lista
      try {
        const dia = String(x.dia || ""); if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Error("día no válido");
        const cfg = (await db.doc("inventario/config").get()).data() || {}, para = String(cfg.para || "").trim();
        if (!/^[a-z0-9._%+-]+@([a-z0-9-]+\.)*mde\.es$/i.test(para)) throw new Error("no hay correo de destino (…mde.es) configurado");
        const pl = (await db.doc("inventario/plantilla").get()).data() || {}; if (!pl.texto) throw new Error("el inventario está vacío");
        const r = await pdfInventario(dia, pl.texto, x.firmas), nombre = `Inventario_cuerpo_guardia_${sumaDia(dia, 1)}.pdf`, asunto = `Inventario Cuerpo de Guardia · ${r.fecha}`;
        await tx.sendMail({ from: `"Sin Novedad · EVA 4" <${user}>`, to: para, subject: asunto,
          text: `A la orden.\n\nSe adjunta el Inventario del Cuerpo de Guardia correspondiente a la Guardia de Seguridad del ${r.fecha}.\n\nSaliente: ${r.sal || "-"} · Entrante: ${r.ent || "-"}.`,
          attachments: [{ filename: nombre, content: r.buf, contentType: "application/pdf" }] });
        await db.doc("enviados/inv_" + dia + "_" + Date.now()).set({ fecha: new Date().toISOString(), asunto, para, participantes: [r.sal, r.ent].filter(Boolean), dias: [dia], adjuntos: [nombre], tipo: "inventario", pidio: x.nombre || "" }).catch(() => 0);
        console.log("✔ Inventario enviado a", para, "(" + dia + ")");
        await marcaParte(dia, "inventario", true);
      } catch (e) { console.error("Inventario:", e.message || e); await marcaParte(x.dia, "inventario", false, e.message || e); }
      await d.ref.delete(); continue;
    }
    if (x.tipo === "vehiculos" || x.tipo === "camparte" || x.tipo === "personal") { // 🚗/🎥 parte (PDF hecho en la app) al correo oficial que fija el administrador
      let A = null;
      try {
        const cfg = (await db.doc("inventario/config").get()).data() || {}, para = String(cfg.para || "").trim();
        if (!/^[a-z0-9._%+-]+@([a-z0-9-]+\.)*mde\.es$/i.test(para)) throw new Error("no hay correo de destino (…mde.es) configurado");
        A = await adjuntosDe(d, x); const dia = String(x.dia || ""), [yy, mm, dd] = sumaDia(dia, 1).split("-"); // fecha: día siguiente a la guardia
        const T = { camparte: ["Horario de vigilancia de cámaras", "el horario de vigilancia de cámaras de seguridad de la guardia"], vehiculos: ["Parte personal unidad entrada", "el parte de entrada de vehículos"], personal: ["Parte personal unidad (personal dentro)", "el parte del personal dentro de la unidad"] }[x.tipo];
        await tx.sendMail({ from: `"Sin Novedad · EVA 4" <${user}>`, to: para, subject: `${T[0]} · ${dd}/${mm}/${yy}`,
          text: `A la orden.\n\nSe adjunta ${T[1]} del ${dd}/${mm}/${yy}.`, attachments: A.adj });
        console.log("✔", T[0], "enviado a", para, "(" + dia + ")");
        await marcaParte(dia, x.tipo, true);
      } catch (e) { console.error("Parte de vehículos:", e.message || e); await marcaParte(x.dia, x.tipo, false, e.message || e); }
      if (!A) A = await adjuntosDe(d, x).catch(() => null);
      if (A) await A.borrar();
      await d.ref.delete(); continue;
    }
    if (x.tipo === "camaras") { // 🎥 Hoja de cámaras: solo al correo militar que esa persona guardó en su perfil
      let A = null;
      try {
        const m = x.uid ? await db.doc("correomil/" + x.uid).get() : null, para = m && m.exists ? String(m.data().email || "") : "";
        if (!/^[a-z0-9._%+-]+@([a-z0-9-]+\.)*mde\.es$/i.test(para)) throw new Error("no tiene correo militar válido guardado");
        A = await adjuntosDe(d, x);
        await tx.sendMail({ from: `"Sin Novedad · EVA 4" <${user}>`, to: para, subject: String(x.asunto || "Horario de cámaras").slice(0, 200),
          text: String(x.texto || "").slice(0, 3000), attachments: A.adj });
        console.log("✔ Hoja de cámaras enviada a", para);
      } catch (e) { console.error("Hoja de cámaras:", e.message || e); }
      if (!A) A = await adjuntosDe(d, x).catch(() => null);
      if (A) await A.borrar();
      await d.ref.delete(); continue;
    }
    const cref = db.doc("cambios/" + (x.cambio || d.id)), c = await cref.get();
    if (!c.exists || c.data().estado !== "aceptado") { console.log("Correo descartado (el cambio ya no está aprobado):", d.id); await d.ref.delete(); continue; }
    let A = null;
    try {
      const jref = db.doc("justificantes/" + (x.cambio || d.id)), j = await jref.get(), jd = j.exists ? j.data() : null;
      A = await adjuntosDe(d, x); const adj = A.adj, nAnexos = adj.length;
      if (jd && jd.data) adj.push({ filename: "Justificante_" + String(jd.nombre || "adjunto").replace(/[^\wáéíóúñÁÉÍÓÚÑ.\- ]/g, "_"),
        content: Buffer.from(String(jd.data).split(",")[1] || "", "base64"), contentType: String(jd.tipo || "application/octet-stream") });
      await tx.sendMail({
        from: `"Sin Novedad · EVA 4" <${user}>`, to: OFICINA, subject: String(x.asunto || "Cambio de servicio"),
        text: String(x.texto || "") + (jd ? "\n\nSe adjunta justificante del motivo del cambio." : ""), attachments: adj,
      });
      if (j.exists) await jref.delete().catch(() => {});
      await cref.update({ correo: new Date().toISOString(), anexo: nAnexos > 0, correoError: null, correoCola: admin.firestore.FieldValue.delete(),
        ...(jd ? { justi: { ...(c.data().justi || {}), enviado: true } } : {}) });
      await A.borrar(); await d.ref.delete(); ENVIADOS++;
      console.log("✔ Correo a la oficina enviado:", x.asunto, nAnexos ? `(con ${nAnexos} Anexo A)` : "(sin Anexo A)");
      // 🗂️ Registro para el administrador: solo datos y nombres de los adjuntos (los archivos no se guardan)
      const cd = c.data(), M = movsDe(cd), gente = [...new Set(M.flatMap((m) => [m.sale, m.entra]).filter(Boolean))];
      await db.doc("enviados/" + (x.cambio || d.id)).set({ fecha: new Date().toISOString(), asunto: String(x.asunto || ""), para: OFICINA,
        participantes: gente, dias: [...new Set(M.map((m) => m.dia))].sort(), adjuntos: adj.map((a) => a.filename), justificante: !!jd,
        firmaDigital: !!x.firmados, motivo: String(cd.nota || "").slice(0, 200) }).catch((e) => console.error("Registro:", e.message));
      // 📄 Aviso a los implicados: ya está en seguridad
      const diasTxt = unir([...new Set(M.map((m) => m.dia))].sort().map(fechaTxt));
      for (const p of gente) await enviarA(p, "📄 Anexo A enviado a seguridad", `Tu cambio del ${diasTxt} ya está en la oficina de seguridad${nAnexos ? ", con la solicitud firmada" : ""}. No tienes que hacer nada más.`).catch(() => 0);
    } catch (e) {
      const n = (x.intentos || 0) + 1, m = String(e && e.message || e).slice(0, 200);
      console.error("Correo a la oficina:", m);
      if (n >= 5) { await cref.update({ correoError: m, correoCola: admin.firestore.FieldValue.delete() }).catch(() => {}); if (A) await A.borrar(); await d.ref.delete(); }
      else await d.ref.update({ intentos: n, ultimoError: m });
    }
  }
}

// 🧹 Justificantes que ya no hacen falta (cambio rechazado/cancelado/borrado, o aprobado hace más de 30 días): fuera, son datos delicados.
async function limpiarJustificantes(ahora) {
  const q = await db.collection("justificantes").get();
  for (const d of q.docs) {
    const c = await db.doc("cambios/" + d.id).get(), e = c.exists ? c.data().estado : null;
    const viejo = (ahora - new Date(d.data().creado || 0)) > 30 * 864e5;
    if (!c.exists || !["pendiente", "aceptado"].includes(e) || (e === "aceptado" && viejo)) { await d.ref.delete(); console.log("Justificante borrado:", d.id); }
  }
}

// ⏳ Último día para aceptar: si mañana el cambio ya no cumple las 48 h, se avisa hoy a quien le falta aceptar (una vez).
async function recordarCaducar(ahora) {
  const hora = Number(fmt(ahora, { hour: "2-digit", hour12: false }));
  if (hora < 10 || hora > 21) return;
  const hoyK = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" });
  const d2 = new Date(hoyK + "T12:00:00Z"); d2.setUTCDate(d2.getUTCDate() + 2); const lim = d2.toISOString().slice(0, 10);
  const q = await db.collection("cambios").where("estado", "==", "pendiente").get();
  for (const d of q.docs) {
    const c = d.data(); if (c.recordado) continue;
    const dias = movsDe(c).map((m) => m.dia).filter(Boolean).sort();
    if (!dias.length || dias[0] !== lim) continue;
    const faltan = [c.otro, c.tercero].filter((p) => p && !(c.acepta || {})[p]);
    for (const p of faltan) await enviarA(p, "⏳ Último día para aceptar un cambio", `${c.solicita} te pidió un cambio para el ${fechaTxt(dias[0])}. Si no lo aceptas hoy, caduca (48 h de antelación).`).catch(() => 0);
    await d.ref.update({ recordado: true });
    console.log("✔ Recordatorio de caducidad:", d.id, faltan.join(", "));
  }
}
// 🔏 Firma digital: avisa a quien le toca firmar (y al administrador cuando falta el comandante). Una vez por persona.
async function avisosFirma() {
  const q = await db.collection("cambios").where("estado", "==", "aceptado").get();
  let adminNombre = null;
  for (const d of q.docs) {
    const c = d.data(), f = c.fd; if (!f || f.fin) continue;
    const av = f.avisados || [], faltan = (f.firmantes || []).filter((p) => !(f.hechos || []).includes(p)), nuevos = [];
    for (const p of faltan) if (!av.includes(p)) { await enviarA(p, "🔏 Te toca firmar el Anexo A", "Abre la app: en Mis días tienes el PDF para firmar con AutoFirma.").catch(() => 0); nuevos.push(p); }
    if (!faltan.length && !f.mando && !av.includes("__mando")) {
      if (adminNombre === null) { const ap = await db.collection("aprobados").where("email", "==", ADMIN_EMAIL).get(); adminNombre = ap.empty ? "" : (ap.docs[0].data().nombre || ""); }
      if (adminNombre) await enviarA(adminNombre, "🔏 Falta la firma del comandante", "Los compañeros ya han firmado un Anexo A. Descárgalo en la app para que lo firme el comandante.").catch(() => 0);
      nuevos.push("__mando");
    }
    if (nuevos.length) await d.ref.update({ "fd.avisados": [...av, ...nuevos] });
  }
}

// ✍️ Avisa al administrador cuando un compañero guarda (o cambia) su firma dibujada. Un solo aviso por pasada.
async function avisosFirmasNuevas() {
  const q = await db.collection("firmas").get(), nuevas = q.docs.filter((d) => !d.data().avisado && d.data().png);
  if (!nuevas.length) return;
  const ap = await db.collection("aprobados").where("email", "==", ADMIN_EMAIL).get(), adminNombre = ap.empty ? "" : (ap.docs[0].data().nombre || "");
  const nombres = [...new Set(nuevas.map((d) => d.data().nombre).filter((n) => n && n !== adminNombre))];
  if (adminNombre && nombres.length) {
    const t = nombres.length === 1 ? `✍️ ${nombres[0]} ha añadido su firma` : `✍️ ${nombres.length} compañeros han añadido su firma`;
    await enviarA(adminNombre, t, nombres.length === 1 ? "Ya puede firmar los Anexos A y las hojas de los partes desde la app." : nombres.join(", ")).catch(() => 0);
    console.log("✔ Aviso de firmas nuevas:", nombres.join(", "));
  }
  for (const d of nuevas) await d.ref.update({ avisado: true }).catch(() => 0);
}

// 🙌 «Gracias» entre compañeros: el que fue cubierto da las gracias y al otro le llega un aviso
async function avisosGracias() {
  const q = await db.collection("gracias").where("avisado", "==", false).limit(50).get();
  for (const d of q.docs) { const g = d.data() || {};
    if (g.para && g.de) await enviarA(g.para, `🙌 ${g.de} te da las gracias`, g.texto ? String(g.texto).slice(0, 140) : "Por cubrirle el servicio. ¡Eso es equipo!").catch(() => 0);
    await d.ref.update({ avisado: true }).catch(() => 0); }
  if (q.size) console.log("✔ Gracias avisadas:", q.size);
}

const VERSION_ROBOT = "30-dic-a";
async function main() {
  console.log(`enviar.js · versión ${VERSION_ROBOT} (estado del sistema + bolsa de cambios + resumen semanal + correos con Anexo A)`);
  if (prueba) {
    const ap = await db.collection("aprobados").where("email", "==", ADMIN_EMAIL).get();
    if (ap.empty) throw new Error("No encuentro tu cuenta de administrador en 'aprobados'.");
    const p = await db.doc("push/" + ap.docs[0].id).get();
    if (!p.exists) throw new Error("Primero pulsa 'Activar avisos' en la app de tu móvil.");
    await admin.messaging().send(msg(p.data().token, "🪖 Mañana tienes guardia (prueba)", frase()));
    await p.ref.update({ ultimo: new Date().toISOString(), ultimoTitulo: "🧪 Aviso de prueba" }).catch(() => {});
    console.log("✔ Aviso de prueba enviado a", ADMIN_EMAIL);
    return;
  }
  const ahora = new Date();
  await enviarCorreos().catch((e) => console.error("Correos:", e.message || e));
  await limpiarJustificantes(ahora).catch((e) => console.error("Justificantes:", e.message || e));
  await caducarPendientes(ahora).catch((e) => console.error("Caducar:", e.message || e));
  await recordarCaducar(ahora).catch((e) => console.error("Recordatorio:", e.message || e));
  await avisosFirma().catch((e) => console.error("Firma digital:", e.message || e));
  await avisosFirmasNuevas().catch((e) => console.error("Firmas nuevas:", e.message || e));
  await avisosGracias().catch((e) => console.error("Gracias:", e.message || e));
  await avisosCambios(ahora).catch((e) => console.error("Cambios:", e.message || e));
  await avisosFallos(ahora).catch((e) => console.error("Fallos:", e.message || e));
  await avisoPublicado(ahora).catch((e) => console.error("Publicado:", e.message || e));
  await avisoComunicados(ahora).catch((e) => console.error("Comunicados:", e.message || e));
  await avisoCierre(ahora).catch((e) => console.error("Cierre:", e.message || e));
  await resumenSemanal(ahora).catch((e) => console.error("Resumen:", e.message || e));
  await resumenMensual(ahora).catch((e) => console.error("Resumen mensual:", e.message || e));
  await avisosBolsa(ahora).catch((e) => console.error("Bolsa:", e.message || e));
  const hora = Number(fmt(ahora, { hour: "2-digit", hour12: false }));
  // ventana amplia: GitHub retrasa a veces las pasadas programadas y con 3 h se podía quedar sin pasar ninguna
  if (hora < 18 || hora > 23) { console.log("Recordatorio de la víspera: fuera de hora en España (" + hora + "h). Sale entre las 18:00 y las 23:59."); return; }
  const hoy = fmt(ahora, { year: "numeric", month: "2-digit", day: "2-digit" });
  const d = new Date(hoy + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1);
  const k = d.toISOString().slice(0, 10);
  const marca = db.doc("avisosEnviados/" + k);
  if ((await marca.get()).exists) { console.log("Los avisos para", k, "ya se enviaron."); return; }
  const g = await db.doc("guardias/" + k).get();
  if (!g.exists) { console.log("No hay cuadrante para", k, "(se vuelve a mirar en la siguiente pasada)"); return; }
  const s = g.data().s || {};
  const push = await db.collection("push").get();
  const mensajes = [], refs = [], titulos = [];
  for (const doc of push.docs) {
    const p = doc.data(), t = p && p.token && s[p.nombre];
    if (t === "G") mensajes.push(msg(p.token, "🪖 Mañana tienes guardia", frase()));
    else if (t && /(^|\/)I($|\/)|^I\//.test(t)) mensajes.push(msg(p.token, "🌙 Mañana tienes imaginaria", FRASES_I[Math.floor(Math.random() * FRASES_I.length)]));
    else continue;
    refs.push(doc.ref); titulos.push(t === "G" ? "🪖 Mañana tienes guardia" : "🌙 Mañana tienes imaginaria");
  }
  let ok = 0;
  if (mensajes.length) {
    const r = await admin.messaging().sendEach(mensajes);
    ok = r.successCount; ENVIADOS += ok;
    await Promise.all(r.responses.map((x, i) => anotar([refs[i]], [x], titulos[i])));
  }
  if (mensajes.length && !ok) { console.error(`✖ ${k}: no se pudo entregar ningún aviso de ${mensajes.length}; se reintenta en la siguiente pasada.`); return; }
  if (!mensajes.length) console.log(`⚠ ${k}: nadie de los que tienen avisos activados sale de guardia/imaginaria. Nombres con avisos: ${push.docs.map((d) => (d.data() || {}).nombre).filter(Boolean).join(", ") || "ninguno"} · de servicio: ${Object.keys(s).join(", ")}`);
  await marca.set({ enviados: ok, fecha: ahora.toISOString() });
  console.log(`✔ ${k}: ${ok} avisos enviados de ${mensajes.length}.`);
}
main()
  .then(async () => { if (!prueba) await guardarEstado(new Date()).catch((e) => console.log("Estado:", e.message || e)); })
  .catch(async (e) => { console.error("Error:", e.message || e); await guardarEstado(new Date()).catch(() => {}); process.exit(1); });
