# Lista chats privados de los ultimos DIAS donde el cliente escribio y nunca le mandamos el catalogo PDF.
# Si ENVIAR=1, les manda el catalogo con un mensaje corto (MENSAJE, {nombre} se reemplaza).
import os, json, time, urllib.request
T = os.environ["WT"]; H = {"Authorization": "Bearer " + T, "User-Agent": "Mozilla/5.0 negobazar-sincat", "Content-Type": "application/json"}
CAT = "https://github.com/negobazar/negobazar-canal/releases/download/catalogo/catalogo-negobazar.pdf"
def get(u): return json.load(urllib.request.urlopen(urllib.request.Request("https://gate.whapi.cloud" + u, headers=H), timeout=60))
def post(u, d): return json.load(urllib.request.urlopen(urllib.request.Request("https://gate.whapi.cloud" + u, data=json.dumps(d).encode(), headers=H), timeout=60))
desde = time.time() - float(os.environ.get("DIAS", "14")) * 86400
excl = [e.strip() for e in os.environ.get("EXCLUIR", "").split(",") if e.strip()]
chats = get("/chats?count=500").get("chats", [])
lista = []
for c in chats:
    cid = c.get("id", ""); lm = c.get("last_message") or {}
    if not cid.endswith("@s.whatsapp.net") or (lm.get("timestamp") or c.get("timestamp") or 0) < desde: continue
    num = cid.split("@")[0]
    if any(num.endswith(e) for e in excl): continue
    msgs = get(f"/messages/list/{cid}?count=60").get("messages", [])
    cli = [m for m in msgs if not m.get("from_me")]
    if not cli: continue
    def es_cat(m):
        d = m.get("document") or {}
        return m.get("from_me") and ("catalogo" in (d.get("filename") or "").lower() or "catálogo mayorista" in (d.get("caption") or "").lower())
    if any(es_cat(m) for m in msgs): continue
    textos = [(m.get("text") or {}).get("body") or (m.get("image") or {}).get("caption") or f"[{m.get('type')}]" for m in sorted(cli, key=lambda m: m["timestamp"])]
    nombre = next((m.get("from_name") for m in cli if m.get("from_name")), "") or c.get("name") or ""
    lista.append((cid, nombre, max(m["timestamp"] for m in cli), textos))
lista.sort(key=lambda x: -x[2])
print("sin catalogo:", len(lista))
for cid, nom, ts, textos in lista:
    print(f"- {nom[:22]:22} {cid.split('@')[0]} {time.strftime('%d/%m %H:%M', time.gmtime(ts-10800))} | {' / '.join(textos)[:140]}")
if os.environ.get("ENVIAR") == "1":
    msg = os.environ.get("MENSAJE", "")
    for cid, nom, ts, textos in lista:
        n = (nom or "").split(" ")[0]
        if msg: post("/messages/text", {"to": cid, "body": msg.replace("{nombre}", n).replace("  ", " ").replace(" !", "!")})
        time.sleep(2)
        r = post("/messages/document", {"to": cid, "media": CAT, "filename": "Catalogo-Negobazar.pdf", "caption": "📒 Catálogo mayorista Negobazar — precios sujetos a stock. Compra mínima $750.000."})
        print("enviado", cid.split("@")[0], str(r)[:60]); time.sleep(5)
