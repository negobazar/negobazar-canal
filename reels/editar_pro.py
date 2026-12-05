"""
Versión PRO (prueba) del editor de reels. Igual que editar.py pero además:
- corta silencios y pausas largas usando los tiempos de Whisper
- detecta la cara y hace "punch-in" (zoom) alternado sobre la cara para dar ritmo
- carteles con animación de entrada/salida, barra de progreso arriba
Uso: python reels/editar_pro.py crudo.mp4 plan.json palabras.json salida_dir
"""
import json, os, subprocess, sys
import cv2
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from editar import FONT, YEL, NAVY, esc, duracion, tramos, mapear, subtitulos

PAUSA = 0.45      # silencio mayor a esto se corta
ZOOM = 1.14


def silencios(palabras, dur):
    cortes = []
    if not palabras:
        return cortes
    if palabras[0]["s"] > 0.4:
        cortes.append((0, palabras[0]["s"] - 0.15))
    for a, b in zip(palabras, palabras[1:]):
        if b["s"] - a["e"] > PAUSA:
            cortes.append((a["e"] + 0.12, b["s"] - 0.08))
    if dur - palabras[-1]["e"] > 0.8:
        cortes.append((palabras[-1]["e"] + 0.5, dur))
    return cortes


def unir(keep, minimo=0.35):
    out = []
    for a, b in keep:
        if out and a - out[-1][1] < 0.05:
            out[-1] = (out[-1][0], b)
        elif b - a >= minimo:
            out.append((a, b))
    return out


def caras(crudo, keep):
    try:
        return _caras(crudo, keep)
    except Exception as e:
        print("sin detección de cara:", e)
        cap = cv2.VideoCapture(crudo)
        return cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1080, cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1920, [None] * len(keep)


