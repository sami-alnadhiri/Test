import sys
import json


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


try:
    from nudenet import NudeDetector
    detector = NudeDetector()
except Exception as e:
    out({"error": str(e)})
    sys.exit(1)

EXPOSED = {
    "FEMALE_GENITALIA_EXPOSED",
    "MALE_GENITALIA_EXPOSED",
    "FEMALE_BREAST_EXPOSED",
    "BUTTOCKS_EXPOSED",
    "ANUS_EXPOSED",
}
try:
    threshold = float(sys.argv[1]) if len(sys.argv) > 1 else 0.35
except ValueError:
    threshold = 0.35

out({"ready": True})
for line in sys.stdin:
    path = line.strip()
    if not path:
        continue
    try:
        found = detector.detect(path)
        hits = [
            [d["class"], round(float(d["score"]), 2)]
            for d in found
            if d["class"] in EXPOSED and float(d["score"]) >= threshold
        ]
        out({"path": path, "hits": hits})
    except Exception as e:
        out({"path": path, "error": str(e)})