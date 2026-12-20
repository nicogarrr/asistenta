#!/usr/bin/env python3
# Adaptado por Asistenta: RPC, selección ADB, validación y errores.
"""Puente Stardive-Windows: asistenta (cerebro) -> iPhone (iCTRL) / Android (ADB).

Corre en el PC Windows de Nico (solo biblioteca estándar de Python 3.10+;
también corre en Linux/macOS para probar). asistenta le habla por HTTP local
con token; el puente traduce a cada plataforma:

- iPhone: runner iCTRL (vendor/iCTRL) ya instalado y emparejado, vía su
  cliente de referencia `vendor/iCTRL/Scripts/ictrl_rpc.py` (stdlib, cifrado
  X25519+HMAC). El puente NO reimplementa ese cifrado.
- Android: ADB (platform-tools) por USB o Wi-Fi (depuración inalámbrica):
  `uiautomator dump`, `screencap`, `input tap/swipe/text/keyevent`, `monkey`
  / `am start`. Sin APK propio ni root.

Seguridad: escucha en 127.0.0.1 por defecto, exige `Authorization: Bearer
<STARDIVE_BRIDGE_TOKEN>` en todo, y las acciones que mueven el teléfono
exigen además la cabecera `X-Stardive-Confirmado: 1`, que asistenta solo
manda tras la aprobación de su Gate. Nunca exponer a internet: si asistenta
corre en otro equipo, usa Tailscale y enlaza a esa IP explícitamente.

Protocolo (POST /rpc, JSON):
  {"plataforma": "iphone"|"android", "accion": "estado|pantalla|leer|tocar|
   escribir|deslizar|abrir|inicio|atras", "x":..,"y":..,"x2":..,"y2":..,
   "texto":..,"app":..,"etiqueta":..}
Respuesta: {"ok": true, "texto": "...", "imagen_png_base64": "..."?,
            "entrega": "hecho|no-enviado|desconocido", "lectura_disponible": bool?,
            "lectura_incompleta": bool?}
Coordenadas: iPhone en puntos (como iCTRL); Android en píxeles (como ADB).
«leer» devuelve una línea por elemento con su centro, listo para tocar.
«localizar» (solo iPhone): nombre exacto + solicitud opaca. Nunca toca;
devuelve una propuesta en puntos o ninguna, sin imagen, texto ni entrega.
"""
from __future__ import annotations

import argparse
import hashlib
import shlex
import secrets
import struct
import threading
import base64
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MUTANTES = {"scroll_x", "tocar", "escribir", "deslizar", "abrir", "inicio", "atras"}
MAX_LEER = 12000


class Fallo(Exception):
    def __init__(self, mensaje: str, entrega: str = "no-enviado"):
        super().__init__(mensaje)
        self.entrega = entrega


def _run(cmd: list[str], timeout: float = 30) -> subprocess.CompletedProcess:
    try:
        env = {k: v for k, v in os.environ.items() if k not in ("STARDIVE_BRIDGE_TOKEN", "PA_MOVIL_PUENTE_TOKEN")}
        return subprocess.run(cmd, capture_output=True, timeout=timeout, env=env)
    except FileNotFoundError:
        raise Fallo(f"no encuentro «{cmd[0]}» en el PATH (revisa la instalación)")
    except subprocess.TimeoutExpired:
        raise Fallo(f"«{cmd[0]}» no respondió en {timeout}s", "desconocido")


