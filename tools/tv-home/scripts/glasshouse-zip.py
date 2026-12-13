"""Paquete web reproducible. No incluye el manifiesto, servicio ni instalador IPK."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
dist = root / "dist-glasshouse"
entry = dist / "index.html"
page = entry.read_text(encoding="utf-8")
page = page.replace("<title>Home de Nico</title>", "<title>Asistenta Home · Custom 1</title>")
page = page.replace('<div id="root"></div>', '''<div id="root">
      <p style="font:30px system-ui;color:white;background:#111;padding:32px;text-align:center">
        Asistenta Home · Si no arranca, elige Glasshouse Minimal en el panel Home.
      </p>
    </div>''')
if "Glasshouse Minimal" not in page or 'src="./assets/' not in page or 'href="./assets/' not in page:
    raise ValueError("No se reconoce la entrada con recursos relativos")
entry.write_text(page, encoding="utf-8", newline="\n")

files = [entry, dist / "icons/netflix.png", dist / "icons/settings.png"]
files += sorted((dist / "assets").iterdir())
for file in files:
    if file.is_symlink() or file.suffix not in {".html", ".js", ".css", ".woff2", ".png"}:
        raise ValueError(f"Recurso no esperado: {file.name}")
    if file.suffix == ".js":
        js = file.read_text(encoding="utf-8")
        for marker in ("luna://", "PalmServiceBridge", "luna-send", "addRepository", "/api/home/", "home-kit.js"):
            if marker in js:
                raise ValueError(f"El ZIP no debe contener {marker}")

out = root / "Asistenta-Home-Custom-1.zip"
with ZipFile(out, "w") as archive:
    for file in files:
        name = file.relative_to(dist).as_posix()
        archive.writestr(ZipInfo(name), file.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
with ZipFile(out) as archive:
    if archive.testzip() is not None or any(archive.read(f.relative_to(dist).as_posix()) != f.read_bytes() for f in files):
        raise ValueError("No se pudo verificar el ZIP")
print(sha256(out.read_bytes()).hexdigest(), out.name, out.stat().st_size, "bytes")
