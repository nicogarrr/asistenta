// Tipos hoja de la memoria: sin dependencias, para que validity.ts y
// memory.ts no se importen en círculo (PR5, rotura de ciclos SCC).

export interface MemoryEntry {
  id: string;
  /** `YYYY-MM-DD`, the day the fact was written down. */
  date: string;
  /**
   * `HH:MM:SS` hora local, solo en las entradas que la piden (reglas aprendidas): con el
   * día solo, dos reglas del mismo día en ámbitos distintos no tenían orden. Opcional y
   * en su propio campo, así un fichero viejo se lee igual y uno nuevo no rompe a nadie.
   */
  time?: string;
  text: string;
  tags: string[];
  /** Ids of the entries this one replaces. */
  supersedes: string[];
  /** Set on the entry that was replaced, so history stays auditable. */
  supersededBy: string | null;
  /**
   * Tema (fichero `notas/<tema>.md`) en una memoria por temas. Solo lo rellena
   * un MemoryStore `porTema`; en la memoria por chat no se escribe en el fichero.
   */
  tema?: string;
  /**
   * `YYYY-MM-DD`: último día en que el hecho vale («esta semana está en Sevilla»).
   * Pasado ese día deja de entrar en el contexto (Active Memory: lo temporal no se
   * queda susurrando para siempre), pero sigue en el fichero y en memory list.
   * Sin él, el hecho es permanente, como siempre.
   */
  caduca?: string;
}