# ---------------------------------------------------------------- Android ADB
class AndroidAdb:
    def __init__(self, adb: str = "adb", serial: str = ""):
        self.adb = adb
        self.serial = serial

    def _adb(self, *args: str, timeout: int = 30) -> bytes:
        if not self.serial:
            devices = _run([self.adb, "devices"], 8)
            ready = [row.split()[0] for row in devices.stdout.decode("utf-8", "replace").splitlines()
                     if len(row.split()) == 2 and row.split()[1] == "device"]
            if devices.returncode or len(ready) != 1:
                raise Fallo("Conecta y autoriza un Android o selecciona ANDROID_SERIAL.")
            self.serial = ready[0]
        r = _run([self.adb, "-s", self.serial, *args], timeout)
        if r.returncode != 0:
            raise Fallo("Error ADB. Comprueba conexión y autorización.", "desconocido")
        return r.stdout

    def estado(self) -> dict:
        modelo = self._adb("shell", "getprop", "ro.product.model").decode("utf-8", "replace").strip()
        return {"texto": f"Android conectado por ADB: {modelo or self.serial} ({self.serial})."}

    def pantalla(self) -> dict:
        png = self._adb("exec-out", "screencap", "-p", timeout=20)
        if not png.startswith(b"\x89PNG"):
            raise Fallo("screencap no devolvió un PNG", "desconocido")
        return {"texto": f"Pantalla Android ({len(png)} bytes).",
                "imagen_png_base64": base64.b64encode(png).decode()}

    def leer(self) -> dict:
        ruta = "/data/local/tmp/asistenta-" + secrets.token_hex(12) + ".xml"
        try:
            self._adb("shell", "uiautomator", "dump", ruta, timeout=18)
            xml = self._adb("exec-out", "cat", ruta, timeout=8).decode("utf-8", "replace")
        finally:
            self._adb("shell", "rm", "-f", ruta, timeout=4)
        lineas = []
        try:
            raiz = ET.fromstring(xml)
        except ET.ParseError:
            raise Fallo("el árbol de Android no se pudo leer", "desconocido")
        incompleta = False
        for nodo in raiz.iter("node"):
            if nodo.get("password") == "true":
                continue
            texto = (nodo.get("text") or nodo.get("content-desc") or "").strip()
            m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", nodo.get("bounds") or "")
            if not texto or not m:
                continue
            if len(lineas) >= 200:
                incompleta = True
                break
            incompleta |= len(texto) > 80 or len(texto.splitlines()) > 1
            x1, y1, x2, y2 = map(int, m.groups())
            marca = " [pulsable]" if nodo.get("clickable") == "true" else ""
            lineas.append(f"«{texto[:80]}» centro ({(x1+x2)//2}, {(y1+y2)//2}){marca}")
        texto = "\n".join(lineas)
        return {"texto": texto[:MAX_LEER] or "Sin elementos con texto en pantalla.",
                "lectura_disponible": bool(lineas),
                "lectura_incompleta": incompleta or len(texto) > MAX_LEER}

    def tocar(self, x, y, etiqueta=""):
        self._adb("shell", "input", "tap", str(int(x)), str(int(y)))
        return {"texto": f"Tocado en ({int(x)}, {int(y)}){f' «{etiqueta}»' if etiqueta else ''}."}

    def escribir(self, texto):
        # `input text` usa %s para espacios; el resto va citado por ADB shell.
        if not texto.isascii() or not texto.isprintable() or "%" in texto:
            raise Fallo("ADB solo admite texto ASCII imprimible sin %. Usa el teclado para el resto.")
        seguro = shlex.quote(texto.replace(" ", "%s"))
        self._adb("shell", "input", "text", seguro)
        return {"texto": "Escrito. Mira la pantalla para comprobarlo."}

    def deslizar(self, x, y, x2, y2):
        self._adb("shell", "input", "swipe", str(int(x)), str(int(y)),
                  str(int(x2)), str(int(y2)), "300")
        return {"texto": "Deslizado."}

    def abrir(self, app):
        if not re.fullmatch(r"[A-Za-z0-9_.]+", app or ""):
            raise Fallo("para abrir en Android hace falta el paquete, p. ej. com.whatsapp")
        result = self._adb("shell", "monkey", "-p", app, "-c",
                           "android.intent.category.LAUNCHER", "1", timeout=20)
        if b"Events injected: 1" not in result:
            raise Fallo("ADB no confirmó la apertura. Comprueba el paquete y la pantalla.", "desconocido")
        return {"texto": f"Abierta {app}."}

    def inicio(self):
        self._adb("shell", "input", "keyevent", "KEYCODE_HOME")
        return {"texto": "En la pantalla de inicio."}

    def atras(self):
        self._adb("shell", "input", "keyevent", "KEYCODE_BACK")
        return {"texto": "Atrás."}


