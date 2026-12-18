"""Contratos del puente, sin teléfonos y con HTTP solo en loopback."""
import base64
import json
import subprocess
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest.mock import patch

from puente import AndroidAdb, Fallo, IphoneIctrl, Mock, crear_handler, despachar


def ok(data):
    return subprocess.CompletedProcess([], 0, data, b"")


def respuesta(result):
    return ok(json.dumps({"result": result}).encode())


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.phone = IphoneIctrl("localhost:8200", "client.py")

    @patch("puente._run")
    def test_rpc(self, run):
        run.return_value = ok(b'{"result":{"source":"Button, label: A, {{2, 4}, {10, 20}}"}}')
        self.assertIn("centro (7, 14)", self.phone.leer()["texto"])
        run.return_value = ok(b'{"result":{"scale":1,"data":"iVBORw0KGgo="}}')
        self.assertEqual(self.phone.pantalla()["imagen_png_base64"], "iVBORw0KGgo=")
        self.assertEqual(json.loads(run.call_args.args[0][-1]), {"scale": 1, "format": "png"})
        self.phone.deslizar(1, 2, 3, 4)
        self.assertEqual(run.call_args.args[0][-2], "drag")
        self.phone.abrir("com.apple.Maps")
        self.assertEqual(json.loads(run.call_args.args[0][-1]), {"bundle_id": "com.apple.Maps"})

    @patch("puente._run")
    def test_rpc_error(self, run):
        for body in [b'{"error":{"code":-1}}', b'{}', b'not-json']:
            run.return_value = ok(body)
            with self.assertRaises(Fallo) as err:
                self.phone.tocar(10, 10)
            self.assertEqual(err.exception.entrega, "desconocido")

    @patch("puente._run")
    def test_android(self, run):
        run.return_value = ok(b"a\tdevice\nb\tdevice\n")
        with self.assertRaises(Fallo):
            AndroidAdb().inicio()
        android = AndroidAdb(serial="b")
        android.escribir("a b;test")
        self.assertEqual(run.call_args.args[0], ["adb", "-s", "b", "shell", "input", "text", "'a%sb;test'"])
        with self.assertRaises(Fallo):
            android.escribir("ñ")
        run.side_effect = [ok(b""), ok(b'<node text="A" bounds="[0,2][20,40]"/>'), ok(b"")]
        self.assertIn("(10, 21)", android.leer()["texto"])
        self.assertIn("rm", run.call_args.args[0])

    @patch("puente._run")
    def test_ocr(self, run):
        run.side_effect = [ok(b'{"result":{"source":""}}'),
                           ok(b'{"result":{"items":[{"label":"Mapa","center_x":7,"center_y":9}]}}')]
        self.assertIn("Mapa» centro (7, 9)", self.phone.leer()["texto"])
        self.assertEqual(run.call_args.args[0][-1], "screen_text")

    @patch("puente._run")
    def test_no_ocr_with_secure_field(self, run):
        run.return_value = ok(b'{"result":{"source":"SecureTextField, value: secret, {{0, 0}, {20, 20}}"}}')
        lectura = self.phone.leer()
        self.assertNotIn("secret", lectura["texto"])
        self.assertFalse(lectura["lectura_disponible"])
        self.assertEqual(run.call_count, 1)

    @patch("puente._run")
    def test_lectura_sin_controles_no_es_evidencia(self, run):
        run.side_effect = [ok(b'{"result":{"source":""}}'), ok(b'{"result":{"items":[]}}')]
        self.assertFalse(self.phone.leer()["lectura_disponible"])
        run.side_effect = [ok(b""), ok(b"<hierarchy/>"), ok(b"")]
        self.assertFalse(AndroidAdb(serial="a").leer()["lectura_disponible"])
        self.assertTrue(despachar({"iphone": Mock()}, dict(plataforma="iphone", accion="leer"))["lectura_disponible"])

    @patch("puente._run")
    def test_cabecera_de_app_y_contenedores_no_son_evidencia(self, run):
        origen = (
            "Application, label: 'Demo', {{0, 0}, {400, 800}}\n"
            "  Window, {{0, 0}, {400, 800}}\n"
            "    Other, {{0, 0}, {400, 800}}\n"
            "      Other, {{0, 0}, {400, 800}}"
        )
        run.side_effect = [respuesta({"source": origen}), respuesta({"items": []})]
        lectura = self.phone.leer()
        self.assertFalse(lectura["lectura_disponible"])
        self.assertEqual(lectura["texto"], "Sin elementos. Prueba pantalla.")
        self.assertEqual([llamada.args[0][-2 if i == 0 else -1] for i, llamada in enumerate(run.call_args_list)],
                         ["page_source", "screen_text"])

    @patch("puente._run")
    def test_texto_mas_alla_del_limite_no_se_da_por_leido(self, run):
        origen = (
            "Application, label: 'Demo', {{0, 0}, {400, 800}}\n" +
            "  Other, {{0, 0}, {400, 800}}\n" * 500 +
            "  Button, label: 'Texto que no cabe', {{2, 4}, {10, 20}}"
        )
        run.side_effect = [respuesta({"source": origen}), respuesta({"items": []})]
        lectura = self.phone.leer()
        self.assertFalse(lectura["lectura_disponible"])
        self.assertEqual(lectura["texto"], "Sin elementos. Prueba pantalla.")
        self.assertEqual(run.call_count, 2)

    @patch("puente._run")
    def test_texto_de_estado_sin_marco_sigue_siendo_lectura_no_coordenada(self, run):
        origen = (
            "Application, label: 'Demo', {{0, 0}, {400, 800}}\n"
            "  StaticText, label: 'Cargando…'\n"
            "  TextField, value: '0'"
        )
        run.return_value = respuesta({"source": origen})
        lectura = self.phone.leer()
        self.assertTrue(lectura["lectura_disponible"])
        self.assertIn("Cargando…", lectura["texto"])
        self.assertIn("value: '0'", lectura["texto"])
        sin_marco = [l for l in lectura["texto"].splitlines() if "Cargando" in l or "value: '0'" in l]
        self.assertEqual(len(sin_marco), 2)
        for linea in sin_marco:
            self.assertIn("sin coordenadas", linea)
            self.assertNotIn("centro", linea)
        self.assertNotIn("OCR", lectura["texto"])
        self.assertEqual(run.call_count, 1)

    @patch("puente._run")
    def test_cabecera_no_impide_recuperar_evidencia_ocr(self, run):
        origen = "Application, label: 'Demo', {{0, 0}, {400, 800}}"
        run.side_effect = [
            respuesta({"source": origen}),
            respuesta({"items": [{"label": " Estado de prueba ", "center_x": 20, "center_y": 80}]}),
        ]
        lectura = self.phone.leer()
        self.assertTrue(lectura["lectura_disponible"])
        self.assertIn("«Estado de prueba» centro (20, 80)", lectura["texto"])
        self.assertIn("OCR local", lectura["texto"])
        self.assertEqual(run.call_count, 2)

    @patch("puente._run")
    def test_marcadores_vacios_no_son_evidencia(self, run):
        origen = "Button, label: '', value: '  ', {{2, 4}, {10, 20}}"
        run.side_effect = [respuesta({"source": origen}), respuesta({"items": []})]
        lectura = self.phone.leer()
        self.assertFalse(lectura["lectura_disponible"])
        self.assertEqual(run.call_count, 2)

    @patch("puente._run")
    def test_cabecera_no_certifica_campo_seguro_ni_activa_ocr(self, run):
        origen = (
            "Application, label: 'Demo', {{0, 0}, {400, 800}}\n"
            "  Window, {{0, 0}, {400, 800}}\n"
            "    SecureTextField, value: 'texto-ficticio', {{2, 4}, {10, 20}}"
        )
        run.return_value = respuesta({"source": origen})
        lectura = self.phone.leer()
        self.assertFalse(lectura["lectura_disponible"])
        self.assertNotIn("texto-ficticio", lectura["texto"])
        self.assertEqual(run.call_count, 1)

    @patch("puente._run")
    def test_ocr_sin_texto_util_no_sustituye_al_arbol(self, run):
        items = [{"label": "  ", "center_x": 5, "center_y": 5}]
        run.side_effect = [respuesta({"source": ""}), respuesta({"items": items})]
        self.assertFalse(self.phone.leer()["lectura_disponible"])
        self.assertEqual(run.call_count, 2)

    @patch("puente._run")
    def test_informa_de_lecturas_incompletas_sin_ocultar_el_texto(self, run):
        cabecera = "Button, label: '144', {{2, 4}, {10, 20}}"
        for datos in [
                dict(source=cabecera, truncated=True),
                dict(source=cabecera, loading=True),
                dict(source=cabecera, viewport_warning="vista incompleta"),
                dict(source=cabecera + "\nStaticText, label: '" + "z" * 170 + "'"),
                dict(source=(cabecera + "\n") * 500)]:
            with self.subTest(campos=list(datos)):
                run.return_value = respuesta(datos)
                lectura = self.phone.leer()
                self.assertTrue(lectura["lectura_disponible"])
                self.assertTrue(lectura["lectura_incompleta"])
                self.assertIn("144", lectura["texto"])
        self.assertEqual(run.call_count, 5)

    @patch("puente._run")
    def test_marca_recortes_en_ocr_y_adb(self, run):
        item = {"label": "144" + "z" * 110, "center_x": 7, "center_y": 9}
        run.side_effect = [respuesta({"source": ""}), respuesta({"items": [item]})]
        ocr = self.phone.leer()
        self.assertIn("144", ocr["texto"])
        self.assertTrue(ocr["lectura_incompleta"])
        for etiqueta, n in [("144", 201), ("144" + "x" * 100, 1)]:
            nodo = f'<node text="{etiqueta}" bounds="[0,2][20,40]"/>'
            run.side_effect = [ok(b""), ok(("<hierarchy>" + nodo * n + "</hierarchy>").encode()), ok(b"")]
            lectura = AndroidAdb(serial="simulado").leer()
            self.assertTrue(lectura["lectura_disponible"])
            self.assertTrue(lectura["lectura_incompleta"])
            self.assertIn("144", lectura["texto"])

    @patch("puente._run")
    def test_launch_unconfirmed(self, run):
        run.return_value = ok(b"No activities found")
        with self.assertRaises(Fallo):
            AndroidAdb(serial="a").abrir("com.example.absent")

    def test_invalid(self):
        for x in [-1, float("nan"), True, "4"]:
            with self.assertRaises(Fallo):
                despachar({"iphone": self.phone}, dict(plataforma="iphone", accion="tocar", x=x, y=1))


