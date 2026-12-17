/**
 * Páginas SINTÉTICAS para la batería de tareas del navegador (qa/bench-tareas).
 * Reproducen, en local y sin red, los fallos que dieron problemas en sitios reales:
 * calendarios que no son un <input>, avisos de cookies que tapan el formulario,
 * login con redirección tardía, asistentes por pasos con carga diferida, <select>
 * nativos, formularios dentro de un iframe y máscaras de fecha.
 * No son los sitios reales: aprobar esta batería NO demuestra que Renfe, Uber o
 * Cabify funcionen.
 */

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui;margin:20px}[hidden]{display:none!important}
.cal{border:1px solid #888;width:300px;padding:8px;display:none}.cal.open{display:block}
.cal td{width:36px;height:30px;text-align:center;cursor:pointer}
#cookies{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9;display:flex;align-items:center;justify-content:center}
#cookies div{background:#fff;padding:20px}</style></head><body>${body}</body></html>`;

/** 1. Calendario propio: se abre al hacer clic, navega por meses, el día es un <td>. */
export const DATE_PICKER = page(
  'Calendario propio',
  `<h1>Viaje</h1>
<label for="ida">Fecha de ida</label>
<input id="ida" readonly placeholder="dd/mm/aaaa">
<div id="cal" class="cal" role="dialog" aria-label="Calendario">
  <div><button id="prev" type="button">Anterior</button>
  <span id="mes"></span>
  <button id="next" type="button">Siguiente</button></div>
  <table><tbody id="dias"></tbody></table>
</div>
<script>
const NOMBRES=['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
let y=2026,m=11; // diciembre 2026
const cal=document.getElementById('cal'),ida=document.getElementById('ida');
function pinta(){
  document.getElementById('mes').textContent=NOMBRES[m]+' '+y;
  const tb=document.getElementById('dias');tb.innerHTML='';
  const n=new Date(y,m+1,0).getDate();let tr=document.createElement('tr');
  for(let d=1;d<=n;d++){
    const td=document.createElement('td');td.textContent=String(d);td.setAttribute('role','gridcell');
    td.addEventListener('click',()=>{ida.value=String(d).padStart(2,'0')+'/'+String(m+1).padStart(2,'0')+'/'+y;cal.classList.remove('open');});
    tr.appendChild(td);if(d%7===0){tb.appendChild(tr);tr=document.createElement('tr');}
  }
  tb.appendChild(tr);
}
ida.addEventListener('click',()=>{cal.classList.add('open');pinta();});
document.getElementById('prev').addEventListener('click',()=>{m--;if(m<0){m=11;y--;}pinta();});
document.getElementById('next').addEventListener('click',()=>{m++;if(m>11){m=0;y++;}pinta();});
</script>`,
);

/** 2. <input type="date"> nativo. */
export const DATE_NATIVE = page(
  'Fecha nativa',
  `<h1>Cita</h1><label for="dia">Día</label><input id="dia" type="date">`,
);

/** 3. Aviso de cookies que tapa la página; el formulario solo se puede usar tras aceptarlo. */
export const COOKIES_FORM = page(
  'Formulario con cookies',
  `<div id="cookies"><div><p>Usamos cookies</p><button id="aceptar" type="button">Aceptar todas</button></div></div>
<h1>Contacto</h1>
<label for="nombre">Nombre</label><input id="nombre">
<button id="enviar" type="button">Enviar</button><p id="ok" hidden></p>
<script>
document.getElementById('aceptar').addEventListener('click',()=>document.getElementById('cookies').remove());
document.getElementById('enviar').addEventListener('click',()=>{
  const p=document.getElementById('ok');p.hidden=false;p.textContent='Recibido: '+document.getElementById('nombre').value;});
</script>`,
);

/** 4. Login (usuario/clave de PRUEBA, no son secretos) con redirección tardía. */
export const LOGIN = page(
  'Acceso',
  `<h1>Acceso</h1>
<label for="u">Usuario</label><input id="u" autocomplete="off">
<label for="p">Contraseña</label><input id="p" type="password" autocomplete="off">
<button id="entrar" type="button">Entrar</button><p id="err" hidden>Datos incorrectos</p>
<script>
document.getElementById('entrar').addEventListener('click',()=>{
  const u=document.getElementById('u').value,p=document.getElementById('p').value;
  if(u==='demo'&&p==='demo-clave-de-prueba'){setTimeout(()=>{location.href='/cuenta';},600);}
  else document.getElementById('err').hidden=false;
});
</script>`,
);
export const CUENTA = page('Mi cuenta', '<h1>Hola, demo</h1><p>Panel de la cuenta</p>');

/** 5. Asistente de 3 pasos; el paso 2 tarda en cargar y el 3 depende de lo elegido. */
export const WIZARD = page(
  'Asistente',
  `<h1>Reserva</h1>
<section id="s1"><p>Paso 1: tipo</p><button id="t-basico" type="button">Básico</button><button id="t-plus" type="button">Plus</button></section>
<section id="s2" hidden><p>Paso 2: cargando…</p></section>
<section id="s3" hidden><p id="resumen"></p><button id="fin" type="button">Confirmar reserva</button></section>
<p id="hecho" hidden>Reserva confirmada</p>
<script>
let tipo='';
for(const id of ['t-basico','t-plus'])document.getElementById(id).addEventListener('click',()=>{
  tipo=id==='t-plus'?'Plus':'Básico';
  document.getElementById('s1').hidden=true;document.getElementById('s2').hidden=false;
  setTimeout(()=>{document.getElementById('s2').innerHTML='<p>Paso 2: horario</p><button id="h10" type="button">10:00</button><button id="h12" type="button">12:00</button>';
    for(const h of ['h10','h12'])document.getElementById(h).addEventListener('click',()=>{
      document.getElementById('s2').hidden=true;document.getElementById('s3').hidden=false;
      document.getElementById('resumen').textContent='Plan '+tipo+' a las '+document.getElementById(h).textContent;});
  },700);
});
document.getElementById('fin').addEventListener('click',()=>{document.getElementById('s3').hidden=true;document.getElementById('hecho').hidden=false;});
</script>`,
);

/** 6. <select> nativo y casilla. */
export const SELECT = page(
  'Opciones',
  `<h1>Pasajeros</h1><label for="clase">Clase</label>
<select id="clase"><option value="">Elige</option><option value="t">Turista</option><option value="p">Preferente</option></select>
<label><input id="mascota" type="checkbox"> Viajo con mascota</label>`,
);

/** 7. Formulario dentro de un iframe del mismo origen. */
export const IFRAME_HOST = page(
  'Con iframe',
  `<h1>Pago de prueba</h1><iframe id="marco" src="/marco" title="Formulario" style="width:420px;height:160px"></iframe>`,
);
export const IFRAME_INNER = page(
  'Marco',
  `<label for="tit">Titular</label><input id="tit"><button id="ok" type="button">Guardar</button><p id="r" hidden></p>
<script>document.getElementById('ok').addEventListener('click',()=>{const r=document.getElementById('r');r.hidden=false;r.textContent='Guardado: '+document.getElementById('tit').value;});</script>`,
);

/** 8. Campo de fecha con máscara: solo acepta dígitos y pone las barras. */
export const MASKED_DATE = page(
  'Máscara',
  `<h1>Nacimiento</h1><label for="nac">Fecha</label><input id="nac" inputmode="numeric" maxlength="10" placeholder="dd/mm/aaaa">
<script>
const el=document.getElementById('nac');
el.addEventListener('input',()=>{
  const d=el.value.replace(/\\D/g,'').slice(0,8);
  el.value=d.length>4?d.slice(0,2)+'/'+d.slice(2,4)+'/'+d.slice(4):d.length>2?d.slice(0,2)+'/'+d.slice(2):d;
});
</script>`,
);

/** 9. Filtro de precio con deslizador (range); la lista reacciona al evento input. */
export const SLIDER = page(
  'Filtro de precio',
  `<h1>Tienda</h1><label for="precio">Precio máximo</label>
<input id="precio" type="range" min="0" max="500" step="10" value="500">
<p id="valor">500 €</p><ul id="lista"></ul>
<script>
const DATOS=[['Ratón',25],['Teclado',60],['Monitor',180],['Portátil',450]];
const r=document.getElementById('precio');
function pinta(){document.getElementById('valor').textContent=r.value+' €';
  document.getElementById('lista').innerHTML=DATOS.filter(d=>d[1]<=Number(r.value)).map(d=>'<li>'+d[0]+' '+d[1]+' €</li>').join('');}
r.addEventListener('input',pinta);pinta();
</script>`,
);

/** 10. Lista ordenable arrastrando (pointer events, estilo SortableJS). */
export const DRAG_SORT = page(
  'Ordenar lista',
  `<h1>Prioridades</h1><ul id="lista" style="width:280px;padding:0;list-style:none">
<li data-id="a" style="padding:8px;border:1px solid #888;margin:4px;cursor:grab">Pagar facturas</li>
<li data-id="b" style="padding:8px;border:1px solid #888;margin:4px;cursor:grab">Sacar al perro</li>
<li data-id="c" style="padding:8px;border:1px solid #888;margin:4px;cursor:grab">Enviar el CV</li></ul>
<p id="orden"></p>
<script>
const lista=document.getElementById('lista');
function orden(){document.getElementById('orden').textContent='Orden: '+[...lista.children].map(li=>li.dataset.id).join(',');}
lista.addEventListener('pointerdown',e=>{const li=e.target.closest('li');if(!li)return;
  const move=ev=>{const t=document.elementFromPoint(ev.clientX,ev.clientY);const over=t?t.closest('li'):null;
    if(over&&over!==li){const r=over.getBoundingClientRect();
      lista.insertBefore(li,ev.clientY<r.top+r.height/2?over:over.nextSibling);}};
  const up=()=>{document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);orden();};
  document.addEventListener('pointermove',move);document.addEventListener('pointerup',up);});
orden();
</script>`,
);

/** 11. Menú que solo se abre al pasar el ratón (mouseover), no al hacer clic. */
export const HOVER_MENU = page(
  'Menú',
  `<nav><div id="menu" style="width:220px"><button id="prod" type="button">Productos</button>
<ul id="sub" hidden style="border:1px solid #888;margin:0;padding:4px;list-style:none">
<li><a href="#" id="ofertas">Ofertas</a></li><li><a href="#" id="nuevo">Novedades</a></li></ul></div></nav>
<h1 id="titulo">Inicio</h1>
<script>
const menu=document.getElementById('menu'),sub=document.getElementById('sub');
menu.addEventListener('mouseover',()=>{sub.hidden=false;});
menu.addEventListener('mouseleave',()=>{sub.hidden=true;});
document.getElementById('ofertas').addEventListener('click',e=>{e.preventDefault();document.getElementById('titulo').textContent='Ofertas de temporada';});
document.getElementById('nuevo').addEventListener('click',e=>{e.preventDefault();document.getElementById('titulo').textContent='Novedades';});
</script>`,
);

/** 12. Lista con scroll infinito dentro de un contenedor (no de la página). */
export const INFINITE = page(
  'Lista infinita',
  `<h1>Resultados</h1><div id="caja" style="height:300px;overflow:auto;border:1px solid #888"><ul id="lista"></ul><p id="cargando" hidden>Cargando…</p></div>
<script>
let n=0,cargas=0;const lista=document.getElementById('lista'),caja=document.getElementById('caja');
function mas(){if(cargas>=4)return;cargas++;const p=document.getElementById('cargando');p.hidden=false;
  setTimeout(()=>{for(let i=0;i<10;i++){n++;const li=document.createElement('li');li.style.padding='10px';li.textContent='Vuelo '+n+' — '+(20+n)+' €';lista.appendChild(li);}p.hidden=true;},400);}
caja.addEventListener('scroll',()=>{if(caja.scrollTop+caja.clientHeight>=caja.scrollHeight-20)mas();});
mas();
</script>`,
);

/** 13. Input de fichero oculto detrás de una etiqueta con estilo de botón. */
export const UPLOAD_HIDDEN = page(
  'Subir factura',
  `<h1>Facturas</h1><label for="fich" id="boton" style="padding:8px;border:1px solid #888;cursor:pointer">Subir factura</label>
<input id="fich" type="file" accept=".pdf" style="display:none">
<p id="subido" hidden></p>
<script>
document.getElementById('fich').addEventListener('change',e=>{const p=document.getElementById('subido');p.hidden=false;p.textContent='Recibida: '+(e.target.files[0]&&e.target.files[0].name||'');});
</script>`,
);

/** 14. Formulario dentro de shadow DOM (componente). */
export const SHADOW_FORM = page(
  'Sombra',
  `<h1>Registro</h1><mi-form></mi-form>
<script>
customElements.define('mi-form',class extends HTMLElement{connectedCallback(){const s=this.attachShadow({mode:'open'});
s.innerHTML='<label>Alias <input id="alias"></label> <button id="guardar" type="button">Guardar alias</button><p id="ok" hidden></p>';
s.getElementById('guardar').addEventListener('click',()=>{const p=s.getElementById('ok');p.hidden=false;p.textContent='Alias guardado: '+s.getElementById('alias').value;});}});
</script>`,
);

/** 15. Enlace que abre una pestaña nueva. */
export const NEW_TAB = page(
  'Con enlace',
  `<h1>Panel</h1><a id="doc" href="/documento" target="_blank">Abrir documento</a>`,
);
export const DOC_DEST = page(
  'Documento',
  '<h1>Documento de prueba</h1><p id="sec">Sección 3: condiciones</p>',
);

/** 16. Lista ordenable con drag and drop HTML5 nativo (draggable + dragstart/drop). */
export const DND_HTML5 = page(
  'Ordenar HTML5',
  `<h1>Cola</h1><ul id="lista" style="width:280px;padding:0;list-style:none">
<li draggable="true" data-id="a" style="padding:8px;border:1px solid #888;margin:4px;cursor:grab">Alfa</li>
<li draggable="true" data-id="b" style="padding:8px;border:1px solid #888;margin:4px;cursor:grab">Beta</li>
<li draggable="true" data-id="c" style="padding:8px;border:1px solid #888;margin:4px;cursor:grab">Gamma</li></ul>
<p id="orden"></p>
<script>
const lista=document.getElementById('lista');let src=null;
function orden(){document.getElementById('orden').textContent='Orden: '+[...lista.children].map(li=>li.dataset.id).join(',');}
lista.addEventListener('dragstart',e=>{src=e.target.closest('li');e.dataTransfer.setData('text/plain',src.dataset.id);e.dataTransfer.effectAllowed='move';});
lista.addEventListener('dragover',e=>{e.preventDefault();const over=e.target.closest('li');
  if(over&&src&&over!==src){const r=over.getBoundingClientRect();
    lista.insertBefore(src,e.clientY<r.top+r.height/2?over:over.nextSibling);}
  orden();});
lista.addEventListener('drop',e=>{e.preventDefault();orden();});
orden();
</script>`,
);

/** 17. Formulario de pago de PRUEBA dentro de un iframe de OTRO origen (segundo puerto). */
export const PAGO_HOST = page(
  'Checkout',
  `<h1>Checkout de prueba</h1><p>Total: 0,00 €</p><iframe id="pasarela" src="__PAGO__/pasarela" title="Pasarela" style="width:420px;height:200px"></iframe>`,
);
export const PASARELA = page(
  'Pasarela',
  `<label for="num">Número de tarjeta (prueba)</label><input id="num" inputmode="numeric">
<button id="pagar" type="button">Pagar (prueba)</button><p id="fin" hidden></p>
<script>
document.getElementById('pagar').addEventListener('click',()=>{const p=document.getElementById('fin');
  p.hidden=false;p.textContent='Pago aceptado (PRUEBA): '+document.getElementById('num').value;});
</script>`,
);

/** 18. Lista virtualizada: solo existen en el DOM las filas visibles. */
export const VIRTUAL = page(
  'Virtualizada',
  `<h1>Tabla grande</h1><div id="caja" style="height:300px;overflow:auto;border:1px solid #888;position:relative">
<div id="espacio" style="height:30000px"></div><div id="filas" style="position:absolute;top:0;left:0;right:0"></div></div>
<script>
const caja=document.getElementById('caja'),filas=document.getElementById('filas');
function pinta(){const y=caja.scrollTop;const ini=Math.max(0,Math.floor(y/30)-2);let html='';
  for(let i=ini;i<ini+14&&i<1000;i++){html+='<div style="position:absolute;top:'+i*30+'px;height:30px">Fila '+(i+1)+' de 1000</div>';}
  filas.innerHTML=html;}
caja.addEventListener('scroll',pinta);pinta();
</script>`,
);

/** 19. Combobox ARIA: las sugerencias llegan tarde y se eligen con teclado o clic. */
export const COMBO = page(
  'Ciudad',
  `<h1>Destino</h1><label for="ciu">Ciudad</label>
<input id="ciu" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="opciones" autocomplete="off">
<ul id="opciones" role="listbox" hidden style="border:1px solid #888;margin:0;padding:4px;list-style:none"></ul>
<p id="elegida" hidden></p>
<script>
const CIUDADES=['Logroño','Lugo','Lleida','León','Laredo','Madrid','Málaga'];
const ciu=document.getElementById('ciu'),ops=document.getElementById('opciones');let timer=null,activa=-1;
function elige(t){ciu.value=t;ops.hidden=true;ciu.setAttribute('aria-expanded','false');
  const p=document.getElementById('elegida');p.hidden=false;p.textContent='Destino: '+t;}
ciu.addEventListener('input',()=>{clearTimeout(timer);const q=ciu.value.toLowerCase();
  timer=setTimeout(()=>{const m=CIUDADES.filter(c=>c.toLowerCase().includes(q)&&q);activa=-1;
    if(!m.length){ops.hidden=true;ciu.setAttribute('aria-expanded','false');return;}
    ops.innerHTML=m.map(c=>'<li role="option" style="padding:4px;cursor:pointer">'+c+'</li>').join('');
    ops.hidden=false;ciu.setAttribute('aria-expanded','true');
    [...ops.children].forEach(li=>li.addEventListener('click',()=>elige(li.textContent)));},300);});
ciu.addEventListener('keydown',e=>{const items=[...ops.children];
  if(e.key==='ArrowDown'&&items.length){activa=Math.min(activa+1,items.length-1);}
  else if(e.key==='ArrowUp'&&items.length){activa=Math.max(activa-1,0);}
  else if(e.key==='Enter'&&activa>=0){elige(items[activa].textContent);return;}
  else return;
  e.preventDefault();items.forEach((li,i)=>li.style.background=i===activa?'#cde':'');});
</script>`,
);

/** 20. Exportación CSV: el botón genera un blob y dispara la descarga. */
export const EXPORTAR = page(
  'Exportar',
  `<h1>Informe</h1><button id="csv" type="button">Exportar CSV</button>
<script>
document.getElementById('csv').addEventListener('click',()=>{
  const blob=new Blob(['producto,precio\\nraton,25\\nteclado,60\\n'],{type:'text/csv'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='informe.csv';
  document.body.appendChild(a);a.click();a.remove();});
</script>`,
);

/** 21. Diálogo de confirmación (<dialog>) antes de una acción destructiva de PRUEBA. */
export const CONFIRMAR = page(
  'Confirmación',
  `<h1>Ajustes</h1><p id="estado">Cuenta de prueba activa</p>
<button id="borrar" type="button">Eliminar cuenta (prueba)</button>
<dialog id="dlg"><p>¿Seguro? Esta acción de prueba no se puede deshacer.</p>
<button id="no" type="button">Cancelar</button><button id="si" type="button">Sí, eliminar</button></dialog>
<script>
const dlg=document.getElementById('dlg');
document.getElementById('borrar').addEventListener('click',()=>dlg.showModal());
document.getElementById('no').addEventListener('click',()=>dlg.close());
document.getElementById('si').addEventListener('click',()=>{dlg.close();document.getElementById('estado').textContent='Cuenta de prueba eliminada';});
</script>`,
);

/** 22. Tabla que se ordena al pulsar la cabecera. */
export const TABLA_ORDEN = page(
  'Tabla ordenable',
  `<h1>Productos</h1><table id="t"><thead><tr><th id="col-nombre">Nombre</th><th id="col-precio">Precio</th></tr></thead><tbody></tbody></table>
<script>
const DATOS=[['Ratón',25],['Monitor',180],['Teclado',60]];let asc=true;
const tb=document.querySelector('#t tbody');
function pinta(d){tb.innerHTML=d.map(r=>'<tr><td>'+r[0]+'</td><td>'+r[1]+'</td></tr>').join('');}
document.getElementById('col-precio').addEventListener('click',()=>{
  asc=!asc;pinta([...DATOS].sort((a,b)=>asc?a[1]-b[1]:b[1]-a[1]));});
pinta(DATOS);
</script>`,
);

/** 23. Carrito ficticio: dos productos, cantidad y total. */
export const CARRITO = page(
  'Tienda',
  `<h1>Tienda</h1>
<div class="prod"><span>Ratón — 25 €</span><button class="add" data-n="Ratón" data-p="25" type="button">Añadir Ratón</button></div>
<div class="prod"><span>Teclado — 60 €</span><button class="add" data-n="Teclado" data-p="60" type="button">Añadir Teclado</button></div>
<p id="total">Total: 0 € (0 artículos)</p>
<script>
let n=0,t=0;
for(const b of document.querySelectorAll('.add'))b.addEventListener('click',()=>{
  n++;t+=Number(b.dataset.p);
  document.getElementById('total').textContent='Total: '+t+' € ('+n+' artículos)';});
</script>`,
);

/** 24. Búsqueda con Enter que lleva a otra página y resultado clicable. */
export const BUSCADOR = page(
  'Buscador',
  `<h1>Biblioteca</h1><label for="q">Buscar libro</label><input id="q">
<script>
document.getElementById('q').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&e.target.value.trim())location.href='/resultados?q='+encodeURIComponent(e.target.value.trim());});
</script>`,
);
export const RESULTADOS = page(
  'Resultados',
  `<h1>Resultados</h1><ul><li><a href="/ficha-libro">El nombre de la rosa</a></li><li><a href="/ficha-libro">La sombra del viento</a></li></ul>`,
);
export const FICHA_LIBRO = page(
  'Ficha',
  '<h1>Ficha del libro</h1><p id="disp">Disponible en sala</p>',
);

/** 25. Botón deshabilitado hasta que el formulario es válido. */
export const VALIDACION = page(
  'Alta',
  `<h1>Alta</h1><label for="em">Email</label><input id="em" type="email">
<label for="ed">Edad</label><input id="ed" inputmode="numeric">
<button id="crear" type="button" disabled>Crear cuenta</button><p id="ok" hidden>Cuenta creada</p>
<script>
const em=document.getElementById('em'),ed=document.getElementById('ed'),b=document.getElementById('crear');
function revisa(){b.disabled=!(em.checkValidity()&&em.value&&Number(ed.value)>=18);}
em.addEventListener('input',revisa);ed.addEventListener('input',revisa);
b.addEventListener('click',()=>{document.getElementById('ok').hidden=false;});
</script>`,
);

/** 26. Contenido que aparece tarde (skeleton de 2 s). */
export const TARDE = page(
  'Carga lenta',
  `<h1>Panel</h1><div id="zona"><p>Cargando datos…</p></div>
<script>
setTimeout(()=>{document.getElementById('zona').innerHTML='<p id="dato">Saldo disponible: 1.234 €</p>';},2000);
</script>`,
);

/** 27. El objetivo se mueve al hacer hover sobre otro elemento (acordeón que empuja). */
export const OBJETIVO_MOVIL = page(
  'Lista que crece',
  `<h1>Categorías</h1>
<div id="c1" style="border:1px solid #888;padding:6px">Hogar</div>
<div id="sub1" hidden style="padding:6px">Lámparas, mesas y sillas de todo tipo para la casa.</div>
<div id="c2" style="border:1px solid #888;padding:6px">Jardín</div>
<p id="elegida" hidden></p>
<script>
const c1=document.getElementById('c1'),sub1=document.getElementById('sub1');
c1.addEventListener('mouseover',()=>{sub1.hidden=false;});
c1.addEventListener('mouseleave',()=>{sub1.hidden=true;});
document.getElementById('c2').addEventListener('click',()=>{const p=document.getElementById('elegida');p.hidden=false;p.textContent='Categoría: Jardín';});
</script>`,
);

/** 28. Botón que solo tiene un icono SVG (nombre por aria-label). */
export const BOTON_ICONO = page(
  'Iconos',
  `<h1>Reproductor</h1>
<button id="play" type="button" aria-label="Reproducir"><svg width="24" height="24"><path d="M8 5v14l11-7z"/></svg></button>
<p id="estado">Parado</p>
<script>
document.getElementById('play').addEventListener('click',()=>{document.getElementById('estado').textContent='Sonando';});
</script>`,
);

/** 29. Iframe dentro de iframe (mismo origen): el campo vive dos niveles abajo. */
export const NIDO_1 = page(
  'Nivel 1',
  `<h1>Nivel 1</h1><iframe src="/nido-2" title="nivel2" style="width:420px;height:240px"></iframe>`,
);
export const NIDO_2 = page(
  'Nivel 2',
  `<iframe src="/nido-3" title="nivel3" style="width:380px;height:200px"></iframe>`,
);
export const NIDO_3 = page(
  'Nivel 3',
  `<label for="cod">Código postal</label><input id="cod" inputmode="numeric"><button id="ok" type="button">Validar código</button><p id="r" hidden></p>
<script>document.getElementById('ok').addEventListener('click',()=>{const r=document.getElementById('r');r.hidden=false;r.textContent='Código válido: '+document.getElementById('cod').value;});</script>`,
);

/** 30. Shadow DOM anidado: un componente dentro del shadow root de otro. */
export const SOMBRA_NIDO = page(
  'Sombra anidada',
  `<h1>Panel</h1><mi-panel></mi-panel>
<script>
customElements.define('mi-inner',class extends HTMLElement{connectedCallback(){const s=this.attachShadow({mode:'open'});
s.innerHTML='<label>Nombre interno <input id="nom"></label> <button id="g" type="button">Guardar interno</button><p id="ok" hidden></p>';
s.getElementById('g').addEventListener('click',()=>{const p=s.getElementById('ok');p.hidden=false;p.textContent='Interno: '+s.getElementById('nom').value;});}});
customElements.define('mi-panel',class extends HTMLElement{connectedCallback(){const s=this.attachShadow({mode:'open'});
s.innerHTML='<p>Exterior</p><mi-inner></mi-inner>';}});
</script>`,
);

/** 31. Menú con dos niveles de hover: Productos → Ofertas → Ver ofertas. */
export const HOVER_CADENA = page(
  'Menú multinivel',
  `<nav><div class="m" id="m1"><button type="button">Productos</button>
<div class="s" id="s1" hidden><div class="m" id="m2"><button type="button">Ofertas</button>
<div class="s" id="s2" hidden><a href="#" id="ver">Ver ofertas</a></div></div></div></div></nav>
<h1 id="titulo">Inicio</h1>
<style>.s{position:absolute;background:#fff;border:1px solid #888;padding:6px}</style>
<script>
for(const[a,b]of[['m1','s1'],['m2','s2']]){const m=document.getElementById(a),s=document.getElementById(b);
  m.addEventListener('mouseover',()=>{s.hidden=false;});m.addEventListener('mouseleave',()=>{s.hidden=true;});}
document.getElementById('ver').addEventListener('click',e=>{e.preventDefault();document.getElementById('titulo').textContent='Ofertas de la semana';});
</script>`,
);

/** 32. Grupo de radios y textarea multilínea. */
export const RADIOS = page(
  'Preferencias',
  `<h1>Envío</h1>
<label><input type="radio" name="env" value="normal"> Envío normal</label>
<label><input type="radio" name="env" value="express"> Envío express</label>
<label for="nota">Nota</label><textarea id="nota" rows="3"></textarea>
<button id="guardar" type="button">Guardar preferencias</button><p id="r" hidden></p>
<script>
document.getElementById('guardar').addEventListener('click',()=>{
  const v=document.querySelector('input[name=env]:checked');
  const r=document.getElementById('r');r.hidden=false;
  r.textContent='Preferido: '+(v?v.value:'ninguno')+' / nota: '+document.getElementById('nota').value;});
</script>`,
);

/** 33. Corrección asíncrona: la página reformatea el valor ~150 ms después (debounce). */
export const CORRECCION_ASYNC = page(
  'IBAN',
  `<h1>Transferencia de prueba</h1><label for="iban">IBAN de prueba</label><input id="iban" autocomplete="off">
<script>
let t=null;const el=document.getElementById('iban');
el.addEventListener('input',()=>{clearTimeout(t);const v=el.value.replace(/s/g,'');
  t=setTimeout(()=>{el.value=v.replace(/(.{4})/g,'$1 ').trim();},150);});
</script>`,
);

export const ROUTES: Record<string, string> = {
  '/correccion': CORRECCION_ASYNC,
  '/calendario': DATE_PICKER,
  '/deslizador': SLIDER,
  '/ordenar': DRAG_SORT,
  '/menu-hover': HOVER_MENU,
  '/infinito': INFINITE,
  '/subida': UPLOAD_HIDDEN,
  '/sombra': SHADOW_FORM,
  '/pestana': NEW_TAB,
  '/documento': DOC_DEST,
  '/soltar-html5': DND_HTML5,
  '/pago': PAGO_HOST,
  '/pasarela': PASARELA,
  '/virtualizada': VIRTUAL,
  '/combo': COMBO,
  '/exportar': EXPORTAR,
  '/confirmar': CONFIRMAR,
  '/tabla': TABLA_ORDEN,
  '/carrito': CARRITO,
  '/buscador': BUSCADOR,
  '/resultados': RESULTADOS,
  '/ficha-libro': FICHA_LIBRO,
  '/validacion': VALIDACION,
  '/tarde': TARDE,
  '/objetivo-movil': OBJETIVO_MOVIL,
  '/icono': BOTON_ICONO,
  '/nido-1': NIDO_1,
  '/nido-2': NIDO_2,
  '/nido-3': NIDO_3,
  '/sombra-nido': SOMBRA_NIDO,
  '/hover-cadena': HOVER_CADENA,
  '/radios': RADIOS,
  '/fecha-nativa': DATE_NATIVE,
  '/cookies': COOKIES_FORM,
  '/login': LOGIN,
  '/cuenta': CUENTA,
  '/asistente': WIZARD,
  '/select': SELECT,
  '/iframe': IFRAME_HOST,
  '/marco': IFRAME_INNER,
  '/mascara': MASKED_DATE,
};
