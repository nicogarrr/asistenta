package es.asistenta.app;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Pantalla de llamada entrante (autogestionada y reserva FullScreenIntent):
 * se muestra sobre la pantalla de bloqueo con Contestar/Rechazar. Al
 * contestar abre la cáscara en {@code /voz}; la conversación vive allí.
 */
public class LlamadaActivity extends Activity {

    public static final String EXTRA_ACCION = "accion";

    private String llamadaId;
    private String ruta;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            );
        }
        llamadaId = getIntent().getStringExtra(AsistentaConnectionService.EXTRA_LLAMADA_ID);
        ruta = getIntent().getStringExtra(AsistentaConnectionService.EXTRA_RUTA);
        String nombre = getIntent().getStringExtra(AsistentaConnectionService.EXTRA_NOMBRE);
        String motivo = getIntent().getStringExtra(AsistentaConnectionService.EXTRA_MOTIVO);

        String accion = getIntent().getStringExtra(EXTRA_ACCION);
        if ("contestar".equals(accion)) {
            contestar();
            return;
        }
        if ("rechazar".equals(accion)) {
            rechazar();
            return;
        }

        LinearLayout raiz = new LinearLayout(this);
        raiz.setOrientation(LinearLayout.VERTICAL);
        raiz.setGravity(Gravity.CENTER);
        raiz.setBackgroundColor(Color.parseColor("#0b0f14"));
        int margen = (int) (24 * getResources().getDisplayMetrics().density);
        raiz.setPadding(margen, margen, margen, margen);

        TextView titulo = new TextView(this);
        titulo.setText(nombre == null ? "Asistenta" : nombre);
        titulo.setTextColor(Color.WHITE);
        titulo.setTextSize(32);
        titulo.setGravity(Gravity.CENTER);
        raiz.addView(titulo);

        TextView subtitulo = new TextView(this);
        subtitulo.setText(
            motivo == null || motivo.isEmpty() ? "Llamada entrante" : motivo
        );
        subtitulo.setTextColor(Color.parseColor("#c7d0da"));
        subtitulo.setTextSize(17);
        subtitulo.setGravity(Gravity.CENTER);
        raiz.addView(subtitulo);

        Button contestar = new Button(this);
        contestar.setText("Contestar");
        contestar.setOnClickListener(v -> contestar());
        raiz.addView(contestar);

        Button rechazar = new Button(this);
        rechazar.setText("Rechazar");
        rechazar.setOnClickListener(v -> rechazar());
        raiz.addView(rechazar);

        setContentView(raiz);
    }

    private void contestar() {
        AsistentaConnectionService.AsistentaConnection conexion =
            AsistentaConnectionService.activa(llamadaId);
        if (conexion != null) {
            conexion.onAnswer();
        } else {
            // Reserva sin Telecom: audio Bluetooth y directo a /voz.
            AudioBluetooth.activar(this);
            PresentadorLlamada.cancelarNotificacion(this, llamadaId);
            PresentadorLlamada.abrirVoz(this, ruta == null ? "/voz?llamar=1" : ruta);
            AsistentaLlamadaPlugin.emitir("llamadaContestada", llamadaId);
        }
        finish();
    }

    private void rechazar() {
        AsistentaConnectionService.AsistentaConnection conexion =
            AsistentaConnectionService.activa(llamadaId);
        if (conexion != null) {
            conexion.onReject();
        } else {
            PresentadorLlamada.cancelarNotificacion(this, llamadaId);
            AsistentaLlamadaPlugin.emitir("llamadaRechazada", llamadaId);
        }
        finish();
    }
}
