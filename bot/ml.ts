// Preguntas, reclamos y postventa de las cuentas de Mercado Libre.
//
// - Los tokens de acceso y el equipo (nombres, números, reparto de cuentas) NO están en este repo:
//   los manda cada 2 horas un workflow del repo privado a POST /ml/datos y quedan guardados en Deno KV.
// - Preguntas: si la IA sabe la respuesta con certeza, responde sola. Si no, avisa por WhatsApp a todo el
//   equipo; recordatorios a los 5 y 10 minutos; con la primera respuesta espera 3 minutos por otras, elige
//   la mejor, la publica en ML, agradece y aprende. Si alguien responde directo en ML, también aprende.
// - Reclamos / devoluciones / mediaciones y mensajes postventa: avisa a la responsable de la cuenta.
// - Avisos al equipo de 8 a 22 (hora Argentina). Lo de la noche sale a las 8. Las mediaciones le llegan a
//   David a cualquier hora.

type Cfg = { personas: Record<string, string>; david: string; responsables: Record<string, string[]>; reclamos_todas: string[]; prueba?: boolean };
type Tok = { uid: string; nick: string; token: string; exp: number };
type Resp = { quien: string; texto: string; t: number };
type Caso = {
  id: number; uid: string; nick: string; item: string; titulo: string; texto: string; creado: number;
  avisado?: number; davidAvisado?: number; aQuien: string[]; msgs: Record<string, string>; rec: number; resp: Resp[]; primera?: number;
  nadie?: boolean; cerrado?: boolean;
};
type Rec = {
  id: number; uid: string; nick: string; recurso: string; titulo: string; motivo: string; devolucion: boolean;
  stage: string; avisado?: number; davidAvisado?: boolean; atendido?: boolean; rec2h?: boolean; urg?: boolean; med?: boolean;
};

const API = "https://api.mercadolibre.com";
const M = 60000, H = 3600000, D = 24 * H;
const WHAPI = "https://gate.whapi.cloud";

let kv: Deno.Kv;
let env: (k: string, d?: string) => string;
let MODELOS: string[] = [];
export function iniciarML(o: { kv: Deno.Kv; env: (k: string, d?: string) => string; modelos: string[] }) {
  kv = o.kv; env = o.env; MODELOS = o.modelos;
}

// ---------- utilidades ----------
const horaAR = () => new Date(Date.now() - 3 * H).getUTCHours();
// En modo prueba todo le llega solo a David, a cualquier hora.
let prueba = true;
const enHorario = () => { if (prueba) return true; const h = horaAR(); return h >= 8 && h < 22; };
const chatDe = (n: string) => n.replace(/\D/g, "") + "@s.whatsapp.net";
const ult10 = (s: string) => s.replace(/\D/g, "").slice(-10);
const corto = (s: string, n = 300) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = (s: string) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ");
const VACIAS = new Set("hola que de la el los las un una y o para con sin por en a me te es son se lo le mi tu q si no hay como cuanto cual buenas buen dia tardes noches gracias saludos tiene tienen trae viene esta este esto".split(" "));
const toks = (s: string) => new Set(norm(s).split(/\s+/).filter((t) => t.length > 2 && !VACIAS.has(t)).map((t) => t.replace(/(es|s)$/, "")));

