package es.asistenta.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Presenta la llamada entrante como llamada del sistema: cuenta telefónica
 * autogestionada (ConnectionService) y, si Telecom no la acepta, notificación
 * con FullScreenIntent. Nada de esto funciona sin la app instalada y los
 * permisos concedidos en el móvil real.
 */
public final class PresentadorLlamada {

    public static final String CANAL_AVISOS = "asistenta_avisos";
    public static final String CANAL_LLAMADAS = "asistenta_llamadas";
    private static final String CUENTA_ID = "asistenta";

    private PresentadorLlamada() {}

    public static void crearCanales(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel avisos = new NotificationChannel(
            CANAL_AVISOS,
            "Avisos de Asistenta",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        avisos.setDescription("Aprobaciones y avisos de tu asistente");
        nm.createNotificationChannel(avisos);
        NotificationChannel llamadas = new NotificationChannel(
            CANAL_LLAMADAS,
            "Llamadas de Asistenta",
            NotificationManager.IMPORTANCE_HIGH
        );
        llamadas.setDescription("Llamadas entrantes de tu asistente");
        llamadas.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(llamadas);
    }

    public static PhoneAccountHandle cuenta(Context context) {
        return new PhoneAccountHandle(
            new ComponentName(context, AsistentaConnectionService.class),
            CUENTA_ID
        );
    }

    /** Registra la cuenta autogestionada; hay que hacerlo antes de cada llamada. */
    public static boolean registrarCuenta(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        TelecomManager telecom = context.getSystemService(TelecomManager.class);
        if (telecom == null) return false;
        try {
            PhoneAccount cuenta = PhoneAccount.builder(cuenta(context), "Asistenta")
                .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                .setShortDescription("Llamadas de voz con tu asistente")
                .build();
            telecom.registerPhoneAccount(cuenta);
            return true;
        } catch (SecurityException | IllegalStateException e) {
            return false;
        }
    }

    /**
     * Llamada entrante: primero Telecom (suena como llamada, audio Bluetooth
     * gestionado por el sistema); si no, pantalla completa por notificación.
     */
    public static void llamadaEntrante(Context context, DatosLlamada datos) {
        crearCanales(context);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && registrarCuenta(context)) {
            TelecomManager telecom = context.getSystemService(TelecomManager.class);
            if (telecom != null) {
                Bundle extras = new Bundle();
                extras.putString(AsistentaConnectionService.EXTRA_LLAMADA_ID, datos.llamadaId);
                extras.putString(AsistentaConnectionService.EXTRA_NOMBRE, datos.nombre);
                extras.putString(AsistentaConnectionService.EXTRA_MOTIVO, datos.motivo);
                extras.putString(AsistentaConnectionService.EXTRA_RUTA, datos.ruta);
                Bundle llamada = new Bundle();
                llamada.putParcelable(
                    TelecomManager.EXTRA_INCOMING_CALL_ADDRESS,
                    Uri.fromParts("tel", "asistenta", null)
                );
                llamada.putBundle(TelecomManager.EXTRA_INCOMING_CALL_EXTRAS, extras);
                try {
                    telecom.addNewIncomingCall(cuenta(context), llamada);
                    return;
                } catch (SecurityException | IllegalStateException e) {
                    // Sin MANAGE_OWN_CALLS concedido: reserva pantalla completa.
                }
            }
        }
        notificacionPantallaCompleta(context, datos);
    }

    /** Reserva: notificación de llamada con FullScreenIntent y botones. */
    public static void notificacionPantallaCompleta(Context context, DatosLlamada datos) {
        crearCanales(context);
        if (
            Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
        ) {
            return;
        }
        Intent pantalla = new Intent(context, LlamadaActivity.class);
        pantalla.putExtra(AsistentaConnectionService.EXTRA_LLAMADA_ID, datos.llamadaId);
        pantalla.putExtra(AsistentaConnectionService.EXTRA_NOMBRE, datos.nombre);
        pantalla.putExtra(AsistentaConnectionService.EXTRA_MOTIVO, datos.motivo);
        pantalla.putExtra(AsistentaConnectionService.EXTRA_RUTA, datos.ruta);
        pantalla.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent completa = PendingIntent.getActivity(
            context,
            datos.llamadaId.hashCode(),
            pantalla,
            flags
        );
        Intent contestar = new Intent(pantalla).putExtra(LlamadaActivity.EXTRA_ACCION, "contestar");
        Intent rechazar = new Intent(pantalla).putExtra(LlamadaActivity.EXTRA_ACCION, "rechazar");
        Notification notificacion = new NotificationCompat.Builder(context, CANAL_LLAMADAS)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(datos.nombre)
            .setContentText(datos.motivo.isEmpty() ? "Llamada entrante" : datos.motivo)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            .setAutoCancel(false)
            .setFullScreenIntent(completa, true)
            .setContentIntent(completa)
            .addAction(
                android.R.drawable.sym_call_incoming,
                "Contestar",
                PendingIntent.getActivity(context, datos.llamadaId.hashCode() + 1, contestar, flags)
            )
            .addAction(
                android.R.drawable.sym_call_missed,
                "Rechazar",
                PendingIntent.getActivity(context, datos.llamadaId.hashCode() + 2, rechazar, flags)
            )
            .build();
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(datos.llamadaId.hashCode(), notificacion);
    }

    public static void cancelarNotificacion(Context context, String llamadaId) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null && llamadaId != null) nm.cancel(llamadaId.hashCode());
    }

    /** Abre la cáscara en la llamada de voz (deep-link asistenta://llamar). */
    public static void abrirVoz(Context context, String ruta) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("asistenta://llamar"));
        intent.setPackage(context.getPackageName());
        intent.putExtra(AsistentaConnectionService.EXTRA_RUTA, ruta);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        context.startActivity(intent);
    }
}
