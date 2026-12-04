"""
Mira el video con Gemini (gratis, GEMINI_API_KEY) y arma el plan de edicion en JSON.

Uso: python reels/planear.py crudo.mp4 palabras.json plan.json [PALABRA_FORZADA]
"""
import json, os, re, subprocess, sys, time, requests

K = os.environ["GEMINI_API_KEY"]
API = "https://generativelanguage.googleapis.com"
MODELOS = ["gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-3.1-flash-lite", "gemini-flash-lite-latest"]

HASHTAGS = {
    "mayorista": "#negobazar #mayorista #bazarmayorista #comercios #revendedores #emprendedores #bazar #mayoristaargentina",
    "minorista": "#negobazar #bazar #hogar #decohogar #cocina #renovatucasa #parqueavellaneda #showroom",
}

NEGOCIO = """
NEGOBAZAR vende bazar, cocina, hogar, limpieza, textil, camping y sillones. Tiene DOS públicos y nunca hay que mezclarlos en un mismo video:
1) MAYORISTA (comercios, bazares, kioscos, mueblerías, revendedores grandes): compran en www.negobazar.com.ar,
   compra mínima $750.000 combinando productos, envíos a todo el país, CABA y GBA sin cargo. Palabra para comentar: MAYORISTA.
2) MINORISTA (pequeños revendedores que no llegan al mínimo, o gente que quiere renovar su casa): piden en pedidos.negobazar.com.ar,
   SIN mínimo de compra, y retiran en el showroom de White 2075, Parque Avellaneda (CABA). Palabra para comentar: CANAL.
Estilo: español rioplatense (voseo), cercano, con onda, vendedor pero no exagerado. No inventes precios, descuentos ni promesas.
No pongas "por mayor y por menor" salvo que el video realmente hable de los dos.
"""

PEDIDO = """Sos el editor de reels de Instagram de @negobazar. Mirá el video completo (imagen y audio) y armá el plan de edición.
{negocio}
Transcripción con tiempos (puede tener errores): {trans}
{forzada}
Reglas:
- Decidí a qué público le habla el video (mayorista o minorista) según lo que se ve y se dice.
- "cortar": tramos [inicio, fin] en segundos del video ORIGINAL a eliminar: tiempos muertos largos, tomas fallidas, y sobre todo
  cualquier parte donde un producto parezca fallado o no funcione (ej. alguien que no puede abrir un sillón). Si no hay nada que cortar, [].
  No cortes frases a la mitad. Dejá 1 o 2 segundos de margen a cada lado de una toma fallida para que no quede nada.
- "hook": 2 o 3 líneas MUY cortas para los primeros 3 segundos (línea 1 en MAYÚSCULAS, máx 22 caracteres; línea 2 más chica, máx 30).
  Tiene que salir de lo que pasa en el video, que enganche y haga frenar el scroll.
- "textos": 2 a 4 carteles cortos (máx 26 caracteres por línea, 1 o 2 líneas) con "desde" y "hasta" en segundos del video ORIGINAL,
  que acompañen lo que se ve en ese momento. No repitas lo que ya dicen los subtítulos palabra por palabra.
- "cta_chico": línea chica bajo "COMENTÁ «PALABRA»" (máx 30 caracteres), ej. "y te pasamos el catálogo".
- "portada": 2 o 3 líneas para la tapa (línea 1 y 2 grandes en MAYÚSCULAS, máx 14 caracteres cada una; línea 3 chica).
- "portada_segundo": segundo del video ORIGINAL con la mejor imagen para la tapa (cara expresiva o producto bien visible).
- "caption": texto de la publicación, 4 a 7 renglones con emojis, con los datos del canal que corresponde, pidiendo comentar la palabra,
  y 5 a 8 hashtags al final.
- Nada de emojis en hook, textos, cta_chico ni portada.
Respondé SOLO este JSON:
{{"publico":"mayorista|minorista","palabra":"MAYORISTA|CANAL","resumen":"qué pasa en el video","cortar":[[0,0]],
"hook":["",""],"textos":[{{"desde":0,"hasta":0,"lineas":[""]}}],"cta_chico":"","portada":["","",""],"portada_segundo":0,"caption":""}}"""


