"""Pasa la voz del video a texto con Whisper (gratis, corre en GitHub). Uso: python reels/transcribir.py crudo.mp4 palabras.json"""
import json, subprocess, sys
import numpy as np
from faster_whisper import WhisperModel

crudo, salida = sys.argv[1], sys.argv[2]
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", crudo, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], capture_output=True).stdout
audio = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
palabras = []
if len(audio) > 16000:
    m = WhisperModel("medium", device="cpu", compute_type="int8")
    segs, _ = m.transcribe(audio, language="es", word_timestamps=True, vad_filter=True,
                           initial_prompt="Negobazar, pedidos.negobazar.com.ar, negobazar.com.ar, White 2075, Parque Avellaneda, mayorista, bazar, showroom.")
    for s in segs:
        for w in s.words or []:
            palabras.append({"w": w.word.strip(), "s": round(w.start, 2), "e": round(w.end, 2)})
# Correcciones de palabras que Whisper suele escribir mal
fix = {"negobasar": "Negobazar", "nego bazar": "Negobazar", "negobazar": "Negobazar"}
for p in palabras:
    p["w"] = fix.get(p["w"].lower().strip(".,"), p["w"])
json.dump(palabras, open(salida, "w", encoding="utf-8"), ensure_ascii=False)
print(" ".join(p["w"] for p in palabras)[:3000] or "(sin voz)")