# ---------------------------------------------------------------- iPhone iCTRL
_TEXTO_AX = re.compile(r'''(?:^|,\s*)(?:label|value):\s*(?:'([^']*)'|"([^"]*)"|([^,]*))''')
_CONTENIDO_SIN_MARCO = {"StaticText", "TextField", "TextView", "ActivityIndicator", "ProgressIndicator"}


def _texto_util_ax(tipo: str, descripcion: str) -> bool:
    # El nombre de la app o de su ventana es contexto, no evidencia de
    # la vista. Una etiqueta o un value vacío tampoco la acredita.
    if tipo in ("Application", "Window"):
        return False
    return any(campo and campo.strip()
               for marca in _TEXTO_AX.finditer(descripcion)
               for campo in marca.groups())


def _nombre_vision(texto: str) -> str:
    # No quitar tildes ni usar subcadenas: «Sí» y «Si» no son lo mismo.
    return unicodedata.normalize("NFC", " ".join(texto.split())).casefold()


def _exigir(condicion):
    if not condicion:
        raise Fallo("No hay una coincidencia visual única y estable.")


def _geometria(info: dict) -> tuple:
    sistema = info.get("system")
    _exigir(isinstance(sistema, dict) and sistema.get("screen_locked") is False)
    app, equipo = sistema.get("foreground_app"), info.get("device_id")
    _exigir(isinstance(app, str) and app.strip() and app.lower() != "com.apple.springboard")
    _exigir(isinstance(equipo, str) and equipo.strip())
    ancho, alto, escala = (info.get(k) for k in ("point_width", "point_height", "scale"))
    _exigir(all(type(n) in (int, float) and 0 < n <= 65535 and n == int(n)
                for n in (ancho, alto, escala)))
    _exigir(info.get("pixel_width") == ancho * escala and info.get("pixel_height") == alto * escala)
    return equipo, app, int(ancho), int(alto), escala


def _vista_vision(ax: dict, app: str, ancho: int, alto: int) -> bytes:
    arbol, teclado = ax.get("source"), ax.get("keyboard")
    _exigir(ax.get("bundle_id") == app and ax.get("source_channel") == "ax"
            and ax.get("truncated") is False and isinstance(arbol, str) and arbol)
    _exigir(isinstance(teclado, dict) and teclado.get("visible") is False)
    _exigir(not re.search(r"SecureTextField|^\s*(?:Keyboard|Alert|Sheet|ActivityIndicator),",
                          arbol, re.MULTILINE))
    # El runner puede cachear pointSize. Cruzarlo con el marco de la app
    # en el árbol recién leído: un giro o una vista recortada invalida el punto.
    raiz = arbol.split("\n", 1)[0]
    marco = re.search(r"\{\{0,\s*0\},\s*\{(\d+),\s*(\d+)\}\}$", raiz)
    _exigir(raiz.startswith("Application,") and marco
            and tuple(map(int, marco.groups())) == (ancho, alto))
    return hashlib.sha256(json.dumps(arbol).encode()).digest()


def _punto_vision(ocr: dict, nombre: str, ancho: int, alto: int) -> tuple:
    items, capas = ocr.get("items"), ocr.get("overlay_text", [])
    _exigir(isinstance(items, list) and 0 < len(items) <= 500
            and type(ocr.get("count")) is int and ocr["count"] == len(items))
    _exigir(isinstance(capas, list) and all(isinstance(s, str) and nombre not in _nombre_vision(s)
                                            for s in capas))
    candidatos = []
    for item in items:
        _exigir(isinstance(item, dict) and isinstance(item.get("label"), str))
        etiqueta = _nombre_vision(item["label"])
        _exigir(not re.fullmatch(r"(?:cargando|loading)[ .…]*", etiqueta))
        if etiqueta == nombre:
            candidatos.append(item)
    # No elegir «el de más confianza» si aparece dos veces.
    _exigir(len(candidatos) == 1)
    item = candidatos[0]
    confianza = item.get("confidence")
    _exigir(item.get("element_type") == "OCRText" and item.get("source") == "ocr"
            and item.get("exists") is True and item.get("is_text_input") is False
            and item.get("visible", True) is True and not item.get("hidden")
            and not item.get("occluded") and not item.get("clipped")
            and type(confianza) in (int, float) and 0.8 <= confianza <= 1)
    # Vision ya expresa las cajas y centros en PUNTOS redondeados por separado.
    # No dividir por la escala del panel ni extrapolar desde el borde.
    caja = [item.get(k) for k in ("x", "y", "width", "height", "center_x", "center_y")]
    _exigir(all(type(n) in (int, float) and 0 < n <= 65535 and n == int(n) for n in caja))
    x, y, w, h, cx, cy = map(int, caja)
    _exigir(x + w < ancho and y + h < alto and x < cx < x + w and y < cy < y + h
            and abs(cx - x - w / 2) <= 1 and abs(cy - y - h / 2) <= 1)
    # Comparar también el entorno. Ni las etiquetas ni las huellas salen del puente.
    huella = hashlib.sha256(json.dumps([items, capas], sort_keys=True).encode()).digest()
    return cx, cy, huella


