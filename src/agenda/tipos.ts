// Tipos hoja de la agenda: sources.ts y tools/calendar.ts comparten el
// evento sin importarse en círculo (PR5, rotura de ciclos SCC).

export interface CalendarEvent {
  id: string;
  summary: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
  description?: string;
  busy?: boolean;
}
