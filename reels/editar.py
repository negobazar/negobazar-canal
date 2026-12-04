"""
Edita un video crudo de Negobazar a partir de un plan (JSON) y de las palabras transcriptas (Whisper).

Uso: python reels/editar.py crudo.mp4 plan.json palabras.json salida_dir

Hace: corta las partes indicadas, pasa a vertical 1080x1920, mejora nitidez/color,
pone hook arriba, textos del plan, subtitulos amarillos (palabra clave en blanco),
CTA al final y arma la portada.
"""
import json, os, re, subprocess, sys

FONT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "Inter-ExtraBold.otf")
YEL, NAVY, W, H = "0xFFD200", "0x14213D", 1080, 1920
CLAVES = re.compile(r"negobazar|mayorista|canal|pedidos|white|\$|\d", re.I)


def esc(s):
    s = re.sub(r"[^\w\s¿?¡!.,:;«»\-$%/()áéíóúñüÁÉÍÓÚÑÜ]", "", s)  # sin emojis
    return s.replace("\\", "\\\\").replace(":", "\\:").replace("'", "’").replace("%", "\\%").replace(",", "\\,")


def duracion(f):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f],
                                capture_output=True, text=True).stdout.strip())


def tramos(dur, cortes):
    """Partes que se quedan (complemento de los cortes)."""
    cortes = sorted((max(0, a), min(dur, b)) for a, b in cortes if b > a)
    keep, t = [], 0.0
    for a, b in cortes:
        if a > t + 0.2:
            keep.append((t, a))
        t = max(t, b)
    if dur > t + 0.2:
        keep.append((t, dur))
    return keep or [(0, dur)]


def mapear(t, keep):
    acc = 0.0
    for a, b in keep:
        if a <= t <= b:
            return acc + t - a
        acc += b - a
    return None


def caja(txt, y, size, t0, t1, inv=False):
    fc, bc = (YEL, NAVY) if inv else (NAVY, YEL)
    return (f"drawtext=fontfile={FONT}:text='{esc(txt)}':fontsize={size}:fontcolor={fc}:box=1:boxcolor={bc}"
            f":boxborderw=22:x=(w-text_w)/2:y={y}:enable='between(t,{t0:.2f},{t1:.2f})'")


def bloque(lineas, t0, t1, y0=300):
    out, y = [], y0
    for i, txt in enumerate(lineas[:3]):
        size = 80 if i == 0 else 52
        size = min(size, int(1900 / max(1, len(txt)))) if i == 0 else size
        out.append(caja(txt, y, size, t0, t1, inv=i > 0))
        y += size + 58
    return out


def subtitulos(palabras, keep):
    ws = []
    for w in palabras:
        m = mapear((w["s"] + w["e"]) / 2, keep)
        if m is not None:
            d = w["e"] - w["s"]
            ws.append((w["w"].strip(), max(0, m - d / 2), m + d / 2))
    chunks, cur = [], []
    for w in ws:
        if cur and (len(cur) >= 3 or w[1] - cur[-1][2] > 0.35 or w[2] - cur[0][1] > 1.6):
            chunks.append(cur); cur = []
        cur.append(w)
    if cur:
        chunks.append(cur)
    out = []
    for i, c in enumerate(chunks):
        txt = " ".join(x[0] for x in c)
        t0 = c[0][1]
        t1 = max(c[-1][2], t0 + 0.4)
        if i + 1 < len(chunks):
            t1 = min(t1 + 0.25, chunks[i + 1][0][1])
        color = "white" if CLAVES.search(txt) else YEL
        size = 74 if len(txt) < 22 else 60
        out.append(f"drawtext=fontfile={FONT}:text='{esc(txt)}':fontsize={size}:fontcolor={color}:borderw=7:bordercolor=black"
                   f":x=(w-text_w)/2:y=1290:enable='between(t,{t0:.2f},{t1:.2f})'")
    return out


def main(crudo, plan_f, pal_f, out):
    os.makedirs(out, exist_ok=True)
    plan = json.load(open(plan_f, encoding="utf-8"))
    palabras = json.load(open(pal_f, encoding="utf-8")) if os.path.exists(pal_f) else []
    dur = duracion(crudo)
    keep = tramos(dur, plan.get("cortar", []))
    total = sum(b - a for a, b in keep)
    palabra = plan.get("palabra", "MAYORISTA").upper()

    f = []
    f += bloque(plan.get("hook", ["MIRÁ ESTO"]), 0, min(3.8, total))
    for t in plan.get("textos", []):
        a, b = mapear(t["desde"], keep), mapear(t["hasta"], keep)
        if a is None:
            continue
        b = b if b is not None and b > a else a + 4
        b = min(b, a + 2.5)   # carteles del medio: pocos segundos
        if a > 4 and b < total - 5:
            f += bloque(t["lineas"], a, b, y0=1420)   # abajo, para no tapar la cara
    f += bloque([f"COMENTÁ «{palabra}»", plan.get("cta_chico", "y te mandamos toda la info")], max(0, total - 4.5), total, y0=1420)
    f += subtitulos(palabras, keep)

    base = "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,hqdn3d=1.5:1.5:4:4,unsharp=5:5:0.9:5:5:0,eq=contrast=1.06:saturation=1.12,setsar=1,fps=30"
    ins, partes = [], []
    for i, (a, b) in enumerate(keep):
        ins += ["-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", crudo]
        partes.append(f"[{i}:v]{base}[v{i}];[{i}:a]aresample=48000,afade=t=in:d=0.06,afade=t=out:st={max(0, b - a - 0.08):.3f}:d=0.08[a{i}]")
    n = len(keep)
    fc = ";".join(partes) + ";" + "".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[cv][ca0];[ca0]highpass=f=80,equalizer=f=3000:t=q:w=1.2:g=3,equalizer=f=250:t=q:w=1:g=-2,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[ca];[cv]" + ",".join(f) + "[ov]"
    open(f"{out}/filtro.txt", "w", encoding="utf-8").write(fc)
    subprocess.run(["ffmpeg", "-v", "error", "-y", *ins, "-filter_complex_script", f"{out}/filtro.txt", "-map", "[ov]", "-map", "[ca]",
                    "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-maxrate", "9M", "-bufsize", "18M", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", f"{out}/reel.mp4"], check=True)

    # portada
    ts = float(plan.get("portada_segundo", 1.0))
    ts = ts if 0 <= ts < dur else 1.0
    lin = plan.get("portada", plan.get("hook", ["NEGOBAZAR"]))[:3]
    pf, y = [], 1150
    for i, txt in enumerate(lin):
        size = 120 if i == 0 else (100 if i == 1 and len(txt) < 16 else 54)
        if i < 2:
            size = min(size, int(2000 / max(1, len(txt))))
        fc_, bc_ = (YEL, NAVY) if i > 0 else (NAVY, YEL)
        pf.append(f"drawtext=fontfile={FONT}:text='{esc(txt)}':fontsize={size}:fontcolor={fc_}:box=1:boxcolor={bc_}:boxborderw=22:x=(w-text_w)/2:y={y}")
        y += size + 58
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{ts:.2f}", "-i", crudo, "-frames:v", "1", "-vf",
                    "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,unsharp=5:5:0.9,eq=brightness=-0.06:contrast=1.06:saturation=1.12," + ",".join(pf),
                    "-q:v", "2", f"{out}/portada.jpg"], check=True)
    print(f"Listo: {total:.1f} s, {len(keep)} tramos")


if __name__ == "__main__":
    main(*sys.argv[1:5])
