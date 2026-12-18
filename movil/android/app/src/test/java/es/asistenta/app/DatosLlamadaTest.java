package es.asistenta.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

/** Lógica pura del push de llamada: corre en el PC, sin móvil. */
public class DatosLlamadaTest {

    @Test
    public void llamadaSeReconoceYSacaNombreYRuta() {
        Map<String, String> datos = new HashMap<>();
        datos.put("tipo", "llamada");
        datos.put("titulo", "Asistenta te llama");
        datos.put("cuerpo", "Es la hora de la pastilla");
        datos.put("llamadaId", "abc-123");
        datos.put("url", "/voz?llamar=1");
        assertTrue(DatosLlamada.esLlamada(datos));
        DatosLlamada llamada = DatosLlamada.desde(datos);
        assertEquals("Asistenta", llamada.nombre);
        assertEquals("Es la hora de la pastilla", llamada.motivo);
        assertEquals("abc-123", llamada.llamadaId);
        assertEquals("/voz?llamar=1", llamada.ruta);
    }

    @Test
    public void avisoNoEsLlamadaYUrlExternaSeDescarta() {
        Map<String, String> datos = new HashMap<>();
        datos.put("tipo", "aviso");
        datos.put("url", "https://ejemplo.invalid/voz");
        assertFalse(DatosLlamada.esLlamada(datos));
        assertEquals("/voz?llamar=1", DatosLlamada.desde(datos).ruta);
        assertFalse(DatosLlamada.esLlamada(null));
    }
}