class IphoneIctrl:
    """Delega en el cliente de referencia de iCTRL (cifrado y pairing suyos)."""

    def __init__(self, host: str, cliente: str):
        self.host = host  # ip:8200 del iPhone con Remote Access, o 127.0.0.1:8200 vía USB
        self.cliente = cliente

    def _call(self, metodo: str, params: dict | None = None, *, timeout: float = 40) -> dict:
        cmd = [sys.executable, "-X", "utf8", self.cliente, "--host", self.host, "call", metodo]
        if params is not None:
            cmd.append(json.dumps(params))
        r = _run(cmd, timeout=timeout)
        salida = r.stdout.decode("utf-8", "replace").strip()
        entrega = "desconocido" if metodo in {"tap", "type", "drag", "launch_app", "home"} else "no-enviado"
        if r.returncode:
            err = (r.stderr or b"").decode("utf-8", "replace").lower()
            pista = ""
            if "connection reset" in err:
                pista = " (conexión reiniciada: comprueba UDID hardware y runner activo)"
            elif "refused" in err:
                pista = " (puerto cerrado: abre el runner iCTRL)"
            elif "timed out" in err:
                pista = " (tiempo agotado)"
            elif "not paired" in err or "pair" in err:
                pista = " (empareja primero con emparejar-iphone.ps1)"
            raise Fallo(f"iCTRL {metodo}: revisa conexión y emparejamiento.{pista}", entrega)
        try:
            out = json.loads(salida)
        except ValueError:
            raise Fallo("Respuesta iCTRL ilegible.", entrega)
        if not isinstance(out, dict) or out.get("error") or not isinstance(out.get("result"), dict):
            raise Fallo(f"iCTRL {metodo}: error RPC o respuesta incompleta.", entrega)
        return out["result"]

    @staticmethod
    def _texto(resultado: object, defecto: str) -> str:
        if isinstance(resultado, str):
            return resultado[:MAX_LEER] or defecto
        if isinstance(resultado, dict):
            for clave in ("text", "summary", "hint", "message"):
                if isinstance(resultado.get(clave), str) and resultado[clave]:
                    return resultado[clave][:MAX_LEER]
            return json.dumps(resultado, ensure_ascii=False)[:MAX_LEER]
        return defecto

    def estado(self):
        r = self._call("device_info")
        return {"texto": "iPhone conectado por iCTRL: " + self._texto(r, "ok")[:500]}

    def localizar(self, nombre: str) -> dict:
        """Dos observaciones, sin bucle de reintentos, dentro del cerrojo del RPC."""
        limite = time.monotonic() + 10

        def observar(metodo: str, params: dict | None = None):
            restante = limite - time.monotonic()
            _exigir(restante > 0)
            datos = self._call(metodo, params, timeout=restante)
            _exigir(time.monotonic() < limite and datos.get("coordinate_space") == "points")
            _exigir(not any(datos.get(k) for k in (
                "system_alert", "blocked_by", "promo_popup", "overlay_suspected", "stacked_layers",
                "login_wall", "loading", "viewport_warning", "truncated", "crop", "cropped", "region")))
            return datos

        inicial = _geometria(observar("device_info"))
        _, app, ancho, alto, _ = inicial

        def muestra():
            vista = _vista_vision(observar("page_source", {"visible_only": True}), app, ancho, alto)
            ocr = observar("screen_text")
            _exigir(ocr.get("bundle_id", app) == app)
            return vista, _punto_vision(ocr, nombre, ancho, alto)

        primera = muestra()
        _exigir(muestra() == primera and _geometria(observar("device_info")) == inicial)
        _, (x, y, _) = primera
        return {"x": x, "y": y, "ancho": ancho, "alto": alto, "unidad": "puntos"}

    def pantalla(self):
        r = self._call("screenshot", {"format": "png", "scale": 1})
        data = r.get("data", "")
        if not data.startswith("iVBORw0KGgo") or r.get("scale") != 1:
            raise Fallo("Captura iCTRL sin PNG a escala 1.")
        return {"texto": "Pantalla del iPhone (1 píxel por punto).", "imagen_png_base64": data}

    def leer(self):
        resultado = self._call("page_source", {"visible_only": True})
        source = resultado.get("source", "")
        incompleta = any(resultado.get(k) for k in ("truncated", "loading", "viewport_warning",
                                                      "overlay_suspected", "system_alert", "blocked_by"))
        num = r"(-?\d+(?:\.\d+)?)"
        frame = re.compile(r"\{\{" + num + r",\s*" + num + r"\},\s*\{" + num + r",\s*" + num + r"\}\}$")
        lines = []
        longitud = 0
        disponible = False
        for line in source.splitlines():
            if "SecureTextField" in line:
                continue
            match = frame.search(line)
            original = (line[:match.start()] if match else line).strip()
            descripcion = original[:160]
            tipo = descripcion.partition(",")[0].strip()
            if match:
                x, y, w, h = map(float, match.groups())
                cx, cy = x + w / 2, y + h / 2
                if not (w > 0 and h > 0 and 0 <= cx <= 65535 and 0 <= cy <= 65535):
                    continue
                util = not disponible and _texto_util_ax(tipo, descripcion)
                salida = f"{descripcion} centro ({cx:g}, {cy:g})"
            elif tipo in _CONTENIDO_SIN_MARCO and "{{" not in descripcion and _texto_util_ax(tipo, descripcion):
                # La vista ya se pidió visible_only: sirve para leer, pero
                # no se inventa una coordenada para un futuro gesto.
                util = True
                salida = f"{descripcion} (sin coordenadas)"
            else:
                continue
            incompleta |= len(original) > len(descripcion)
            longitud += len(salida) + bool(lines)
            lines.append(salida)
            if longitud > MAX_LEER:
                break  # un control que no se muestra completo no cuenta
            disponible |= util
        if not disponible:
            ocr = []
            if "SecureTextField" not in source:
                # Vision es una lectura de respaldo, nunca una segunda
                # acción. No se activa si el árbol contiene un campo seguro.
                try:
                    resultado_ocr = self._call("screen_text")
                    items = resultado_ocr.get("items", [])
                    incompleta |= any(resultado_ocr.get(k) for k in ("truncated", "blocked_by", "system_alert"))
                    if isinstance(items, list):
                        incompleta |= len(items) > 200 or resultado_ocr.get("count", len(items)) != len(items)
                except Fallo:
                    items = []
                for item in items[:200] if isinstance(items, list) else ():
                    if not isinstance(item, dict):
                        continue
                    x, y = item.get("center_x"), item.get("center_y")
                    label = item.get("label")
                    if (type(x) in (int, float) and type(y) in (int, float) and
                            0 <= x <= 65535 and 0 <= y <= 65535 and
                            isinstance(label, str) and label.strip()):
                        incompleta |= len(label.strip()) > 100 or len(label.strip().splitlines()) > 1
                        ocr.append(f"«{label.strip()[:100]}» centro ({x:g}, {y:g})")
            if ocr:
                lines = ["OCR local del iPhone. Comprueba la posición antes de tocar.", *ocr]
                disponible = True
        texto = "\n".join(lines)
        return {"texto": texto[:MAX_LEER] if disponible else "Sin elementos. Prueba pantalla.",
                "lectura_disponible": disponible,
                "lectura_incompleta": incompleta or len(texto) > MAX_LEER}

    def tocar(self, x, y, etiqueta=""):
        self._call("tap", {"x": float(x), "y": float(y)})
        return {"texto": f"Tocado en ({x}, {y}){f' «{etiqueta}»' if etiqueta else ''}."}

    def escribir(self, texto):
        self._call("type", {"text": texto})
        return {"texto": "Escrito. Mira la pantalla para comprobarlo."}

    def deslizar(self, x, y, x2, y2):
        self._call("drag", {"from_x": float(x), "from_y": float(y),
                             "to_x": float(x2), "to_y": float(y2)})
        return {"texto": "Deslizado."}

    def abrir(self, app):
        if not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+", app):
            apps = self._call("resolve_app", {"text": app}).get("apps", [])
            ids = {a["bundle_id"] for a in apps if a.get("name", "").casefold() == app.casefold() and a.get("bundle_id")}
            if len(ids) != 1:
                raise Fallo("App ambigua o desconocida. Indica el bundle id.")
            app = ids.pop()
        self._call("launch_app", {"bundle_id": app})
        return {"texto": f"Abierta {app}."}

    def inicio(self):
        self._call("home")
        return {"texto": "En la pantalla de inicio."}

    def atras(self):
        raise Fallo("iOS no tiene botón atrás del sistema; desliza desde el borde izquierdo")