def _caras(crudo, keep):
    cap = cv2.VideoCapture(crudo)
    W0, H0 = cap.get(cv2.CAP_PROP_FRAME_WIDTH), cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
    det = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    res = []
    for a, b in keep:
        pts = []
        for k in range(4):
            cap.set(cv2.CAP_PROP_POS_MSEC, (a + (b - a) * (k + 0.5) / 4) * 1000)
            ok, fr = cap.read()
            if not ok:
                continue
            g = cv2.cvtColor(cv2.resize(fr, None, fx=0.5, fy=0.5), cv2.COLOR_BGR2GRAY)
            fs = det.detectMultiScale(g, 1.15, 5, minSize=(40, 40))
            if len(fs):
                x, y, w, h = max(fs, key=lambda f: f[2] * f[3])
                pts.append(((x + w / 2) * 2, (y + h / 2) * 2))
        if pts:
            pts.sort(); res.append(pts[len(pts) // 2])
        else:
            res.append(None)
    return W0, H0, res


def encuadre(W0, H0, cara, z):
    s = max(1080 / W0, 1920 / H0) * z
    sw, sh = int(W0 * s / 2) * 2, int(H0 * s / 2) * 2
    if cara:
        cx, cy = cara[0] * s, cara[1] * s
        x = min(max(cx - 540, 0), sw - 1080)
        y = min(max(cy - 1920 * 0.36, 0), sh - 1920)
    else:
        x, y = (sw - 1080) / 2, (sh - 1920) / 2
    return f"scale={sw}:{sh}:flags=lanczos,crop=1080:1920:{int(x)}:{int(y)}"


def caja(txt, y, size, t0, t1, inv=False):
    fc, bc = (YEL, NAVY) if inv else (NAVY, YEL)
    a = f"if(lt(t,{t0:.2f}+0.18),(t-{t0:.2f})/0.18,if(gt(t,{t1:.2f}-0.15),({t1:.2f}-t)/0.15,1))"
    yy = f"{y}+30*(1-min(1,(t-{t0:.2f})/0.18))"
    return (f"drawtext=fontfile={FONT}:text='{esc(txt)}':fontsize={size}:fontcolor={fc}:box=1:boxcolor={bc}"
            f":boxborderw=22:x=(w-text_w)/2:y='{yy}':alpha='{a}':enable='between(t,{t0:.2f},{t1:.2f})'")


def bloque(lineas, t0, t1, y0=300):
    out, y = [], y0
    for i, txt in enumerate(lineas[:3]):
        size = 80 if i == 0 else 52
        size = min(size, int(1900 / max(1, len(txt)))) if i == 0 else size
        out.append(caja(txt, y, size, t0 + 0.08 * i, t1, inv=i > 0))
        y += size + 58
    return out


def main(crudo, plan_f, pal_f, out):
    os.makedirs(out, exist_ok=True)
    plan = json.load(open(plan_f, encoding="utf-8"))
    palabras = json.load(open(pal_f, encoding="utf-8")) if os.path.exists(pal_f) else []
    dur = duracion(crudo)
    keep = unir(tramos(dur, plan.get("cortar", []) + silencios(palabras, dur)))
    total = sum(b - a for a, b in keep)
    palabra = plan.get("palabra", "MAYORISTA").upper()
    # cámara virtual: parto tramos largos en pedazos de ~3.5 s (en pausas entre palabras) para alternar plano/zoom
    cortes_pal = [w["e"] for w in palabras]
    nuevos = []
    for a, b in keep:
        ini = a
        while b - ini > 5.0:
            cand = [c for c in cortes_pal if ini + 2.8 <= c <= ini + 4.5 and c < b - 1.5]
            if not cand:
                break
            nuevos.append((ini, cand[0])); ini = cand[0]
        nuevos.append((ini, b))
    keep = nuevos
    W0, H0, cs = caras(crudo, keep)
    print(f"Original {dur:.1f}s -> {total:.1f}s en {len(keep)} tramos; caras en {sum(c is not None for c in cs)}/{len(cs)}")

    f = [f"drawbox=x=0:y=0:w='iw*t/{total:.2f}':h=10:color={YEL}@0.95:t=fill"]
    f += bloque(plan.get("hook", ["MIRÁ ESTO"]), 0, min(3.8, total))
    for t in plan.get("textos", []):
        a, b = mapear(t["desde"], keep), mapear(t["hasta"], keep)
        if a is None:
            continue
        b = min(b if b is not None and b > a else a + 4, a + 2.5)
        if a > 4 and b < total - 5:
            f += bloque(t["lineas"], a, b, y0=1420)
    f += bloque([f"COMENTÁ «{palabra}»", plan.get("cta_chico", "y te mandamos toda la info")], max(0, total - 4.5), total, y0=1420)
    f += subtitulos(palabras, keep)

    ins, partes = [], []
    for i, (a, b) in enumerate(keep):
        z = ZOOM if (i % 2 == 1 and b - a > 1.2) else 1.0
        base = encuadre(W0, H0, cs[i], z) + ",unsharp=5:5:0.9:5:5:0,eq=contrast=1.06:saturation=1.12,setsar=1,fps=30"
        ins += ["-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", crudo]
        partes.append(f"[{i}:v]{base}[v{i}];[{i}:a]aresample=48000,afade=t=in:d=0.03,afade=t=out:st={max(0, b - a - 0.05):.3f}:d=0.05[a{i}]")
    n = len(keep)
    fc = ";".join(partes) + ";" + "".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[cv][ca0];[ca0]highpass=f=80,equalizer=f=3000:t=q:w=1.2:g=3,equalizer=f=250:t=q:w=1:g=-2,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[ca];[cv]" + ",".join(f) + "[ov]"
    open(f"{out}/filtro.txt", "w", encoding="utf-8").write(fc)
    subprocess.run(["ffmpeg", "-v", "error", "-y", *ins, "-filter_complex_script", f"{out}/filtro.txt", "-map", "[ov]", "-map", "[ca]",
                    "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", f"{out}/reel_pro.mp4"], check=True)
    print("Listo PRO")


if __name__ == "__main__":
    main(*sys.argv[1:5])