let cfgCache: { t: number; v: Cfg | null } = { t: 0, v: null };
async function cfg(): Promise<Cfg | null> {
  if (Date.now() - cfgCache.t < M && cfgCache.v) return cfgCache.v;
  cfgCache = { t: Date.now(), v: (await kv.get<Cfg>(["ml", "cfg"])).value };
  prueba = cfgCache.v?.prueba !== false;
  return cfgCache.v;
}
async function tokens(): Promise<Tok[]> {
  const out: Tok[] = [];
  for await (const x of kv.list<Tok>({ prefix: ["ml", "tok"] })) if (x.value.exp > Date.now()) out.push(x.value);
  return out;
}
async function ml(t: Tok, path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; j: any }> {
  try {
    const r = await fetch(API + path, {
      ...init,
      headers: { Authorization: `Bearer ${t.token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20000),
    });
    const txt = await r.text();
    let j: any = {};
    try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt.slice(0, 200) }; }
    return { ok: r.ok, status: r.status, j };
  } catch (e) { return { ok: false, status: 0, j: { error: String(e) } }; }
}
async function anotar(que: string) {
  const l = ((await kv.get<string[]>(["ml", "log"])).value) ?? [];
  l.unshift(new Date(Date.now() - 3 * H).toISOString().slice(5, 16).replace("T", " ") + " " + que.slice(0, 160));
  await kv.set(["ml", "log"], l.slice(0, 40));
}

// Envía por Whapi (opcionalmente citando un mensaje) y marca el id como enviado por el bot.
async function wa(numero: string, body: string, quoted?: string): Promise<string> {
  if (!numero) return "";
  try {
    const r = await fetch(`${WHAPI}/messages/text`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env("WHAPI_TOKEN")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ to: chatDe(numero), body, ...(quoted ? { quoted } : {}) }),
      signal: AbortSignal.timeout(20000),
    });
    const j = await r.json().catch(() => ({}));
    const id = j?.message?.id ?? "";
    if (id) await kv.set(["enviado", id], 1, { expireIn: D });
    else await anotar("whapi falló " + JSON.stringify(j).slice(0, 100));
    return id;
  } catch (e) { await anotar("whapi error " + String(e)); return ""; }
}
const numDe = (c: Cfg, nombre: string) => nombre === "David" ? c.david : (prueba ? "" : c.personas[nombre] ?? "");

// ---------- IA ----------
async function ia(prompt: string): Promise<any> {
  for (const m of MODELOS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${env("GEMINI_API_KEY")}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 1024, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "minimal" } },
        }),
        signal: AbortSignal.timeout(25000),
      });
      const j = await r.json();
      const txt = j?.candidates?.[0]?.content?.parts?.filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text ?? "").join("") ?? "";
      if (txt) return JSON.parse(txt.replace(/^```(json)?|```$/g, "").trim());
    } catch (_) { /* probar el siguiente modelo */ }
  }
  return null;
}

const REGLAS_ML = `Reglas de Mercado Libre y del negocio:
- Español rioplatense, cálido y cortito (1 a 3 oraciones), como responde el equipo. Podés empezar con "¡Hola! ¿Cómo estás?" o parecido.
- PROHIBIDO: links, teléfonos, mails, redes sociales, direcciones web o invitar a hablar por fuera de Mercado Libre.
- Nunca menciones el IVA ni nombres de proveedores. Nunca inventes datos.`;

type Apr = { u: string; i: string; q: string; a: string; t: string };
async function similares(texto: string, titulo: string, item: string, n = 12): Promise<Apr[]> {
  const tq = toks(texto), tt = toks(titulo);
  const out: [number, Apr][] = [];
  for await (const x of kv.list<Apr>({ prefix: ["ml", "apr"] })) {
    const a = x.value;
    let s = 0;
    for (const t of toks(a.q)) if (tq.has(t)) s += 2;
    for (const t of toks(a.t)) if (tt.has(t)) s += 1;
    if (a.i === item) s += 6;
    if (s > 2) out.push([s, a]);
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, n).map((x) => x[1]);
}
async function aprender(c: { id: number; uid: string; item: string; texto: string; titulo: string }, respuesta: string) {
  if (!respuesta) return;
  await kv.set(["ml", "apr", c.id], { u: c.uid, i: c.item, q: corto(c.texto, 400), a: corto(respuesta, 600), t: corto(c.titulo, 120) });
}

async function datosItem(t: Tok, item: string): Promise<{ titulo: string; ficha: string }> {
  const it = (await ml(t, `/items/${item}`)).j ?? {};
  const desc = (await ml(t, `/items/${item}/description`)).j?.plain_text ?? "";
  const attrs = (it.attributes ?? []).filter((a: any) => a.value_name).slice(0, 45).map((a: any) => `${a.name}: ${a.value_name}`).join("; ");
  const titulo = it.title ?? item;
  return {
    titulo,
    ficha: `Título: ${titulo}\nPrecio: $${it.price ?? "?"}\nStock disponible: ${it.available_quantity ?? "?"}\nCondición: ${it.condition ?? ""}\n` +
      `Atributos: ${attrs}\nDescripción: ${corto(desc, 2500)}`,
  };
}

// ---------- preguntas ----------
async function nuevaPregunta(t: Tok, q: any, sim = false) {
  if (!sim) await kv.set(["ml", "vistaq", q.id], 1, { expireIn: 30 * D });
  const edad = Date.now() - new Date(q.date_created).getTime();
  if (!sim && (q.deleted_from_listing || q.hold || edad > 4 * D)) return;
  const { titulo, ficha } = await datosItem(t, q.item_id);
  const ej = await similares(q.text, titulo, q.item_id);
  const ejemplos = ej.map((e) => `- [${e.t}] P: "${e.q}" → R: "${e.a}"`).join("\n") || "(ninguna)";
  const r = await ia(`Respondés preguntas de compradores en Mercado Libre para la tienda "${t.nick}".
Decidí si podés responder esta pregunta con TOTAL CERTEZA usando SOLO los datos de la publicación o una respuesta anterior del equipo a una pregunta equivalente sobre el mismo producto (o uno idéntico).
Si falta el dato, hay cualquier duda, o la pregunta es sobre envíos, plazos, retiro, horarios, facturas, descuentos, precios especiales, compras por cantidad, cambios, garantía, un reclamo o algo de un pedido ya hecho → "sabe": false.
${REGLAS_ML}

DATOS DE LA PUBLICACIÓN:
${ficha}

RESPUESTAS ANTERIORES DEL EQUIPO (para datos y para copiar el estilo):
${ejemplos}

PREGUNTA DEL COMPRADOR: "${q.text}"

Devolvé JSON: {"sabe": true|false, "respuesta": "texto listo para publicar, o vacío"}`);
  if (sim && r?.sabe === true) {
    const c0 = await cfg();
    if (c0) await wa(c0.david, `🧪 PRUEBA (${t.nick})\n💬 "${q.text}"\n🤖 Esta la respondería solo, así:\n"${r.respuesta}"`);
    return;
  }
  if (!sim && r?.sabe === true && typeof r.respuesta === "string" && r.respuesta.trim().length > 3) {
    const p = await ml(t, `/answers`, { method: "POST", body: JSON.stringify({ question_id: q.id, text: r.respuesta.trim().slice(0, 1900) }) });
    if (p.ok) {
      await anotar(`${t.nick} respondida sola: ${corto(q.text, 60)} → ${corto(r.respuesta, 80)}`);
      await kv.set(["ml", "sola", q.id], { nick: t.nick, titulo, q: q.text, a: r.respuesta, t: Date.now() }, { expireIn: 30 * D });
      const c1 = await cfg();
      for (const quien of ["David", "Norma"]) {
        const num = c1 ? numDe(c1, quien) : ""; if (!num) continue;
        const id = await wa(num, `🤖 Respondí sola · *${t.nick}*\n📦 ${titulo}\n💬 "${corto(q.text, 300)}"\n✅ "${corto(r.respuesta, 500)}"\n\nSi no está bien, respondé este mensaje con la respuesta correcta y aprendo para la próxima ✍️`);
        if (id) await kv.set(["ml", "solamsg", id], { id: q.id, uid: t.uid, item: q.item_id, texto: q.text, titulo }, { expireIn: 14 * D });
      }
      return;
    }
    await anotar(`${t.nick} no se pudo publicar ${p.status} ${JSON.stringify(p.j).slice(0, 80)}`);
  }
  const c = await cfg();
  const caso: Caso = {
    id: q.id, uid: t.uid, nick: t.nick, item: q.item_id, titulo, texto: q.text, creado: Date.now(),
    aQuien: [...(prueba ? [] : Object.keys(c?.personas ?? {})), "David"], msgs: {}, rec: 0, resp: [],
  };
  await kv.set(["ml", "q", q.id], caso, { expireIn: 7 * D });
  await avisarPregunta(caso);
}

// David recibe a cualquier hora; el resto del equipo de 8 a 22.
async function avisarPregunta(caso: Caso) {
  const c = await cfg(); if (!c) return;
  const horario = enHorario();
  if (caso.davidAvisado && (caso.avisado || !horario)) return;
  for (const quien of caso.aQuien) {
    if (quien === "David" ? caso.davidAvisado : !horario) continue;
    const num = numDe(c, quien); if (!num) continue;
    const deNoche = quien !== "David" && caso.davidAvisado && Date.now() - caso.davidAvisado > 20 * M;
    const txt = deNoche
      ? `Holaa ${quien}! ☀️ Che, me parece que David está re quebrado jaja 😴 Anoche le pregunté esta a él y tampoco me respondió… ¿no hay un humano que me ayude? Mirá que voy a hacer huelga eh 😂\n\n🏪 Cuenta: *${caso.nick}*\n📦 Producto: ${caso.titulo}\n💬 Pregunta: "${caso.texto}"\n\nMe podés contestar por acá o directo en ML. ¡Porfa! Que si respondo cualquier cosa, después David me da con el látigo 🙈`
      : quien === "David"
      ? `🔔 ${caso.nick} — pregunta sin responder\n📦 ${caso.titulo}\n💬 "${caso.texto}"\nRespondé por acá o en ML.`
      : `Hola ${quien}! 👋 Soy el asistente de David. En la cuenta *${caso.nick}* entró una pregunta de un cliente que no sé bien cómo responder, y vos conocés los productos mucho mejor que yo 🙌\n\n📦 Producto: ${caso.titulo}\n💬 Pregunta: "${caso.texto}"\n\n¿Serías tan amable de ayudarme con la respuesta? Podés contestarla directo en ML o mandármela por acá y yo la publico. ¡Muchas gracias! Con lo que me enseñás, la próxima vez ya voy a poder darte una mano con preguntas parecidas 😊`;
    const id = await wa(num, txt);
    if (id) { caso.msgs[quien] = id; await kv.set(["ml", "qmsg", id], caso.id, { expireIn: 7 * D }); }
  }
  caso.davidAvisado = caso.davidAvisado ?? Date.now();
  if (horario) caso.avisado = Date.now();
  await kv.set(["ml", "q", caso.id], caso, { expireIn: 7 * D });
  await anotar(`${caso.nick} pregunta al equipo: ${corto(caso.texto, 80)}`);
}

async function cerrar(caso: Caso, final: string, origen: string) {
  caso.cerrado = true;
  await kv.set(["ml", "q", caso.id], caso, { expireIn: 2 * D });
  if (final) await aprender(caso, final);
  const c = await cfg(); if (!c) return;
  const respondieron = new Set(caso.resp.map((r) => r.quien));
  for (const quien of caso.aQuien) {
    if (!caso.msgs[quien]) continue;
    const num = numDe(c, quien); if (!num) continue;
    if (quien === "David") await wa(num, `✅ ${caso.nick}: respondida${origen ? " " + origen : ""}\n💬 "${corto(caso.texto, 150)}"\n➡️ ${final ? `"${corto(final, 400)}"` : "—"}`);
    else if (respondieron.has(quien)) await wa(num, "¡Gracias por la ayuda! Ya le respondimos al cliente 🙌", caso.msgs[quien]);
    else await wa(num, `✅ Esta ya está respondida, ¡gracias! 🙌`, caso.msgs[quien]);
  }
}

async function publicar(t: Tok, caso: Caso) {
  const lista = caso.resp.map((r, i) => `${i + 1}) "${r.texto}"`).join("\n");
  const r = await ia(`Un comprador preguntó en Mercado Libre (tienda "${caso.nick}") sobre "${caso.titulo}":
"${caso.texto}"

Respuestas que mandó el equipo:
${lista}

Elegí la mejor (la más correcta y completa; si se complementan podés combinarlas) y dejala lista para publicar: corregí ortografía y redacción, mantené el mismo contenido y el tono del equipo, SIN agregar ningún dato que no esté en esas respuestas.
${REGLAS_ML}
Devolvé JSON: {"respuesta": "..."}`);
  const final = (typeof r?.respuesta === "string" && r.respuesta.trim()) ? r.respuesta.trim() : caso.resp[0].texto;
  if (caso.id < 0) return cerrar(caso, "", "(PRUEBA: no se publicó nada en ML) con este texto:\n" + final);
  const p = await ml(t, `/answers`, { method: "POST", body: JSON.stringify({ question_id: caso.id, text: final.slice(0, 1900) }) });
  if (p.ok) { await anotar(`${caso.nick} publicada (equipo)`); return cerrar(caso, final, "con la ayuda del equipo"); }
  await anotar(`${caso.nick} error al publicar ${p.status} ${JSON.stringify(p.j).slice(0, 100)}`);
  const q = (await ml(t, `/questions/${caso.id}?api_version=4`)).j;
  if (q?.status && q.status !== "UNANSWERED") return cerrar(caso, q?.answer?.text ?? "", "en ML");
  // Si ML la rechazó (ej. texto no permitido), que la publique una persona.
  const c = await cfg();
  if (c && !caso.nadie) { caso.nadie = true; await wa(c.david, `⚠️ ${caso.nick}: ML no me dejó publicar la respuesta a "${corto(caso.texto, 120)}". Propuesta: "${corto(final, 300)}". ¿La publicás vos?`); }
  await kv.set(["ml", "q", caso.id], caso, { expireIn: 7 * D });
}

async function seguirPregunta(t: Tok, caso: Caso, sinResponder: Set<number>) {
  const ahora = Date.now();
  if (!caso.avisado || !caso.davidAvisado) await avisarPregunta(caso);
  if (caso.id > 0 && !sinResponder.has(caso.id)) {
    const q = (await ml(t, `/questions/${caso.id}?api_version=4`)).j;
    if (q?.status === "ANSWERED") return cerrar(caso, q?.answer?.text ?? "", "directo en ML");
    if (q?.status && q.status !== "UNANSWERED") { caso.cerrado = true; await kv.set(["ml", "q", caso.id], caso, { expireIn: 2 * D }); return; }
  }
  const c = await cfg(); if (!c) return;
  const staff = caso.aQuien.filter((x) => x !== "David");
  if (caso.resp.length) {
    const todas = staff.every((s) => caso.resp.some((r) => r.quien === s));
    if (todas || ahora - (caso.primera ?? ahora) >= 3 * M || (caso.avisado && ahora - caso.avisado >= 15 * M)) return publicar(t, caso);
    return;
  }
  if (!enHorario() || !caso.avisado) return;
  const pas = ahora - caso.avisado;
  if (caso.rec === 0 && pas >= 5 * M) {
    for (const s of staff) await wa(numDe(c, s), "Holaa 🙈 ¿me das una manito con esta? Mirá que si no respondo, después David me da latigazos en la espalda 😅😂 ¡Gracias!", caso.msgs[s]);
    caso.rec = 1;
  } else if (caso.rec === 1 && pas >= 10 * M) {
    for (const s of staff) await wa(numDe(c, s), "Chicas, ¿alguna me puede dar una mano con esta? 🙏 Así el cliente no se nos enfría y cuidamos la reputación entre todos 💪 ¡Gracias!", caso.msgs[s]);
    caso.rec = 2;
  } else if (caso.rec === 2 && pas >= 15 * M && !caso.nadie) {
    await wa(c.david, `⏰ Nadie respondió todavía esta pregunta de ${caso.nick}:\n💬 "${corto(caso.texto, 200)}"\n¿La respondés vos? (por acá o en ML)`, caso.msgs["David"]);
    caso.nadie = true;
  } else return;
  await kv.set(["ml", "q", caso.id], caso, { expireIn: 7 * D });
}

// Respuesta del equipo por WhatsApp. Devuelve true si el mensaje es de alguien del equipo y no hay que
// pasárselo al bot de ventas.
export async function quienEs(chat: string): Promise<string | null> {
  const c = await cfg(); if (!c) return null;
  const n = ult10(chat.split("@")[0]);
  if (ult10(c.david) === n) return "David";
  for (const [nombre, num] of Object.entries(c.personas)) if (ult10(num) === n) return nombre;
  return null;
}
export async function mensajeEquipo(quien: string, m: any): Promise<boolean> {
  const texto: string = (m.text?.body ?? "").trim();
  const citado: string = m.context?.quoted_id ?? m.context?.id ?? "";
  const c0 = await cfg();
  if (citado) {
    const sola = (await kv.get<any>(["ml", "solamsg", citado])).value;
    if (sola) {
      if (texto && c0) {
        await aprender({ id: sola.id, uid: sola.uid, item: sola.item, texto: sola.texto, titulo: sola.titulo }, texto);
        await wa(numDe(c0, quien), "Anotado ✍️ La próxima vez respondo así. (La que ya publiqué en ML no se puede editar.)", m.id);
        await anotar(`corrección de ${quien}: ${corto(texto, 60)}`);
      }
      return true;
    }
    const pv = (await kv.get<Pv>(["ml", "pvmsg", citado])).value;
    if (pv) return await responderPostventa(quien, pv, texto, m.id);
  }
  let id: number | null = citado ? (await kv.get<number>(["ml", "qmsg", citado])).value : null;
  if (citado && id === 0) return quien !== "David";           // citó un aviso de reclamo/postventa: nada que hacer
  let caso: Caso | null = id ? (await kv.get<Caso>(["ml", "q", id])).value : null;
  if (!caso) {
    let mejor: Caso | null = null;
    for await (const x of kv.list<Caso>({ prefix: ["ml", "q"] })) {
      const v = x.value;
      if (!v.cerrado && v.msgs?.[quien] && (!mejor || (v.creado ?? 0) > (mejor.creado ?? 0))) mejor = v;
    }
    caso = mejor;
  }
  if (!caso || caso.cerrado) {
    // ¿responde a un aviso de postventa de las últimas 24 hs sin citarlo?
    const pv = (await kv.get<Pv & { t: number }>(["ml", "pvult", quien])).value;
    if (pv && texto && Date.now() - pv.t < D) return await responderPostventa(quien, pv, texto, m.id);
    if (c0 && texto && !(await kv.get(["ml", "sinpend", quien])).value) {
      await kv.set(["ml", "sinpend", quien], 1, { expireIn: 30 * M });
      await wa(numDe(c0, quien), "¡Hola! 😊 Por ahora no tengo nada pendiente para vos. Yo me encargo de las preguntas, reclamos y mensajes de clientes de Mercado Libre: cuando te mande un aviso, respondeme ese mensaje y lo resuelvo 🙌", m.id);
    }
    return true;
  }
  if (!texto) return true;
  caso.resp = caso.resp.filter((r) => r.quien !== quien).concat({ quien, texto, t: Date.now() });
  caso.primera = caso.primera ?? Date.now();
  await kv.set(["ml", "q", caso.id], caso, { expireIn: 7 * D });
  const c = await cfg();
  if (c) await wa(numDe(c, quien), "¡Gracias! 🙌 Ya la publico.", m.id);
  await anotar(`${caso.nick} respuesta de ${quien}`);
  return true;
}

// ---------- postventa: responder al cliente lo que dice el equipo ----------
type Pv = { uid: string; nick: string; pack: string; buyer: string; ultimo: string; titulo: string };
async function guardarPv(id: string, quien: string, pv: Pv) {
  await kv.set(["ml", "qmsg", id], 0, { expireIn: 7 * D });
  await kv.set(["ml", "pvmsg", id], pv, { expireIn: 7 * D });
  await kv.set(["ml", "pvult", quien], { ...pv, t: Date.now() }, { expireIn: D });
}
async function responderPostventa(quien: string, pv: Pv, texto: string, mid: string): Promise<boolean> {
  const c = await cfg(); if (!c || !texto) return true;
  const t = (await tokens()).find((x) => x.uid === pv.uid);
  const r = await ia(`Sos del equipo de la tienda "${pv.nick}" en Mercado Libre. Un comprador escribió por su compra (${pv.titulo}): "${pv.ultimo}".
Tu compañero te pidió que le respondas esto: "${texto}".
Escribí el mensaje para el comprador: cordial, cortito, rioplatense, con el mismo contenido, sin agregar promesas ni datos nuevos.
${REGLAS_ML}
Devolvé JSON: {"mensaje": "..."}`);
  const msg = (typeof r?.mensaje === "string" && r.mensaje.trim()) ? r.mensaje.trim() : texto;
  let ok = false, err = "";
  if (t && pv.buyer) {
    const enviar = (pack: string) => ml(t, `/messages/packs/${pack}/sellers/${pv.uid}?tag=post_sale`, { method: "POST", body: JSON.stringify({ from: { user_id: pv.uid }, to: { user_id: pv.buyer }, text: msg.slice(0, 350) }) });
    let p = await enviar(pv.pack);
    if (!p.ok && JSON.stringify(p.j).includes("order_belong_pack")) {      // era una orden dentro de un pack
      const pk = (await ml(t, `/orders/${pv.pack}`)).j?.pack_id;
      if (pk) p = await enviar(String(pk));
    }
    ok = p.ok; err = `${p.status} ${JSON.stringify(p.j).slice(0, 120)}`;
  }
  await kv.delete(["ml", "pvult", quien]);
  await wa(numDe(c, quien), ok ? `✅ Listo, le escribí al cliente de ${pv.nick}:\n"${msg}"` : `⚠️ No pude mandarle el mensaje al cliente de ${pv.nick} (ML no me dejó). Respondele directo en ML porfa 🙏`, mid);
  await anotar(`postventa ${pv.nick} ${ok ? "respondida" : "error " + err}`);
  return true;
}

// Aprende de las preguntas ya respondidas (una cuenta por vuelta, una sola vez).
async function semilla(t: Tok) {
  if ((await kv.get(["ml", "semilla", t.uid])).value) return false;
  const qs: any[] = [];
  for (const off of [0, 50, 100, 150]) {
    const r = await ml(t, `/questions/search?seller_id=${t.uid}&status=ANSWERED&api_version=4&limit=50&offset=${off}&sort_fields=date_created&sort_types=DESC`);
    qs.push(...(r.j?.questions ?? []));
    if ((r.j?.questions ?? []).length < 50) break;
  }
  const ids = [...new Set(qs.map((q) => q.item_id))];
  const tit: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += 20) {
    const r = await ml(t, `/items?ids=${ids.slice(i, i + 20).join(",")}&attributes=id,title`);
    for (const x of (Array.isArray(r.j) ? r.j : [])) if (x?.body?.id) tit[x.body.id] = x.body.title;
  }
  let n = 0;
  for (const q of qs) {
    if (!q.answer?.text) continue;
    await aprender({ id: q.id, uid: t.uid, item: q.item_id, texto: q.text, titulo: tit[q.item_id] ?? "" }, q.answer.text); n++;
  }
  await kv.set(["ml", "semilla", t.uid], n);
  await anotar(`${t.nick} aprendidas ${n} respuestas viejas`);
  return true;
}

// ---------- reclamos ----------
async function grupoReclamo(uid: string): Promise<string[]> {
  const c = await cfg(); if (!c) return [];
  if (prueba) return [];
  return [...new Set([...(c.responsables[uid] ?? []), ...(c.reclamos_todas ?? [])])];
}
async function avisarGrupo(uid: string, texto: (nombre: string) => string, david: string, extra: string[] = [], soloDavid = false) {
  const c = await cfg(); if (!c) return;
  if (!soloDavid) for (const p of [...new Set([...(await grupoReclamo(uid)), ...extra])]) {
    const id = await wa(numDe(c, p), texto(p));
    if (id) await kv.set(["ml", "qmsg", id], 0, { expireIn: 7 * D });
  }
  if (david) await wa(c.david, david);
}

async function infoReclamo(t: Tok, d: any): Promise<Rec> {
  let titulo = "—";
  if (d.resource === "order") titulo = (await ml(t, `/orders/${d.resource_id}`)).j?.order_items?.[0]?.item?.title ?? titulo;
  else if (d.resource === "shipment") {
    const s = (await ml(t, `/shipments/${d.resource_id}/items`)).j;
    titulo = (Array.isArray(s) ? s[0]?.description : null) ?? titulo;
  }
  const razon = d.reason_id ? (await ml(t, `/post-purchase/v1/claims/reasons/${d.reason_id}`)).j?.detail ?? "" : "";
  const msgs = (await ml(t, `/post-purchase/v1/claims/${d.id}/messages`)).j;
  const delCliente = Array.isArray(msgs) ? msgs.filter((x: any) => x.sender_role === "complainant").map((x: any) => x.message).pop() : "";
  const dev = await ml(t, `/post-purchase/v2/claims/${d.id}/returns`);
  return {
    id: d.id, uid: t.uid, nick: t.nick, recurso: String(d.resource_id), titulo, stage: d.stage,
    motivo: corto([razon, delCliente].filter(Boolean).join(" — "), 250) || "—",
    devolucion: dev.ok && !!(dev.j?.id || dev.j?.status),
    atendido: Array.isArray(msgs) && msgs.some((x: any) => x.sender_role === "respondent"),
  };
}
const venceDe = (d: any) => {
  const f = (d.players ?? []).filter((p: any) => p.role === "respondent").flatMap((p: any) => p.available_actions ?? [])
    .map((a: any) => a.due_date).filter(Boolean).map((x: string) => new Date(x).getTime()).sort();
  return f[0] ?? 0;
};
const fecha = (ms: number) => { const x = new Date(ms - 3 * H); return `${["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][x.getUTCDay()]} ${x.getUTCDate()}/${x.getUTCMonth() + 1} ${String(x.getUTCHours()).padStart(2, "0")}:${String(x.getUTCMinutes()).padStart(2, "0")}`; };

async function avisarReclamo(r: Rec, vence: number) {
  const grupo = enHorario() && !r.avisado, david = !r.davidAvisado;
  if (!grupo && !david) return;
  const que = r.devolucion ? "el cliente inició una devolución" : "entró un reclamo";
  await avisarGrupo(r.uid,
    (n) => `Hola ${n}! 💛 Soy el asistente de David. Te aviso que ${que} en la cuenta *${r.nick}* 😟\n📦 Producto: ${r.titulo}\n🧾 Venta: #${r.recurso}\n💬 Motivo: "${r.motivo}"` +
      (vence ? `\n⏳ Hay tiempo para responder hasta: ${fecha(vence)}` : "") +
      `\n¿Le podés dar una miradita cuando puedas? Con un poquito de cariño seguro lo resolvemos y el cliente queda contento 🙌 ¡Gracias!`,
    !david ? "" : `⚠️ ${r.nick}: ${r.devolucion ? "devolución" : "reclamo"} nuevo\n📦 ${r.titulo} · Venta #${r.recurso}\n💬 "${r.motivo}"` + (vence ? `\n⏳ Vence: ${fecha(vence)}` : ""), [], !grupo);
  r.davidAvisado = true;
  if (grupo) r.avisado = Date.now();
}

async function reclamos(t: Tok) {
  const c = await cfg(); if (!c) return;
  const lista = (await ml(t, `/post-purchase/v1/claims/search?player_role=respondent&player_user_id=${t.uid}&status=opened&limit=50`)).j?.data;
  if (!Array.isArray(lista)) return;
  const base = !(await kv.get(["ml", "cbase", t.uid])).value;   // primera vez: registrar los que ya estaban, sin avisar
  for (const d of lista) {
    const k = ["ml", "c", d.id];
    let r = (await kv.get<Rec>(k)).value;
    const vence = venceDe(d);
    if (!r) {
      r = await infoReclamo(t, d);
      if (base) { r.avisado = Date.now(); r.davidAvisado = true; r.med = d.stage === "dispute"; r.atendido = true; }
      else {
        if (d.stage === "dispute") { r.med = true; await wa(c.david, `🚨 ${t.nick}: el reclamo de la venta #${r.recurso} está en *mediación* con ML\n📦 ${r.titulo}\nConviene mirarlo hoy.`); }
        await avisarReclamo(r, vence);
        await anotar(`${t.nick} reclamo nuevo ${r.id}`);
      }
    } else {
      if (d.stage === "dispute" && !r.med) {
        r.med = true;
        await wa(c.david, `🚨 ${t.nick}: el reclamo de la venta #${r.recurso} pasó a *mediación* con ML\n📦 ${r.titulo}\nConviene mirarlo hoy.`);
      }
      if (!r.avisado || !r.davidAvisado) await avisarReclamo(r, vence);
      if (r.avisado && !r.atendido) {
        const msgs = (await ml(t, `/post-purchase/v1/claims/${d.id}/messages`)).j;
        if (Array.isArray(msgs) && msgs.some((x: any) => x.sender_role === "respondent")) {
          r.atendido = true;
          await avisarGrupo(t.uid, () => `✅ El reclamo de ${t.nick} (${r!.titulo}) ya lo están atendiendo. ¡Gracias! 🙌`, "");
        } else if (enHorario()) {
          if (!r.rec2h && Date.now() - r.avisado >= 2 * H) {
            r.rec2h = true;
            await avisarGrupo(t.uid, () => `Holaa 🙈 ¿alguna le puede dar una manito al reclamo de ${t.nick} (${r!.titulo})? Así el cliente no se queda esperando 💛`, "");
          }
          if (!r.urg && vence && vence - Date.now() < D) {
            r.urg = true;
            await avisarGrupo(t.uid, () => `Chicas 🙏 al reclamo de ${t.nick} (${r!.titulo}) le queda menos de 1 día para responder. ¿Quién me ayuda? Cuidemos la reputación entre todos 💪`, `⏳ ${t.nick}: al reclamo #${r.recurso} le queda menos de 1 día y nadie respondió.`);
          }
        }
      }
    }
    r.stage = d.stage;
    await kv.set(k, r, { expireIn: 60 * D });
  }
  if (base) { await kv.set(["ml", "cbase", t.uid], 1); await anotar(`${t.nick} reclamos abiertos registrados: ${lista.length}`); }
}

// ---------- mensajes postventa sin leer hace 2 horas ----------
async function postventa(t: Tok) {
  const c = await cfg(); if (!c) return;
  const u = (await ml(t, `/messages/unread?role=seller&tag=post_sale`)).j?.results;
  if (!Array.isArray(u)) return;
  const abiertos = new Set<string>();
  for (const x of u) {
    const pack = String(x.resource ?? "").split("/")[2]; if (!pack) continue;
    abiertos.add(pack);
    const k = ["ml", "pv", t.uid, pack];
    const v = (await kv.get<{ visto: number; avisado?: number; d?: number }>(k)).value ?? { visto: Date.now() };
    if ((!v.avisado && enHorario() || !v.d) && Date.now() - v.visto >= 2 * H) {
      const ms = (await ml(t, `/messages/packs/${pack}/sellers/${t.uid}?tag=post_sale&mark_as_read=false&limit=10`)).j?.messages ?? [];
      const delCliente = ms.filter((m: any) => String(m.from?.user_id) !== t.uid);
      const ultimo = delCliente.map((m: any) => m.text).filter(Boolean)[0] ?? "";
      const buyer = String(delCliente[0]?.from?.user_id ?? "");
      const titulo = (await ml(t, `/orders/${pack}`)).j?.order_items?.[0]?.item?.title ?? (await ml(t, `/packs/${pack}`)).j?.orders?.[0]?.id ?? "su compra";
      const c2 = await cfg();
      const grupo = !v.avisado && enHorario();
      for (const p of grupo ? c2?.responsables[t.uid] ?? [] : []) {
        const id = await wa(numDe(c2!, p), `Hola ${p}! 💛 Un cliente de ${t.nick} nos escribió por su compra y quedó esperando una respuesta 🙈\n📦 ${titulo}\n💬 "${corto(ultimo, 250)}"\n¿Le das una manito cuando puedas? Podés responderle en ML, o contestarme este mensaje con lo que le digo y se lo mando yo 😊 ¡Mil gracias!`);
        if (id) await guardarPv(id, p, { uid: t.uid, nick: t.nick, pack, buyer, ultimo, titulo });
      }
      if (!v.d) {
        const id = await wa(c.david, `💬 ${t.nick}: mensaje postventa sin responder hace +2 hs\n📦 ${titulo}\n"${corto(ultimo, 200)}"\nRespondeme este mensaje con lo que le digo y se lo mando.`);
        if (id) await guardarPv(id, "David", { uid: t.uid, nick: t.nick, pack, buyer, ultimo, titulo });
      }
      v.d = Date.now();
      if (grupo) v.avisado = Date.now();
    }
    await kv.set(k, v, { expireIn: 10 * D });
  }
  for await (const x of kv.list({ prefix: ["ml", "pv", t.uid] })) if (!abiertos.has(String(x.key[3]))) await kv.delete(x.key);
}

// ---------- mensajes programados al equipo ({cuando, texto con [Nombre]}) ----------
async function programados() {
  const l = ((await kv.get<{ cuando: string; texto: string; hecho?: boolean }[]>(["ml", "prog"])).value) ?? [];
  const c = await cfg(); if (!c || prueba) return;
  let cambio = false;
  for (const p of l) {
    if (p.hecho || Date.now() < new Date(p.cuando).getTime()) continue;
    for (const n of Object.keys(c.personas)) await wa(numDe(c, n), p.texto.replaceAll("[Nombre]", n));
    p.hecho = true; cambio = true; await anotar("programado enviado");
  }
  if (cambio) await kv.set(["ml", "prog"], l);
}

// ---------- vuelta de cada minuto ----------
export async function vueltaML() {
  const lock = await kv.atomic().check({ key: ["ml", "lock"], versionstamp: null }).set(["ml", "lock"], 1, { expireIn: 55000 }).commit();
  if (!lock.ok) return;
  try {
    await refrescar().catch((e) => anotar("refrescar " + e));
    const ts = await tokens();
    if (!ts.length) return;
    const min = new Date().getUTCMinutes();
    for (const t of ts) {
      const r = await ml(t, `/questions/search?seller_id=${t.uid}&status=UNANSWERED&api_version=4&limit=50`);
      if (!r.ok) { await anotar(`${t.nick} preguntas ${r.status}`); continue; }
      const qs: any[] = r.j?.questions ?? [];
      const sin = new Set(qs.map((q) => q.id as number));
      for (const q of qs) if (!(await kv.get(["ml", "vistaq", q.id])).value && !(await kv.get(["ml", "q", q.id])).value) await nuevaPregunta(t, q);
      for await (const x of kv.list<Caso>({ prefix: ["ml", "q"] })) if (x.value.uid === t.uid && !x.value.cerrado) await seguirPregunta(t, x.value, sin);
      if (min % 5 === 0) { await reclamos(t).catch((e) => anotar("reclamos " + e)); await postventa(t).catch((e) => anotar("postventa " + e)); }
    }
    for (const t of ts) if (await semilla(t).catch(() => false)) break;
    await programados();
  } catch (e) { await anotar("error " + String(e).slice(0, 150)); }
  finally { await kv.delete(["ml", "lock"]); }
}

// ---------- el bot renueva solo los tokens de ML (GitHub no es confiable para esto) ----------
const APP_ID = "2405638073930826";
async function refrescar() {
  const cs = (await kv.get<string>(["ml", "cs"])).value; if (!cs) return;
  for await (const x of kv.list<{ uid: string; nick: string; rt: string }>({ prefix: ["ml", "rt"] })) {
    const t = (await kv.get<Tok>(["ml", "tok", x.value.uid])).value;
    if (t && t.exp - Date.now() > 90 * M) continue;                       // todavía le queda más de 1:30 h
    const r = await fetch(`${API}/oauth/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: APP_ID, client_secret: cs, refresh_token: x.value.rt }),
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!j?.access_token) {
      await anotar(`${x.value.nick} no pude renovar token ${JSON.stringify(j).slice(0, 80)}`);
      if (!(await kv.get(["ml", "avisotok", x.value.uid])).value) {
        await kv.set(["ml", "avisotok", x.value.uid], 1, { expireIn: 12 * H });
        const c = await cfg(); if (c) await wa(c.david, `⚠️ No pude renovar el acceso a Mercado Libre de ${x.value.nick}. Avisale a Claude.`);
      }
      continue;
    }
    await kv.set(["ml", "tok", x.value.uid], { uid: x.value.uid, nick: x.value.nick, token: j.access_token, exp: Date.now() + (Number(j.expires_in ?? 21600) - 600) * 1000 });
    if (j.refresh_token) await kv.set(["ml", "rt", x.value.uid], { ...x.value, rt: j.refresh_token });
  }
}
// GitHub pide acá el token vigente en vez de renovarlo (así no se pisan).
export async function tokenML(req: Request): Promise<Response> {
  const h = await sha(req.headers.get("x-clave") ?? "");
  if (h !== (await kv.get<string>(["ml", "clave"])).value) return new Response("no", { status: 403 });
  const uid = new URL(req.url).searchParams.get("uid") ?? "";
  await refrescar().catch(() => {});
  const t = (await kv.get<Tok>(["ml", "tok", uid])).value;
  if (!t || t.exp < Date.now() + 10 * M) return new Response("sin token", { status: 404 });
  return Response.json({ uid: t.uid, nick: t.nick, token: t.token, exp: t.exp });
}

// ---------- datos que manda el repo privado ----------
async function sha(s: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function datosML(req: Request): Promise<Response> {
  const clave = req.headers.get("x-clave") ?? "";
  if (clave.length < 20) return new Response("no", { status: 403 });
  const h = await sha(clave);
  const guardada = (await kv.get<string>(["ml", "clave"])).value;
  if (!guardada) await kv.set(["ml", "clave"], h);
  else if (guardada !== h) return new Response("no", { status: 403 });
  const b = await req.json().catch(() => ({}));
  for (const x of b.cuentas ?? []) {
    if (!x.uid || !x.token) continue;
    await kv.set(["ml", "tok", String(x.uid)], { uid: String(x.uid), nick: x.nick, token: x.token, exp: Date.now() + (Number(x.expires_in ?? 21600) - 600) * 1000 });
  }
  for (const x of b.refresh ?? []) if (x.uid && x.rt) await kv.set(["ml", "rt", String(x.uid)], { uid: String(x.uid), nick: x.nick, rt: x.rt });
  if (typeof b.cs === "string" && b.cs.length > 10) await kv.set(["ml", "cs"], b.cs);
  if (b.cfg?.personas) { await kv.set(["ml", "cfg"], b.cfg); cfgCache = { t: 0, v: null }; }
  if (Array.isArray(b.programar) && b.programar.length) await kv.set(["ml", "prog"], b.programar);
  for (const s of b.simular ?? []) {
    const t = (await tokens()).find((x) => x.uid === String(s.uid));
    if (t) await nuevaPregunta(t, { id: -Date.now() - Math.floor(Math.random() * 1000), item_id: s.item_id, text: s.texto, date_created: new Date().toISOString() }, true);
  }
  for await (const x of kv.list<Caso>({ prefix: ["ml", "q"] })) if (x.value.id < 0 && !x.value.cerrado && Date.now() - x.value.creado > 10 * M) await kv.delete(x.key);   // pruebas viejas
  await cfg();
  let abiertas = 0, aprendidas = 0, solas = 0, reclamosN = 0;
  for await (const x of kv.list<Caso>({ prefix: ["ml", "q"] })) if (!x.value.cerrado) abiertas++;
  for await (const _ of kv.list({ prefix: ["ml", "apr"] })) aprendidas++;
  for await (const _ of kv.list({ prefix: ["ml", "sola"] })) solas++;
  for await (const _ of kv.list({ prefix: ["ml", "c"] })) reclamosN++;
  return Response.json({
    ok: true, prueba, cuentas: (await tokens()).map((t) => t.nick), abiertas, aprendidas, respondidas_solas: solas, reclamos: reclamosN,
    ultimas_solas: (await Array.fromAsync(kv.list<any>({ prefix: ["ml", "sola"] }))).slice(-10).map((x) => `${x.value.nick} | ${corto(x.value.q, 80)} → ${corto(x.value.a, 120)}`),
    prog: (await kv.get(["ml", "prog"])).value,
    log: (await kv.get(["ml", "log"])).value,
  });
}