@contextmanager
def servir(backends):
    server = ThreadingHTTPServer(("127.0.0.1", 0), crear_handler(backends, "token-de-prueba"))
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        thread.join(timeout=3)
        server.server_close()


def rpc(puerto, plataforma, accion="leer", *, token=True, confirmado=True, cuerpo=None):
    if cuerpo is None:
        cuerpo = json.dumps(dict(plataforma=plataforma, accion=accion, x=1, y=2))
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer token-de-prueba"
    if confirmado:
        headers["X-Stardive-Confirmado"] = "1"
    conexion = HTTPConnection("127.0.0.1", puerto, timeout=3)
    try:
        conexion.request("POST", "/rpc", cuerpo, headers)
        r = conexion.getresponse()
        return r.status, json.loads(r.read())
    finally:
        conexion.close()


class VisionLocalTest(unittest.TestCase):
    """Contrato de iCTRL simulado, sin llamar al cliente ni capturar el teléfono."""
    solicitud = dict(plataforma="iphone", accion="localizar", nombre="Estación", solicitud="a" * 32)

    def setUp(self):
        self.backends = {"iphone": IphoneIctrl("simulado", "ningun-cliente")}
        self.info = dict(coordinate_space="points", device_id="iphone-1",
                         point_width=390, point_height=844, scale=3, pixel_width=1170, pixel_height=2532,
                         system=dict(foreground_app="app.prueba", screen_locked=False))
        self.ax = dict(coordinate_space="points", source_channel="ax", bundle_id="app.prueba",
                       truncated=False, keyboard={"visible": False},
                       source="Application, label: Viajes, {{0, 0}, {390, 844}}\n"
                              "  Button, label: Atrás, {{8, 24}, {48, 36}}")
        self.item = dict(element_type="OCRText", source="ocr", confidence=0.93, exists=True,
                         is_text_input=False, label=" ESTACIO\u0301N ", x=150, y=302,
                         width=80, height=28, center_x=190, center_y=316)
        self.ocr = dict(coordinate_space="points", count=1, items=[self.item], overlay_text=["16:55"])
        self.serie = [self.info, self.ax, self.ocr, self.ax, self.ocr, self.info]

    def observar(self, serie):
        with patch("puente._run", side_effect=[respuesta(r) for r in serie]) as run:
            resultado = despachar(self.backends, self.solicitud)
        self.assertEqual(resultado["solicitud"], self.solicitud["solicitud"])
        metodos = [c.args[0][7] for c in run.call_args_list]
        self.assertEqual(metodos, ["device_info", "page_source", "screen_text",
                                   "page_source", "screen_text", "device_info"][:len(metodos)])
        for llamada in run.call_args_list:
            self.assertTrue(0 < llamada.kwargs["timeout"] <= 10)
            self.assertNotIn("Estación", " ".join(llamada.args[0]))
        return resultado["propuesta"], metodos

    def test_control_ausente_en_arbol_util_puntos_no_pixeles(self):
        with patch("puente._run", return_value=respuesta(self.ax)) as run:
            lectura = self.backends["iphone"].leer()
            self.assertIn("Atrás", lectura["texto"])
            self.assertNotIn("Estación", lectura["texto"])
            self.assertEqual(run.call_count, 1)
        for ancho, alto, escala in [(390, 844, 3), (844, 390, 2)]:
            with self.subTest(ancho=ancho, escala=escala):
                self.info.update(point_width=ancho, point_height=alto, scale=escala,
                                 pixel_width=ancho * escala, pixel_height=alto * escala)
                self.ax["source"] = self.ax["source"].replace("390, 844", f"{ancho}, {alto}")
                punto, metodos = self.observar(self.serie)
                self.assertEqual(len(metodos), 6)
                self.assertEqual(punto, dict(x=190, y=316, unidad="puntos", ancho=ancho, alto=alto))

    def test_no_proponer_texto_ambiguo_oculto_impreciso_o_recortado(self):
        variantes = [dict(label="Estacion"), dict(label="Estación Norte"), dict(hidden=True),
                     dict(clipped=True), dict(occluded=True),
                     dict(visible=False), dict(exists=False), dict(source="ax"), dict(is_text_input=True),
                     dict(confidence=0.79), dict(confidence=float("nan")), dict(center_x=True),
                     dict(center_y=316.5), dict(center_y=326), dict(height=0), dict(x=0, center_x=40),
                     dict(x=340, center_x=380), dict(y=820, center_y=834)]
        for cambio in variantes:
            with self.subTest(cambio=cambio):
                ocr = dict(self.ocr, items=[dict(self.item, **cambio)])
                self.assertIsNone(self.observar([self.info, self.ax, ocr])[0])
        for cambio in [dict(items=[self.item, dict(self.item, confidence=0.4)], count=2),
                       dict(items=[self.item, dict(self.item, label="Cargando…")], count=2),
                       dict(overlay_text=["Aviso: Estación"]), dict(count=2), dict(system_alert=True),
                       dict(coordinate_space="pixels"), dict(blocked_by="login"), dict(cropped=True)]:
            with self.subTest(cambio=cambio):
                self.assertIsNone(self.observar([self.info, self.ax, dict(self.ocr, **cambio)])[0])

    def test_ausencia_de_garantias_frena_antes_de_pedir_vision(self):
        for cambio in [dict(source=self.ax["source"] + "\n  SecureTextField, value: secreto"),
                       dict(source=self.ax["source"] + "\n  Keyboard, id: teclado"),
                       dict(source=self.ax["source"].replace("390, 844", "844, 390")),
                       dict(keyboard={"visible": True}), dict(keyboard={}), dict(truncated=True),
                       dict(loading=True), dict(overlay_suspected=True), dict(stacked_layers=2),
                       dict(login_wall=True), dict(bundle_id="otra.app")]:
            with self.subTest(cambio=cambio):
                punto, metodos = self.observar([self.info, dict(self.ax, **cambio)])
                self.assertIsNone(punto)
                self.assertNotIn("screen_text", metodos)

    def test_no_reutiliza_el_primer_punto_si_la_segunda_muestra_ya_no_vale(self):
        for indice, cambio in [
                (3, dict(source=self.ax["source"].replace("Atrás", "Salir"))),
                (3, dict(keyboard={"visible": True})), (4, dict(overlay_text=["aviso"])),
                (4, dict(items=[dict(self.item, x=151, center_x=191)])),
                (4, dict(items=[], count=0)), (5, dict(device_id="iphone-2")),
                (5, dict(system=dict(foreground_app="app.prueba", screen_locked=True))),
                (5, dict(system=dict(foreground_app="app.otra", screen_locked=False))),
                (5, dict(point_width=844, point_height=390, pixel_width=2532, pixel_height=1170)),
                (5, dict(scale=2, pixel_width=780, pixel_height=1688)), (5, dict(pixel_width=780))]:
            with self.subTest(cambio=cambio):
                serie = self.serie.copy()
                serie[indice] = dict(serie[indice], **cambio)
                self.assertIsNone(self.observar(serie)[0])
        with patch("puente._run", side_effect=[*map(respuesta, self.serie[:4]), ok(b"{}")]) as run:
            self.assertIsNone(despachar(self.backends, self.solicitud)["propuesta"])
            self.assertEqual(run.call_count, 5)
        with patch("puente.time.monotonic", side_effect=[0, 1, 11]):
            self.assertIsNone(self.observar([self.info])[0])

    @patch("puente._run")
    def test_sin_ordenes_mixtas_ni_reenvios(self, run):
        for cambio in [dict(x=1), dict(nombre=""), dict(nombre="123456"), dict(nombre="a\nb"),
                       dict(nombre="a" * 81), dict(plataforma="android"), dict(solicitud="")]:
            with self.subTest(cambio=cambio), self.assertRaises(Fallo):
                despachar(self.backends, dict(self.solicitud, **cambio))
        run.assert_not_called()

    @patch("puente._run")
    def test_rpc_autenticado_sin_cabecera_de_gesto_y_sin_texto_privado(self, run):
        run.side_effect = [respuesta(r) for r in self.serie]
        cuerpo = json.dumps(self.solicitud)
        with servir(self.backends) as puerto:
            self.assertEqual(rpc(puerto, "iphone", cuerpo=cuerpo, token=False)[0], 401)
            run.assert_not_called()
            estado, datos = rpc(puerto, "iphone", cuerpo=cuerpo, confirmado=False)
            self.assertEqual(estado, 200)
            self.assertEqual(datos, dict(ok=True, solicitud="a" * 32,
                                         propuesta=dict(x=190, y=316, unidad="puntos", ancho=390, alto=844)))
            self.assertEqual(rpc(puerto, "iphone", "tocar", confirmado=False)[0], 403)
        self.assertEqual(run.call_count, 6)