def _png_chunk(tipo: bytes, datos: bytes) -> bytes:
    return struct.pack(">I", len(datos)) + tipo + datos + struct.pack(">I", zlib.crc32(tipo + datos) & 0xFFFFFFFF)


def _png_1x1_base64() -> str:
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00\x00\x00\x00")
    png = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")
    return base64.b64encode(png).decode("ascii")


_MOCK_PNG_BASE64 = _png_1x1_base64()


class Mock:
    """Para probar el puente y asistenta sin teléfono (--mock)."""
    def estado(self): return {"texto": "Mock conectado."}
    def pantalla(self): return {"texto": "Pantalla mock (1x1 PNG).", "imagen_png_base64": _MOCK_PNG_BASE64}
    def leer(self): return {"texto": "«Aceptar» centro (100, 200) [pulsable]", "lectura_disponible": True}
    def tocar(self, x, y, etiqueta=""): return {"texto": f"Tocado mock ({x}, {y})."}
    def escribir(self, texto): return {"texto": "Escrito mock."}
    def deslizar(self, *a): return {"texto": "Deslizado mock."}
    def abrir(self, app): return {"texto": f"Abierta mock {app}."}
    def inicio(self): return {"texto": "Inicio mock."}
    def atras(self): return {"texto": "Atrás mock."}


