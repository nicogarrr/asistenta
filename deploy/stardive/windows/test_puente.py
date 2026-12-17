"""Contratos del puente, sin teléfonos ni red."""
import json
import subprocess
import unittest
from unittest.mock import patch
from puente import AndroidAdb, IphoneIctrl, Fallo, Mock, despachar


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
    def test_launch_unconfirmed(self, run):
        run.return_value = ok(b"No activities found")
        with self.assertRaises(Fallo):
            AndroidAdb(serial="a").abrir("com.example.absent")

    def test_invalid(self):
        for x in [-1, float("nan"), True, "4"]:
            with self.assertRaises(Fallo):
                despachar({"iphone": self.phone}, dict(plataforma="iphone", accion="tocar", x=x, y=1))


if __name__ == "__main__":
    unittest.main()
