"""Difusion a contactos: links de los 2 canales + cupon $5.000.
  interesados -> chats de los ultimos 14 dias que nunca recibieron el catalogo: texto + catalogo PDF.
  todos       -> todos los chats privados donde el cliente nos escribio alguna vez: solo el texto.
Registra hashes (no numeros) en enviados.txt para no repetir. Repo publico: nunca imprime numeros ni nombres."""
import hashlib, json, os, random, re, sys, time, unicodedata, requests
API = "https://gate.whapi.cloud"; H = {"Authorization": "Bearer " + os.environ["WT"]}
CAT = "https://github.com/negobazar/negobazar-canal/releases/download/catalogo/catalogo-negobazar.pdf"
EXCL = [e.strip() for e in os.environ.get("EXCLUIR", "").split(",") if e.strip()] + ["5491168169442", "5491125371053"]
MAX = int(os.environ.get("MAX", "250")); PAUSA = (45, 80)
hid = lambda c: hashlib.sha256(c.encode()).hexdigest()[:12]
norm = lambda s: "".join(ch for ch in unicodedata.normalize("NFD", (s or "").lower()) if unicodedata.category(ch) != "Mn")
NO_MOLESTAR = re.compile(r"(no me interesa|no gracias|\bbaja\b|no me escriban|no molest|reclamo|estafa|denunc)")
CUERPO = """Tenemos *dos canales de WhatsApp* donde subimos ofertas todos los días. Sumate al que te sirva:

🏠 *NEGO3AZAR*, remates para tu casa y para revendedores que están arrancando:
👉 https://whatsapp.com/channel/0029Vav9l5yDp2Q6OO00lv0C

🏪 *Negobazar Mayorista*: si tenés un *bazar, galpón, local de limpieza* o sos un *revendedor con movimiento*, este canal es para vos 💪 Precios mayoristas, ingresos nuevos y combos armados para revender:
👉 https://whatsapp.com/channel/0029VbDc32VHgZWW9hoWUx3t

🎁 *REGALO:* si te sumás al canal, tenés *$5.000 de descuento en tu primera compra minorista* a precio de remate. Solo mostrá este mensaje en el local 😉 Válido hasta el *11/12/2026*."""
def nombre1(n):
    n = (n or "").strip().split(" ")[0]
    return n.capitalize() if n and n.replace(".", "").isalpha() and len(n) > 1 else ""
def texto(modo, nom):
    h = f"¡Hola {nom}! 👋" if nom else "¡Hola! 👋"
    if modo == "interesados":
        return f"{h} Perdón la demora. Te paso nuestro catálogo mayorista completo para que veas todo lo que tenemos 📒 Si algo te interesa, avisame y te armo el pedido a tu medida 🙌\n\n" + CUERPO
    return f"{h} Te escribimos de *Negobazar* 🙌\n\n" + CUERPO
def chats():
    out, off = [], 0
    while True:
        r = requests.get(API + "/chats", headers=H, params={"count": 500, "offset": off}, timeout=60).json().get("chats", [])
        out += r; off += 500
        if len(r) < 500 or off >= 5000: break
    return [c for c in out if c.get("id", "").endswith("@s.whatsapp.net")]
modo = sys.argv[1]; enviar = os.environ.get("ENVIAR") == "1"
ya = set(open("enviados.txt").read().split()) if os.path.exists("enviados.txt") else set()
desde = time.time() - 14 * 86400
cand = []
cs = chats(); print("chats privados:", len(cs))
for c in cs:
    cid = c["id"]; num = cid.split("@")[0]
    if hid(cid) in ya or any(num.endswith(e) for e in EXCL): continue
    ts = (c.get("last_message") or {}).get("timestamp") or c.get("timestamp") or 0
    if modo == "interesados" and ts < desde: continue
    ms = requests.get(f"{API}/messages/list/{cid}", headers=H, params={"count": 60}, timeout=60).json().get("messages", [])
    cli = [m for m in ms if not m.get("from_me")]
    if not cli: continue
    tc = norm(" ".join((m.get("text") or {}).get("body") or "" for m in cli))
    if NO_MOLESTAR.search(tc): continue
    tiene_cat = any(m.get("from_me") and "catalogo" in ((m.get("document") or {}).get("filename") or "").lower() for m in ms)
    if modo == "interesados" and tiene_cat: continue
    if any(m.get("from_me") and "0029Vav9l5yDp2Q6OO00lv0C" in ((m.get("text") or {}).get("body") or "") for m in ms): continue
    nom = nombre1(next((m.get("from_name") for m in cli if m.get("from_name")), "") or c.get("name"))
    cand.append((cid, nom, ts)); time.sleep(0.2)
cand.sort(key=lambda x: -x[2])
print(modo, "a enviar:", len(cand), "(tope", MAX, ")")
for cid, _, ts in cand: print(" ...", cid.split("@")[0][-4:], time.strftime("%d/%m", time.gmtime(ts - 10800)))
if enviar:
    hechos = 0
    for cid, nom, _ in cand[:MAX]:
        try:
            r = requests.post(API + "/messages/text", headers=H, json={"to": cid, "body": texto(modo, nom)}, timeout=60)
            if modo == "interesados":
                time.sleep(3)
                requests.post(API + "/messages/document", headers=H, json={"to": cid, "media": CAT, "filename": "Catalogo-Negobazar.pdf",
                              "caption": "📒 Catálogo mayorista Negobazar — precios sujetos a stock. Compra mínima $750.000."}, timeout=90)
            print("ok ...", cid.split("@")[0][-4:], r.status_code)
            if r.status_code < 300:
                open("enviados.txt", "a").write(hid(cid) + "\n"); hechos += 1
        except Exception as e:
            print("error", str(e)[:80])
        time.sleep(random.randint(*PAUSA))
    print("enviados:", hechos)