class BridgeConcurrenciaTest(unittest.TestCase):
    def assertOcupado(self, r):
        status, datos = r
        self.assertEqual(status, 200)
        self.assertFalse(datos["ok"])
        self.assertEqual(datos["entrega"], "no-enviado")
        self.assertIn("ocupado", datos["texto"])

    def test_android_y_iphone_no_comparten_cerrojo_ni_estado(self):
        for ocupado in ("iphone", "android"):
            with self.subTest(ocupado=ocupado):
                empezo = threading.Event()
                liberar = threading.Event()
                comandos = []
                android = AndroidAdb("adb-simulado")
                iphone = IphoneIctrl("127.0.0.1:8200", "cliente-simulado")
                otro = "android" if ocupado == "iphone" else "iphone"

                def proceso(cmd, timeout=30):
                    comandos.append(tuple(cmd))
                    ruta = "android" if cmd[0] == "adb-simulado" else "iphone"
                    gesto = "tap" in cmd
                    if gesto and ruta == ocupado:
                        empezo.set()
                        if not liberar.wait(3):
                            raise Fallo("Timeout de prueba", "desconocido")
                    if ruta == "android":
                        if cmd == ["adb-simulado", "devices"]:
                            return ok(b"android-simulado\tdevice\n")
                        if "cat" in cmd:
                            return ok(b'<node text="A" bounds="[0,2][20,40]"/>')
                        return ok(b"")
                    return ok(b'{"result":{"source":"Button, label: A, {{2, 4}, {10, 20}}"}}')

                with patch("puente._run", side_effect=proceso), servir(
                    {"iphone": iphone, "android": android}
                ) as puerto, ThreadPoolExecutor(1) as pool:
                    primero = pool.submit(rpc, puerto, ocupado, "tocar")
                    try:
                        self.assertTrue(empezo.wait(2))
                        self.assertOcupado(rpc(puerto, ocupado))
                        self.assertOcupado(rpc(puerto, ocupado, "tocar"))
                        self.assertTrue(rpc(puerto, otro)[1]["ok"])
                        self.assertTrue(rpc(puerto, otro, "tocar")[1]["ok"])
                        self.assertFalse(primero.done())
                    finally:
                        liberar.set()
                    self.assertTrue(primero.result(timeout=3)[1]["ok"])
                self.assertEqual(sum("tap" in cmd for cmd in comandos), 2)
                self.assertEqual(comandos.count(("adb-simulado", "devices")), 1)
                self.assertEqual(android.serial, "android-simulado")

    def test_dos_adaptadores_dan_dos_plazas_no_hacen_cola(self):
        libero = threading.Event()

        class Puerta(Mock):
            def __init__(self):
                self.entra = threading.Event()
                self.gestos = 0

            def tocar(self, *args):
                self.gestos += 1
                self.entra.set()
                if not libero.wait(3):
                    raise Fallo("Timeout de prueba", "desconocido")
                return super().tocar(*args)

        iphone, android = Puerta(), Puerta()
        with servir({"iphone": iphone, "android": android}) as puerto, ThreadPoolExecutor(2) as pool:
            a = pool.submit(rpc, puerto, "iphone", "tocar")
            b = pool.submit(rpc, puerto, "android", "tocar")
            try:
                self.assertTrue(iphone.entra.wait(2))
                self.assertTrue(android.entra.wait(2))
                self.assertOcupado(rpc(puerto, "iphone", "tocar"))
                self.assertOcupado(rpc(puerto, "android", "tocar"))
                self.assertEqual((iphone.gestos, android.gestos), (1, 1))
            finally:
                libero.set()
            self.assertTrue(a.result(timeout=3)[1]["ok"])
            self.assertTrue(b.result(timeout=3)[1]["ok"])
            self.assertTrue(rpc(puerto, "iphone")[1]["ok"])
            self.assertTrue(rpc(puerto, "android")[1]["ok"])
        self.assertEqual((iphone.gestos, android.gestos), (1, 1))

    def test_alias_al_mismo_adaptador_no_abre_dos_plazas_y_error_libera(self):
        empezo, liberar = threading.Event(), threading.Event()

        class Compartido(Mock):
            gestos = 0

            def tocar(self, *args):
                self.gestos += 1
                empezo.set()
                if not liberar.wait(3):
                    raise AssertionError("El test no liberó el gesto")
                raise Fallo("Resultado incierto simulado", "desconocido")

        backend = Compartido()
        with servir({"iphone": backend, "android": backend}) as puerto, ThreadPoolExecutor(1) as pool:
            primero = pool.submit(rpc, puerto, "iphone", "tocar")
            try:
                self.assertTrue(empezo.wait(2))
                self.assertOcupado(rpc(puerto, "android", "tocar"))
                self.assertOcupado(rpc(puerto, "android", "leer"))
            finally:
                liberar.set()
            self.assertEqual(primero.result(timeout=3)[1]["entrega"], "desconocido")
            self.assertTrue(rpc(puerto, "android")[1]["ok"])
        self.assertEqual(backend.gestos, 1)

    def test_adb_de_un_mismo_transporte_comparte_cerrojo_incluso_en_dos_instancias(self):
        empezo, liberar = threading.Event(), threading.Event()

        def simular(cmd, timeout=30):
            empezo.set()
            if not liberar.wait(3):
                raise AssertionError("El test no liberó el gesto")
            return ok(b"")

        # No es una combinación del CLI actual. Comprueba que importar o
        # componer dos adaptadores ADB tampoco abre el servidor compartido.
        backends = {"iphone": AndroidAdb("adb-simulado", "a"),
                    "android": AndroidAdb("adb-simulado", "b")}
        with patch("puente._run", side_effect=simular) as llamadas, servir(
            backends
        ) as puerto, ThreadPoolExecutor(1) as pool:
            primero = pool.submit(rpc, puerto, "iphone", "tocar")
            try:
                self.assertTrue(empezo.wait(2))
                self.assertOcupado(rpc(puerto, "android", "tocar"))
            finally:
                liberar.set()
            self.assertTrue(primero.result(timeout=3)[1]["ok"])
            self.assertEqual(llamadas.call_count, 1)

    def test_limites_y_autorizacion_antes_del_adaptador(self):
        class SinUso(Mock):
            def tocar(self, *args):
                self.fail_if_called()

            def leer(self):
                self.fail_if_called()

            @staticmethod
            def fail_if_called():
                raise AssertionError("No debería consumir un adaptador")

        backend = SinUso()
        with servir({"iphone": backend}) as puerto:
            self.assertEqual(rpc(puerto, "iphone", "tocar", token=False)[0], 401)
            self.assertEqual(rpc(puerto, "iphone", "tocar", confirmado=False)[0], 403)
            self.assertEqual(rpc(puerto, "iphone", cuerpo=" " * (65536 + 1))[0], 400)
            self.assertFalse(rpc(puerto, "android")[1]["ok"])

    def test_health_y_mock_png(self):
        def get(puerto, ruta, *, token=True):
            headers = {"Authorization": "Bearer token-de-prueba"} if token else {}
            conexion = HTTPConnection("127.0.0.1", puerto, timeout=3)
            try:
                conexion.request("GET", ruta, headers=headers)
                r = conexion.getresponse()
                return r.status, json.loads(r.read())
            finally:
                conexion.close()

        class SinLlamadas(Mock):
            def estado(self):
                raise AssertionError("GET /health no debe llamar a estado()")

        with servir({"iphone": SinLlamadas(), "android": Mock()}) as puerto:
            self.assertEqual(get(puerto, "/health", token=False)[0], 401)
            self.assertEqual(get(puerto, "/desconocido")[0], 404)
            estado, datos = get(puerto, "/health")
            self.assertEqual(estado, 200)
            self.assertEqual(datos, {
                "ok": True,
                "backends": ["android", "iphone"],
                "ocupado": {"iphone": False, "android": False},
            })

        captura = Mock().pantalla()
        crudo = base64.b64decode(captura["imagen_png_base64"], validate=True)
        self.assertTrue(crudo.startswith(b"\x89PNG\r\n\x1a\n"))

    @patch("puente._run")
    def test_pistas_seguras_y_utf8(self, run):
        phone = IphoneIctrl("localhost:8200", "client.py")
        for stderr, pista in [
            (b"Connection reset by peer", "conexión reiniciada"),
            (b"Connection refused", "puerto cerrado"),
            (b"timed out", "tiempo agotado"),
            (b"Device not paired (token-secreto)", "emparejar-iphone.ps1"),
        ]:
            run.return_value = subprocess.CompletedProcess([], 1, b"", stderr)
            with self.assertRaises(Fallo) as err:
                phone.estado()
            self.assertIn(pista, str(err.exception))
            self.assertNotIn("token-secreto", str(err.exception))

        run.side_effect = [
            ok("serial-1\tdevice\n".encode("utf-8")),
            ok("Teléfono café ".encode("utf-8") + b"\xff"),
        ]
        estado = AndroidAdb().estado()["texto"]
        self.assertIn("Teléfono café", estado)
        self.assertIn("\ufffd", estado)


if __name__ == "__main__":
    unittest.main()
