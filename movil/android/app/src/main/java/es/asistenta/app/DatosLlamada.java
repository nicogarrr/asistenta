package es.asistenta.app;

import java.util.Map;

/**
 * Datos de una llamada entrante tal como llegan en el push FCM (solo
 * {@code data}, ver {@code src/movil/push-nativo.ts}). Lógica pura sin
 * Android para poder probarla con JUnit en el PC.
 */
public final class DatosLlamada {

    public final String llamadaId;
    public final String nombre;
    public final String motivo;
    /** Ruta propia del panel que abre al contestar; nunca una URL externa. */
    public final String ruta;

    private DatosLlamada(String llamadaId, String nombre, String motivo, String ruta) {
        this.llamadaId = llamadaId;
        this.nombre = nombre;
        this.motivo = motivo;
        this.ruta = ruta;
    }

    /** ¿Es un push de llamada (y no un aviso normal)? */
    public static boolean esLlamada(Map<String, String> datos) {
        return datos != null && "llamada".equals(datos.get("tipo"));
    }

    public static DatosLlamada desde(Map<String, String> datos) {
        String titulo = limpio(datos == null ? null : datos.get("titulo"), 120);
        // El daemon manda «Asistenta te llama»; en la pantalla de llamada basta
        // el nombre, como en una llamada del sistema.
        String nombre = titulo.replaceAll("(?i)\\s+te llama$", "").trim();
        if (nombre.isEmpty()) nombre = "Asistenta";
        String motivo = limpio(datos == null ? null : datos.get("cuerpo"), 200);
        String id = limpio(datos == null ? null : datos.get("llamadaId"), 64);
        if (id.isEmpty()) id = "llamada-" + System.currentTimeMillis();
        String url = datos == null ? null : datos.get("url");
        String ruta = (url != null && url.matches("^/(?!/)[^\\s]*$")) ? url : "/voz?llamar=1";
        return new DatosLlamada(id, nombre, motivo, ruta);
    }

    private static String limpio(String texto, int max) {
        if (texto == null) return "";
        String limpio = texto.replaceAll("\\s+", " ").trim();
        return limpio.length() > max ? limpio.substring(0, max) : limpio;
    }
}
