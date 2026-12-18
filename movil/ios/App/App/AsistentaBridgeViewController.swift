import Capacitor
import UIKit

/// Bridge de Capacitor con el plugin local de llamada registrado.
class AsistentaBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AsistentaLlamadaPlugin())
    }
}
