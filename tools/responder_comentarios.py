"""
Responde comentarios viejos con CANAL / MAYORISTA / LISTA en @negobazar (IG): respuesta pública + mensaje privado.
Uso: python tools/responder_comentarios.py ver|enviar   (solo comentarios de los últimos 7 días, límite de Meta)
"""
import os, sys, json, time, requests
G = "https://graph.facebook.com/v21.0"; T = os.environ["META_TOKEN"]; IG = os.environ["IG_USER_ID"]; PAGE = os.environ["FB_PAGE_ID"]
MIN = ("¡Hola! 👋 Gracias por escribirnos.\nSumate a nuestro canal de WhatsApp NEGO3AZAR: todos los días subimos productos para tu casa "
       "a precios de remate, sin mínimo de compra 👉 https://whatsapp.com/channel/0029Vav9l5yDp2Q6OO00lv0C\nY si querés ver todo ya, "
       "entrá a pedidos.negobazar.com.ar 🛒\n¿Dudas? 11 2537-1053\n— NEGOBAZAR")
MAY = ("¡Hola! 👋 Gracias por escribirnos.\nEstate atento: enviamos el catálogo actualizado por nuestro canal de WhatsApp 👉 "
       "https://whatsapp.com/channel/0029VbDc32VHgZWW9hoWUx3t\nSeguinos para que no te pierdas las ofertas 🔥\n📦 Compra mínima $750.000 mezclando productos\n"
       "🚚 Envío gratis CABA y GBA – enviamos a todo el país\n¿Dudas? 11 2537-1053\n— NEGOBAZAR")
PUB = "¡Te mandamos el link por privado! 📩 NEGOBAZAR"
def get(r, tok=T, **p): p["access_token"] = tok; return requests.get(f"{G}/{r}", params=p, timeout=60).json()
def post(r, tok=T, **d): d["access_token"] = tok; return requests.post(f"{G}/{r}", data=d, timeout=60).json()
modo = sys.argv[1]
ptok = get(PAGE, fields="access_token")["access_token"]
me = get(IG, fields="username").get("username")
lim = time.time() - 7 * 86400
media = get(f"{IG}/media", fields="id,timestamp,permalink", limit=40).get("data", [])
n = env = 0
for m in media:
    cs = get(f"{m['id']}/comments", fields="id,text,username,timestamp,replies{username}", limit=100).get("data", [])
    for c in cs:
        t = (c.get("text") or "").upper()
        msg = MIN if "CANAL" in t else MAY if ("MAYORISTA" in t or "LISTA" in t) else None
        if not msg: continue
        ya = any(r.get("username") == me for r in (c.get("replies") or {}).get("data", []))
        ts = time.mktime(time.strptime(c["timestamp"][:19], "%Y-%m-%dT%H:%M:%S"))
        n += 1
        print(("YA RESPONDIDO " if ya else "") + ("VIEJO " if ts < lim else ""), c["timestamp"][:10], "…" + (c.get("username") or "")[-3:], t[:30], m["permalink"])
        if modo == "enviar" and not ya and ts >= lim:
            r1 = post(f"{IG}/messages", ptok, recipient=json.dumps({"comment_id": c["id"]}), message=json.dumps({"text": msg}))
            r2 = post(f"{c['id']}/replies", message=PUB)
            print("   DM:", "ok" if "error" not in r1 else r1["error"].get("message"), "| respuesta:", "ok" if "error" not in r2 else r2["error"].get("message"))
            env += 1; time.sleep(3)
print(f"Comentarios con palabra clave: {n}; enviados ahora: {env}")
