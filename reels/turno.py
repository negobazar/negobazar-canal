"""
Toma el próximo video sin publicar de la carpeta del Drive "1 - Subí acá los videos", lo edita y deja todo en out/.

Uso: python reels/turno.py hechos_reels.txt out
Subcarpetas: "MAYORISTA - negobazar.com.ar" y "MINORISTA - pedidos.negobazar.com.ar" definen el público.
Si el nombre del archivo empieza con una palabra y un guion (ej. "CANAL - vajilla.mp4"), esa es la palabra para comentar.
"""
import json, os, re, subprocess, sys
import gdown

CARPETA = "https://drive.google.com/drive/folders/1busRNPQ8RGEuD8_qbw7N3LpJSYSvJv4C"
VIDEO = re.compile(r"\.(mp4|mov|m4v|webm|mkv|3gp)$", re.I)


def run(*a):
    print(">", " ".join(a), flush=True)
    subprocess.run([sys.executable, *a], check=True)


def main(hechos_f, out):
    hechos = set(open(hechos_f).read().split()) if os.path.exists(hechos_f) else set()
    archivos = gdown.download_folder(CARPETA, skip_download=True, quiet=True, remaining_ok=True) or []
    pendientes = [f for f in archivos if VIDEO.search(f.path) and f.id not in hechos]
    print(f"En la carpeta: {len(archivos)} archivos, {len(pendientes)} videos sin publicar")
    if not pendientes:
        open(os.environ.get("GITHUB_OUTPUT", "/dev/null"), "a").write("hay=no\n")
        return
    f = pendientes[0]
    nombre = os.path.basename(f.path)
    os.makedirs(out, exist_ok=True)
    gdown.download(id=f.id, output="crudo_original", quiet=True)
    # normalizo a mp4 (por si viene .mov) respetando la calidad original
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", "crudo_original", "-c:v", "libx264", "-preset", "fast", "-crf", "16",
                    "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "crudo.mp4"], check=True)
    # El público sale de la subcarpeta: "MAYORISTA - negobazar.com.ar" o "MINORISTA - pedidos.negobazar.com.ar"
    ruta = f.path.upper()
    publico = "minorista" if "MINORISTA" in ruta else "mayorista" if "MAYORISTA" in ruta else ""
    m = re.match(r"^\s*([A-Za-zÁÉÍÓÚÑáéíóúñ]+)\s*[-_]", nombre)
    forzada = m.group(1).upper() if m else {"mayorista": "MAYORISTA", "minorista": "CANAL"}.get(publico, "")
    run("reels/transcribir.py", "crudo.mp4", "palabras.json")
    run("reels/planear.py", "crudo.mp4", "palabras.json", f"{out}/plan.json", forzada, publico)
    run("reels/editar.py", "crudo.mp4", f"{out}/plan.json", "palabras.json", out)
    plan = json.load(open(f"{out}/plan.json", encoding="utf-8"))
    open(f"{out}/caption.txt", "w", encoding="utf-8").write(plan.get("caption", ""))
    json.dump({"id": f.id, "nombre": nombre}, open(f"{out}/origen.json", "w"), ensure_ascii=False)
    with open(os.environ.get("GITHUB_OUTPUT", "/dev/null"), "a") as g:
        g.write(f"hay=si\nid={f.id}\n")
    print("Listo:", nombre, "→", plan.get("publico"), plan.get("palabra"))


if __name__ == "__main__":
    main(*sys.argv[1:3])
