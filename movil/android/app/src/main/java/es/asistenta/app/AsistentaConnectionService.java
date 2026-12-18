package es.asistenta.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telecom.Connection;
import android.telecom.ConnectionRequest;
import android.telecom.ConnectionService;
import android.telecom.DisconnectCause;
import android.telecom.PhoneAccountHandle;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Servicio de llamadas autogestionadas: el sistema presenta la llamada y
 * enruta el audio (Bluetooth incluido); la voz en sí sigue en {@code /voz}
 * del panel, que se abre al contestar.
 */
public class AsistentaConnectionService extends ConnectionService {

    public static final String EXTRA_LLAMADA_ID = "llamadaId";
    public static final String EXTRA_NOMBRE = "nombre";
    public static final String EXTRA_MOTIVO = "motivo";
    public static final String EXTRA_RUTA = "ruta";

    private static final Map<String, AsistentaConnection> ACTIVAS = new ConcurrentHashMap<>();
    private static final long TIMBRE_MS = 45_000;

    public static AsistentaConnection activa(String llamadaId) {
        return llamadaId == null ? null : ACTIVAS.get(llamadaId);
    }

    @Override
    public Connection onCreateIncomingConnection(
        PhoneAccountHandle cuenta,
        ConnectionRequest peticion
    ) {
        Bundle extras = peticion.getExtras();
        if (extras != null && extras.containsKey(EXTRA_LLAMADA_ID) == false) {
            Bundle internos = extras.getBundle(android.telecom.TelecomManager.EXTRA_INCOMING_CALL_EXTRAS);
            if (internos != null) extras = internos;
        }
        String llamadaId = extras == null ? null : extras.getString(EXTRA_LLAMADA_ID);
        String nombre = extras == null ? null : extras.getString(EXTRA_NOMBRE);
        String motivo = extras == null ? null : extras.getString(EXTRA_MOTIVO);
        String ruta = extras == null ? null : extras.getString(EXTRA_RUTA);
        AsistentaConnection conexion = new AsistentaConnection(
            llamadaId == null ? "llamada-" + System.currentTimeMillis() : llamadaId,
            nombre == null ? "Asistenta" : nombre,
            motivo == null ? "" : motivo,
            ruta == null ? "/voz?llamar=1" : ruta
        );
        ACTIVAS.put(conexion.llamadaId, conexion);
        return conexion;
    }

    @Override
    public void onCreateIncomingConnectionFailed(
        PhoneAccountHandle cuenta,
        ConnectionRequest peticion
    ) {
        // Telecom la rechazó (p. ej. otra llamada en curso): reserva visible.
        Bundle extras = peticion.getExtras();
        Map<String, String> datos = new java.util.HashMap<>();
        datos.put("tipo", "llamada");
        if (extras != null) {
            datos.put("llamadaId", extras.getString(EXTRA_LLAMADA_ID));
            datos.put("titulo", extras.getString(EXTRA_NOMBRE));
            datos.put("cuerpo", extras.getString(EXTRA_MOTIVO));
            datos.put("url", extras.getString(EXTRA_RUTA));
        }
        PresentadorLlamada.notificacionPantallaCompleta(this, DatosLlamada.desde(datos));
    }

    /** Una llamada concreta: timbre, contestar, rechazar y audio Bluetooth. */
    public final class AsistentaConnection extends Connection {

        public final String llamadaId;
        public final String nombre;
        public final String motivo;
        public final String ruta;
        private final Handler temporizador = new Handler(Looper.getMainLooper());
        private final Runnable perdida = () -> {
            if (getState() == STATE_RINGING) {
                setDisconnected(new DisconnectCause(DisconnectCause.MISSED));
                terminar();
            }
        };

        AsistentaConnection(String llamadaId, String nombre, String motivo, String ruta) {
            this.llamadaId = llamadaId;
            this.nombre = nombre;
            this.motivo = motivo;
            this.ruta = ruta;
            setAddress(Uri.fromParts("tel", "asistenta", null), presentacion());
            setCallerDisplayName(nombre, presentacion());
            setAudioModeIsVoip(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setConnectionProperties(PROPERTY_SELF_MANAGED);
            }
            setRinging();
            temporizador.postDelayed(perdida, TIMBRE_MS);
        }

        private int presentacion() {
            return android.telecom.TelecomManager.PRESENTATION_ALLOWED;
        }

        @Override
        public void onShowIncomingCallUi() {
            // Autogestionada: la pantalla de llamada la pinta la app.
            Intent pantalla = new Intent(
                AsistentaConnectionService.this,
                LlamadaActivity.class
            );
            pantalla.putExtra(EXTRA_LLAMADA_ID, llamadaId);
            pantalla.putExtra(EXTRA_NOMBRE, nombre);
            pantalla.putExtra(EXTRA_MOTIVO, motivo);
            pantalla.putExtra(EXTRA_RUTA, ruta);
            pantalla.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            startActivity(pantalla);
        }

        @Override
        public void onAnswer() {
            temporizador.removeCallbacks(perdida);
            setActive();
            AudioBluetooth.activar(AsistentaConnectionService.this);
            PresentadorLlamada.cancelarNotificacion(AsistentaConnectionService.this, llamadaId);
            PresentadorLlamada.abrirVoz(AsistentaConnectionService.this, ruta);
            AsistentaLlamadaPlugin.emitir("llamadaContestada", llamadaId);
        }

        @Override
        public void onReject() {
            setDisconnected(new DisconnectCause(DisconnectCause.REJECTED));
            terminar();
            AsistentaLlamadaPlugin.emitir("llamadaRechazada", llamadaId);
        }

        @Override
        public void onDisconnect() {
            setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
            terminar();
        }

        @Override
        public void onAbort() {
            setDisconnected(new DisconnectCause(DisconnectCause.CANCELED));
            terminar();
        }

        public void colgar() {
            setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
            terminar();
        }

        private void terminar() {
            temporizador.removeCallbacks(perdida);
            ACTIVAS.remove(llamadaId);
            AudioBluetooth.desactivar(AsistentaConnectionService.this);
            PresentadorLlamada.cancelarNotificacion(AsistentaConnectionService.this, llamadaId);
            destroy();
        }
    }
}
