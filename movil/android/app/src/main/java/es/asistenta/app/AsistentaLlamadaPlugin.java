package es.asistenta.app;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * Puente JS de la llamada nativa (Android). La cáscara ({@code www/}) lo usa
 * con guardas: preparar cuenta/canales, pedir permisos y oír
 * contestada/rechazada. El token FCM lo da el plugin oficial
 * PushNotifications; aquí solo se reemite si rota con la app viva.
 */
@CapacitorPlugin(
    name = "AsistentaLlamada",
    permissions = {
        @Permission(alias = "microfono", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notificaciones", strings = { "android.permission.POST_NOTIFICATIONS" }),
        @Permission(alias = "bluetooth", strings = { "android.permission.BLUETOOTH_CONNECT" })
    }
)
public class AsistentaLlamadaPlugin extends Plugin {

    private static AsistentaLlamadaPlugin instancia;

    @Override
    public void load() {
        instancia = this;
        PresentadorLlamada.crearCanales(getContext());
    }

    static void emitir(String evento, String llamadaId) {
        if (instancia == null) return;
        JSObject datos = new JSObject();
        datos.put("llamadaId", llamadaId);
        instancia.notifyListeners(evento, datos, true);
    }

    static void emitirTokenFcm(String token) {
        if (instancia == null) return;
        JSObject datos = new JSObject();
        datos.put("token", token);
        datos.put("tipo", "fcm");
        instancia.notifyListeners("tokenPush", datos, true);
    }

    /** Registra la cuenta telefónica y los canales; devuelve qué falta. */
    @PluginMethod
    public void preparar(PluginCall call) {
        PresentadorLlamada.crearCanales(getContext());
        boolean cuenta = PresentadorLlamada.registrarCuenta(getContext());
        JSObject resultado = new JSObject();
        resultado.put("plataforma", "android");
        resultado.put("cuentaTelefonica", cuenta);
        resultado.put("pantallaCompleta", puedePantallaCompleta());
        call.resolve(resultado);
    }

    @PluginMethod
    public void estado(PluginCall call) {
        JSObject resultado = new JSObject();
        resultado.put("plataforma", "android");
        resultado.put("pantallaCompleta", puedePantallaCompleta());
        call.resolve(resultado);
    }

    /** Android 14+: el FullScreenIntent puede necesitar permiso del usuario. */
    private boolean puedePantallaCompleta() {
        if (Build.VERSION.SDK_INT < 34) return true;
        NotificationManager nm = getContext().getSystemService(NotificationManager.class);
        return nm != null && nm.canUseFullScreenIntent();
    }

    @PluginMethod
    public void abrirAjustesPantallaCompleta(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 34) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
        call.resolve();
    }

    @PluginMethod
    public void colgar(PluginCall call) {
        String llamadaId = call.getString("llamadaId");
        AsistentaConnectionService.AsistentaConnection conexion =
            AsistentaConnectionService.activa(llamadaId);
        if (conexion != null) conexion.colgar();
        AudioBluetooth.desactivar(getContext());
        call.resolve();
    }
}
