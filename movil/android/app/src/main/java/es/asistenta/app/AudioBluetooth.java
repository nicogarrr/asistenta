package es.asistenta.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import java.util.List;

/**
 * Ruta de audio de la llamada: auriculares Bluetooth (SCO/HFP) si los hay,
 * si no altavoz. Se activa al contestar y se suelta al colgar; sin permiso
 * BLUETOOTH_CONNECT degrada a altavoz sin romper la llamada.
 */
public final class AudioBluetooth {

    private static AudioFocusRequest foco;

    private AudioBluetooth() {}

    public static void activar(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            foco = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(
                    new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .build();
            audio.requestAudioFocus(foco);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                List<AudioDeviceInfo> dispositivos = audio.getAvailableCommunicationDevices();
                AudioDeviceInfo elegido = null;
                for (AudioDeviceInfo d : dispositivos) {
                    int tipo = d.getType();
                    if (
                        tipo == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                        tipo == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        tipo == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                        tipo == AudioDeviceInfo.TYPE_USB_HEADSET
                    ) {
                        elegido = d;
                        break;
                    }
                    if (tipo == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER && elegido == null) {
                        elegido = d;
                    }
                }
                if (elegido != null) audio.setCommunicationDevice(elegido);
            } catch (SecurityException | IllegalStateException ignorado) {
                // Sin BLUETOOTH_CONNECT: la llamada sigue por el altavoz.
            }
        } else {
            try {
                if (audio.isBluetoothScoAvailableOffCall()) {
                    audio.startBluetoothSco();
                    audio.setBluetoothScoOn(true);
                } else {
                    audio.setSpeakerphoneOn(true);
                }
            } catch (SecurityException ignorado) {
                audio.setSpeakerphoneOn(true);
            }
        }
    }

    public static void desactivar(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.clearCommunicationDevice();
        } else {
            try {
                audio.stopBluetoothSco();
            } catch (SecurityException ignorado) {
                // Nada que soltar si nunca se activó.
            }
            audio.setBluetoothScoOn(false);
            audio.setSpeakerphoneOn(false);
        }
        if (foco != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audio.abandonAudioFocusRequest(foco);
            foco = null;
        }
        audio.setMode(AudioManager.MODE_NORMAL);
    }
}