def _backend_para(backends: dict, plataforma: object):
    backend = backends.get(plataforma) if isinstance(plataforma, str) else None
    if backend is None:
        raise Fallo(f"plataforma no configurada en el puente: {plataforma!r} "
                    "(iphone|android; revisa los argumentos al arrancar)")
    return backend


def despachar(backends: dict, peticion: dict) -> dict:
    accion = peticion.get("accion")
    if accion == "scroll_x":
        backend = _backend_para(backends, peticion.get("plataforma"))
        if peticion.get("plataforma") != "iphone" or not isinstance(backend, IphoneIctrl):
            raise Fallo("Este desplazamiento requiere iCTRL.")
        info = backend._call("device_info", timeout=4)
        if info.get("system", {}).get("screen_locked") is not False:
            raise Fallo("El iPhone está bloqueado o no pude verificar el bloqueo.")
        w, h = info.get("point_width"), info.get("point_height")
        if not all(type(n) in (float, int) and 100 <= n <= 4096 for n in (w, h)):
            raise Fallo("No pude comprobar las dimensiones del iPhone.")
        # El contenido cambia al desplazar. Verificar la app, no el hash del feed.
        view = backend._call("page_source", {"visible_only": True}, timeout=5)
        if view.get("bundle_id") != "com.atebits.Tweetie2":
            raise Fallo("X ya no está en primer plano.")
        if any(view.get(k) for k in ("system_alert", "blocked_by", "overlay_suspected", "login_wall")):
            raise Fallo("Hay una ventana superpuesta en X.")
        return backend.deslizar(round(w * .5), round(h * .74), round(w * .5), round(h * .29))
    if accion == "localizar":
        backend = _backend_para(backends, peticion.get("plataforma"))
        nombre, solicitud = peticion.get("nombre"), peticion.get("solicitud")
        _exigir(set(peticion) == {"plataforma", "accion", "nombre", "solicitud"}
                and peticion["plataforma"] == "iphone" and isinstance(backend, IphoneIctrl)
                and isinstance(solicitud, str) and re.fullmatch(r"[a-f0-9]{32}", solicitud)
                and isinstance(nombre, str) and 0 < len(nombre) <= 80 and nombre.isprintable()
                and any(c.isalpha() for c in nombre))
        try:
            propuesta = backend.localizar(_nombre_vision(nombre))
        except Fallo:
            propuesta = None
        return {"solicitud": solicitud, "propuesta": propuesta}
    if accion in ("tocar", "deslizar"):
        for key in (("x", "y") if accion == "tocar" else ("x", "y", "x2", "y2")):
            value = peticion.get(key)
            if type(value) not in (int, float) or not 0 <= value <= 65535:
                raise Fallo("Coordenadas inválidas.")
    backend = _backend_para(backends, peticion.get("plataforma"))
    if accion in ("estado", "pantalla", "leer", "inicio", "atras"):
        return getattr(backend, accion)()
    if accion == "tocar":
        return backend.tocar(peticion["x"], peticion["y"], peticion.get("etiqueta", ""))
    if accion == "escribir":
        if not peticion.get("texto"):
            raise Fallo("falta el texto que escribir")
        return backend.escribir(peticion["texto"])
    if accion == "deslizar":
        return backend.deslizar(peticion["x"], peticion["y"], peticion["x2"], peticion["y2"])
    if accion == "abrir":
        if not peticion.get("app"):
            raise Fallo("falta la app que abrir")
        return backend.abrir(peticion["app"])
    raise Fallo(f"acción desconocida: {accion!r}")


