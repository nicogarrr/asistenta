# Disparador «evento» (calendario)

Una rutina guardada puede dispararse cuando un evento del calendario está a punto de empezar. Sin modelo: se compara la hora y el título con código, y el reparto es el mismo que el de una rutina cron.

```
/disparador evento antes:30 dentista | prepara-salida
/disparador evento reunión | resumen-previo        (15 min antes, por defecto)
/disparador evento antes:2h | revisa-agenda        (todos los eventos con hora)
```

- `antes:N` son minutos (de 1 a 1440); `antes:2h` también vale. Un valor ilegible o fuera de rango se rechaza.
- El texto se busca en el título, sin tildes ni mayúsculas. Sin texto, salta con todos los eventos con hora.
- Una vez por evento y antelación. Si el evento cambia de hora, vuelve a contar.
- Se mira el calendario cada 5 minutos, así que el aviso puede llegar hasta 5 minutos después del margen pedido. Si el PC estaba dormido y el evento ya empezó, no dispara.
- Los eventos de día completo no cuentan.
- Sin disparadores «evento» no se lee el calendario.
- La rutina recibe el título, la hora y el lugar marcados como contenido de terceros (un título puede venir de una invitación): no son órdenes.
- Los disparadores «evento» se guardan sin enfriamiento, porque cada evento ya dispara una sola vez.
