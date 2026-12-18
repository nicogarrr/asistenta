import Capacitor
import Foundation

/// Puente JS de la llamada nativa (iOS). La cáscara (`www/`) lo usa con
/// guardas: preparar PushKit/CallKit, recibir el token VoIP para registrarlo
/// en el daemon y oír contestada/rechazada. El token de alerta APNs lo da el
/// plugin oficial PushNotifications.
@objc(AsistentaLlamadaPlugin)
public class AsistentaLlamadaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AsistentaLlamadaPlugin"
    public let jsName = "AsistentaLlamada"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "preparar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "estado", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "colgar", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        let llamada = AsistentaLlamada.compartida
        llamada.alRecibirToken = { [weak self] token in
            self?.notifyListeners(
                "tokenPush",
                data: ["tipo": "apns-voip", "token": token],
                retainUntilConsumed: true
            )
        }
        llamada.alContestar = { [weak self] llamadaId in
            self?.notifyListeners(
                "llamadaContestada", data: ["llamadaId": llamadaId], retainUntilConsumed: true
            )
        }
        llamada.alRechazar = { [weak self] llamadaId in
            self?.notifyListeners(
                "llamadaRechazada", data: ["llamadaId": llamadaId], retainUntilConsumed: true
            )
        }
        if let token = llamada.tokenVoip {
            notifyListeners(
                "tokenPush",
                data: ["tipo": "apns-voip", "token": token],
                retainUntilConsumed: true
            )
        }
    }

    @objc func preparar(_ call: CAPPluginCall) {
        AsistentaLlamada.compartida.iniciar()
        call.resolve([
            "plataforma": "ios",
            "voipRegistrado": AsistentaLlamada.compartida.tokenVoip != nil
        ])
    }

    @objc func estado(_ call: CAPPluginCall) {
        call.resolve([
            "plataforma": "ios",
            "voipRegistrado": AsistentaLlamada.compartida.tokenVoip != nil,
            "llamadasActivas": AsistentaLlamada.compartida.llamadasActivas
        ])
    }

    @objc func colgar(_ call: CAPPluginCall) {
        AsistentaLlamada.compartida.colgar(llamadaId: call.getString("llamadaId"))
        call.resolve()
    }
}
