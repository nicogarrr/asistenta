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

export const ROUTES: Record<string, string> = {
  '/calendario': DATE_PICKER,
  '/deslizador': SLIDER,
  '/ordenar': DRAG_SORT,
  '/menu-hover': HOVER_MENU,
  '/infinito': INFINITE,
  '/subida': UPLOAD_HIDDEN,
  '/sombra': SHADOW_FORM,
  '/pestana': NEW_TAB,
  '/documento': DOC_DEST,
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
