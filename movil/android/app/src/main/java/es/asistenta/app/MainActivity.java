package es.asistenta.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin local de llamada nativa (ConnectionService/FullScreenIntent).
        registerPlugin(AsistentaLlamadaPlugin.class);
        super.onCreate(savedInstanceState);
        PresentadorLlamada.crearCanales(this);
    }
}
