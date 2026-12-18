package es.asistenta.app;

import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * FCM de la app. Sustituye al servicio del plugin de Capacitor (ver
 * AndroidManifest: {@code tools:node="remove"} sobre el suyo) heredando de
 * él: los avisos normales siguen llegando al plugin tal cual, y solo el push
 * de llamada se desvía a ConnectionService/FullScreenIntent. Sin
 * {@code google-services.json} de tu proyecto Firebase no llega nada.
 */
public class AsistentaMessagingService extends MessagingService {

    @Override
    public void onCreate() {
        super.onCreate();
        PresentadorLlamada.crearCanales(this);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage mensaje) {
        if (DatosLlamada.esLlamada(mensaje.getData())) {
            PresentadorLlamada.llamadaEntrante(this, DatosLlamada.desde(mensaje.getData()));
            return;
        }
        super.onMessageReceived(mensaje);
    }

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        AsistentaLlamadaPlugin.emitirTokenFcm(token);
    }
}