def _recurso_serial(backend: object) -> str | int:
    # Los adaptadores reales de un mismo transporte pueden compartir el
    # servidor ADB o la caché iCTRL, aunque sean instancias distintas.
    if isinstance(backend, AndroidAdb):
        return "adb"
    if isinstance(backend, IphoneIctrl):
        return "ictrl"
    return id(backend)


def crear_handler(backends: dict, token: str):
    # El CLI crea como máximo un adaptador ADB y uno iCTRL. Cada recurso
    # conserva su cerrojo exclusivo, incluso durante lecturas de varios
    # comandos. Las rutas aliadas comparten cerrojo. No se encolan RPC.
    backends = {nombre: backends[nombre] for nombre in ("iphone", "android")
                if backends.get(nombre) is not None}
    cerrojos = {_recurso_serial(backend): threading.Lock() for backend in backends.values()}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):  # sin ruido; nunca registrar el token
            pass

        def _json(self, codigo: int, cuerpo: dict):
            datos = json.dumps(cuerpo, ensure_ascii=False).encode()
            self.send_response(codigo)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(datos)))
            self.end_headers()
            self.wfile.write(datos)

        def do_GET(self):
            if self.path != "/health":
                return self._json(404, {"ok": False, "texto": "solo GET /health o POST /rpc"})
            if not token or self.headers.get("Authorization") != f"Bearer {token}":
                return self._json(401, {"ok": False, "texto": "token del puente incorrecto"})
            return self._json(200, {
                "ok": True,
                "backends": sorted(backends.keys()),
                "ocupado": {nombre: cerrojos[_recurso_serial(b)].locked() for nombre, b in backends.items()},
            })

        def do_POST(self):
            if self.path != "/rpc":
                return self._json(404, {"ok": False, "texto": "solo POST /rpc"})
            if not token or self.headers.get("Authorization") != f"Bearer {token}":
                return self._json(401, {"ok": False, "texto": "token del puente incorrecto"})
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 65536:
                    raise ValueError()
                peticion = json.loads(self.rfile.read(size))
                if not isinstance(peticion, dict) or not isinstance(peticion.get("accion"), str):
                    raise ValueError()
            except Exception:
                return self._json(400, {"ok": False, "texto": "JSON inválido"})
            if peticion.get("accion") in MUTANTES and \
                    self.headers.get("X-Stardive-Confirmado") != "1":
                return self._json(403, {"ok": False, "entrega": "no-enviado",
                                        "texto": "acción que mueve el teléfono sin "
                                                 "confirmación de la Gate de asistenta"})
            try:
                plataforma = peticion.get("plataforma")
                busy = cerrojos[_recurso_serial(_backend_para(backends, plataforma))]
                if not busy.acquire(blocking=False):
                    raise Fallo(f"Puente ocupado en {plataforma}. No se envió esta acción; "
                                "espera a que termine el otro RPC y vuelve a leer la pantalla.")
                try:
                    resultado = despachar(backends, peticion)
                finally:
                    busy.release()
                if peticion["accion"] == "localizar":
                    return self._json(200, {"ok": True, **resultado})
                self._json(200, {"ok": True, "entrega": "hecho", **resultado})
            except Fallo as e:
                self._json(200, {"ok": False, "entrega": e.entrega, "texto": str(e)})
            except KeyError as e:
                self._json(400, {"ok": False, "entrega": "no-enviado",
                                 "texto": f"falta el campo {e}"})
            except Exception as e:  # nunca tumbar el puente por una petición
                self._json(200, {"ok": False, "entrega": "desconocido", "texto": str(e)[:400]})
    return Handler


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--host", default="127.0.0.1",
                    help="dónde escuchar (defecto solo este PC; Tailscale si hace falta)")
    ap.add_argument("--puerto", type=int, default=8790)
    ap.add_argument("--iphone", default=os.environ.get("STARDIVE_IPHONE", ""),
                    help="ip:8200 del iPhone con iCTRL (Remote Access) o 127.0.0.1:8200 por USB")
    ap.add_argument("--ictrl-cliente", default=str(
        Path(__file__).resolve().parent.parent / "vendor" / "iCTRL" / "Scripts" / "ictrl_rpc.py"))
    ap.add_argument("--android", action="store_true", help="activar backend Android por ADB")
    ap.add_argument("--adb", default=os.environ.get("ADB", "adb"))
    ap.add_argument("--android-serial", default=os.environ.get("ANDROID_SERIAL", ""))
    ap.add_argument("--mock", action="store_true", help="backends falsos para probar sin teléfono")
    args = ap.parse_args()
    if sys.platform == "win32" and args.adb == "adb":
        local = Path(os.environ["LOCALAPPDATA"]) / "Asistenta/platform-tools-mobile/platform-tools/adb.exe"
        if local.is_file():
            args.adb = str(local)

    token = (os.environ.get("PA_MOVIL_PUENTE_TOKEN") or os.environ.get("STARDIVE_BRIDGE_TOKEN", "")).strip()
    if not token:
        print("Falta STARDIVE_BRIDGE_TOKEN (invéntalo tú, largo; el mismo en asistenta).",
              file=sys.stderr)
        return 2
    backends: dict = {}
    if args.mock:
        backends = {"iphone": Mock(), "android": Mock()}
    else:
        if args.iphone:
            backends["iphone"] = IphoneIctrl(args.iphone, args.ictrl_cliente)
        if args.android:
            backends["android"] = AndroidAdb(args.adb, args.android_serial)
    if not backends:
        print("Nada que puentear: pasa --iphone ip:8200 y/o --android (o --mock).",
              file=sys.stderr)
        return 2
    servidor = ThreadingHTTPServer((args.host, args.puerto), crear_handler(backends, token))
    print(f"Puente Stardive en http://{args.host}:{servidor.server_port} "
          f"({', '.join(backends)}). Ctrl+C para parar.", flush=True)
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
