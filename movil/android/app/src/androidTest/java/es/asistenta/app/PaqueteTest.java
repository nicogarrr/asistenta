package es.asistenta.app;

import static org.junit.Assert.assertEquals;

import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Solo corre en móvil/emulador real: el paquete es el appId de la cáscara. */
@RunWith(AndroidJUnit4.class)
public class PaqueteTest {

    @Test
    public void paqueteEsElAppId() {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("es.asistenta.app", appContext.getPackageName());
    }
}
