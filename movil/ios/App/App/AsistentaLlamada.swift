import AVFoundation
import CallKit
import Foundation
import PushKit
import UIKit
import UserNotifications

/// Llamada entrante como llamada del sistema en iPhone: PushKit (push VoIP)
/// despierta la app y CallKit pinta la pantalla de llamada; al contestar se
/// abre la cáscara en `/voz`, donde vive la conversación. Sin cuenta de Apple
/// Developer, capacidad Push y clave `.p8` en el daemon no llega ningún push:
/// este código no finge lo contrario.
final class AsistentaLlamada: NSObject {
    static let compartida = AsistentaLlamada()

    /// Token VoIP (hex) para registrarlo en el daemon; nil hasta que PushKit dé uno.
    private(set) var tokenVoip: String?
    var alRecibirToken: ((String) -> Void)?
    var alContestar: ((String) -> Void)?
    var alRechazar: ((String) -> Void)?

    private var registroPush: PKPushRegistry?
    private let proveedor: CXProvider
    private let controlador = CXCallController()
    private let observador = CXCallObserver()
    private var rutasPorLlamada: [UUID: String] = [:]
    private var idsPorLlamada: [UUID: String] = [:]

    private override init() {
        let configuracion = CXProviderConfiguration(localizedName: "Asistenta")
        configuracion.supportsVideo = false
        configuracion.maximumCallGroups = 1
        configuracion.maximumCallsPerCallGroup = 1
        configuracion.supportedHandleTypes = [.generic]
        proveedor = CXProvider(configuration: configuracion)
        super.init()
        proveedor.setDelegate(self, queue: nil)
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(cambioRutaAudio),
            name: AVAudioSession.routeChangeNotification,
            object: nil
        )
    }

    /// Arranca PushKit. Se llama al lanzar la app: si iOS la despertó por un
    /// push VoIP, el registro tiene que existir para recibirlo.
    func iniciar() {
        registrarCategoriaLlamada()
        guard registroPush == nil else { return }
        let registro = PKPushRegistry(queue: .main)
        registro.delegate = self
        registro.desiredPushTypes = [.voIP]
        registroPush = registro
    }

    var llamadasActivas: Int { observador.calls.count }

    func colgar(llamadaId: String?) {
        for llamada in observador.calls {
            if let llamadaId, idsPorLlamada[llamada.uuid] != llamadaId { continue }
            let accion = CXEndCallAction(call: llamada.uuid)
            controlador.request(CXTransaction(action: accion)) { _ in }
        }
    }

    /// Botones Contestar/Rechazar para la alerta de reserva (sin token VoIP).
    private func registrarCategoriaLlamada() {
        let contestar = UNNotificationAction(
            identifier: "CONTESTAR", title: "Contestar", options: [.foreground]
        )
        let rechazar = UNNotificationAction(
            identifier: "RECHAZAR", title: "Rechazar", options: [.destructive]
        )
        let categoria = UNNotificationCategory(
            identifier: "LLAMADA",
            actions: [contestar, rechazar],
            intentIdentifiers: [],
            options: []
        )
        UNUserNotificationCenter.current().setNotificationCategories([categoria])
    }

    /// Audio de llamada con Bluetooth: auriculares si los hay, si no altavoz.
    private func configurarAudio() {
        let sesion = AVAudioSession.sharedInstance()
        do {
            try sesion.setCategory(
                .playAndRecord,
                mode: .voiceChat,
                options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
            )
            try sesion.setActive(true)
        } catch {
            // Sin sesión de audio la llamada sigue en /voz por el altavoz.
        }
    }

    @objc private func cambioRutaAudio() {
        // Auriculares conectados/desconectados en plena llamada: reaplica la
        // categoría para que iOS reenrute sin cortar la conversación.
        if !observador.calls.isEmpty { configurarAudio() }
    }

    private func abrirVoz() {
        guard let url = URL(string: "asistenta://llamar") else { return }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }
}

extension AsistentaLlamada: PKPushRegistryDelegate {
    func pushRegistry(
        _ registry: PKPushRegistry,
        didUpdate pushCredentials: PKPushCredentials,
        for type: PKPushType
    ) {
        guard type == .voIP else { return }
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        tokenVoip = token
        alRecibirToken?(token)
    }

    func pushRegistry(
        _ registry: PKPushRegistry,
        didInvalidatePushTokenFor type: PKPushType
    ) {
        guard type == .voIP else { return }
        tokenVoip = nil
    }

    func pushRegistry(
        _ registry: PKPushRegistry,
        didReceiveIncomingPushWith payload: PKPushPayload,
        for type: PKPushType,
        completion: @escaping () -> Void
    ) {
        guard type == .voIP else {
            completion()
            return
        }
        // Obligación de Apple: todo push VoIP se reporta a CallKit en el acto,
        // antes de completar; si no, iOS puede dejar de entregar VoIP.
        let datos = payload.dictionaryPayload
        let llamadaId = datos["llamadaId"] as? String ?? UUID().uuidString
        let uuid = UUID(uuidString: llamadaId) ?? UUID()
        let titulo = (datos["titulo"] as? String) ?? "Asistenta"
        let nombre = titulo.replacingOccurrences(of: " te llama", with: "")
        idsPorLlamada[uuid] = llamadaId
        rutasPorLlamada[uuid] = (datos["url"] as? String) ?? "/voz?llamar=1"

        let actualizacion = CXCallUpdate()
        actualizacion.remoteHandle = CXHandle(type: .generic, value: "Asistenta")
        actualizacion.localizedCallerName = nombre.isEmpty ? "Asistenta" : nombre
        actualizacion.hasVideo = false
        actualizacion.supportsHolding = false
        actualizacion.supportsGrouping = false
        actualizacion.supportsUngrouping = false
        actualizacion.supportsDTMF = false
        proveedor.reportNewIncomingCall(with: uuid, update: actualizacion) { _ in
            completion()
        }
    }
}

extension AsistentaLlamada: CXProviderDelegate {
    func providerDidReset(_ provider: CXProvider) {
        rutasPorLlamada.removeAll()
        idsPorLlamada.removeAll()
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        configurarAudio()
        action.fulfill()
        alContestar?(idsPorLlamada[action.callUUID] ?? action.callUUID.uuidString)
        abrirVoz()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        action.fulfill()
        alRechazar?(idsPorLlamada[action.callUUID] ?? action.callUUID.uuidString)
        rutasPorLlamada[action.callUUID] = nil
        idsPorLlamada[action.callUUID] = nil
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        configurarAudio()
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        try? audioSession.setActive(false, options: .notifyOthersOnDeactivation)
    }
}