def subir(f):
    tam = os.path.getsize(f)
    r = requests.post(f"{API}/upload/v1beta/files?key={K}", headers={
        "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": str(tam), "X-Goog-Upload-Header-Content-Type": "video/mp4"},
        json={"file": {"display_name": "reel"}}, timeout=60)
    r.raise_for_status()
    url = r.headers["x-goog-upload-url"]
    r = requests.post(url, headers={"Content-Length": str(tam), "X-Goog-Upload-Offset": "0",
                                    "X-Goog-Upload-Command": "upload, finalize"}, data=open(f, "rb"), timeout=600)
    r.raise_for_status()
    info = r.json()["file"]
    for _ in range(60):
        if info.get("state") == "ACTIVE":
            return info["uri"]
        time.sleep(5)
        info = requests.get(f"{API}/v1beta/{info['name']}?key={K}", timeout=30).json()
    raise SystemExit("Gemini no terminó de procesar el video")


def main(crudo, pal_f, plan_f, forzada="", publico=""):
    liviano = "liviano.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", crudo, "-vf", "scale=-2:640", "-r", "15", "-c:v", "libx264",
                    "-crf", "30", "-preset", "veryfast", "-c:a", "aac", "-b:a", "64k", liviano], check=True)
    uri = subir(liviano)
    pal = json.load(open(pal_f, encoding="utf-8")) if os.path.exists(pal_f) else []
    trans = " ".join(f"[{w['s']:.1f}]{w['w']}" for w in pal) or "(no se detectó voz, solo música o ambiente)"
    forz = f"IMPORTANTE: la palabra para comentar en este video es {forzada} (usá el público que corresponde a esa palabra; si no es MAYORISTA ni CANAL, decidí el público por el contenido)." if forzada else ""
    if publico:
        forz += f" El video es para el público {publico.upper()}: todo el contenido (textos, caption, datos) tiene que ser solo de ese canal."
    cuerpo = {"contents": [{"parts": [{"file_data": {"mime_type": "video/mp4", "file_uri": uri}},
                                      {"text": PEDIDO.format(negocio=NEGOCIO, trans=trans[:6000], forzada=forz)}]}],
              "generationConfig": {"responseMimeType": "application/json", "temperature": 0.7}}
    ultimo = ""
    for m in MODELOS:
        for intento in range(3):
            r = requests.post(f"{API}/v1beta/models/{m}:generateContent?key={K}", json=cuerpo, timeout=300)
            if r.status_code == 200:
                txt = r.json()["candidates"][0]["content"]["parts"][0]["text"]
                try:
                    plan = json.loads(txt)
                except json.JSONDecodeError as e:
                    ultimo = f"{m}: JSON mal armado ({e})"
                    print(ultimo, flush=True)
                    continue
                if forzada:
                    plan["palabra"] = forzada.upper()
                if publico:
                    plan["publico"] = publico
                # hashtags fijos por canal (Gemini a veces inventa cualquiera)
                cap = re.sub(r"(\s*#\S+)+\s*$", "", plan.get("caption", "")).rstrip()
                plan["caption"] = cap + "\n\n" + HASHTAGS.get(plan.get("publico"), HASHTAGS["mayorista"])
                json.dump(plan, open(plan_f, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
                print(f"Plan armado con {m}:", json.dumps(plan, ensure_ascii=False)[:1500])
                return
            ultimo = f"{m}: {r.status_code} {r.text[:300]}"
            print(ultimo, flush=True)
            if r.status_code == 404:
                break
            time.sleep(30 if r.status_code in (429, 503) else 2)
    raise SystemExit("Gemini no respondió: " + ultimo)


if __name__ == "__main__":
    main(*sys.argv[1:6])
