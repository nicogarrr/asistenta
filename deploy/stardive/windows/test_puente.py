"""Contratos del puente, sin teléfonos ni red."""
import json
import subprocess
import unittest
from unittest.mock import patch
from puente import AndroidAdb, IphoneIctrl, Fallo, Mock, despachar


def ok(data):
    return subprocess.CompletedProcess([], 0, data, b"")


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
