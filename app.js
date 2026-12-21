/* TAG Terreno – Plan Infra · Aplicación móvil (PWA). Módulo 1: Seguimiento de TAG.
 *
 * Mismo mecanismo que Control Suministros y Materiales SAP:
 *  - Todo registro (fotos, «En Proceso», cierre, TAG nuevo) entra primero a una cola LOCAL con un ID de origen único.
 *    Sin señal queda PENDIENTE DE ENVÍO y se reintenta solo. Google descarta IDs repetidos (no duplica).
 *  - Las fotos se reducen en el teléfono y se guardan en IndexedDB hasta que Google confirma que las recibió.
 *  - Estados honestos: Guardado en el teléfono → Recibido por Google (por aplicar) → Aplicado en Plan Infra / Rechazado.
 *  - Los pendientes de un usuario solo se envían con la sesión de ese mismo usuario.
 *  - No hay tokens privados en este código: solo la URL pública del Apps Script (config.js).
 */
(function () {
  'use strict';

  const VERSION = 'tt-v12';
  const API = (window.TT_CONFIG || {}).API_URL || '';
  const K = { ses: 'tt_sesion', cat: 'tt_catalogo', cola: 'tt_cola', disp: 'tt_dispositivo', ult: 'tt_ultimo_usuario', hist: 'tt_historial_', bor: 'tt_borrador_nuevo', vista: 'tt_vista_lista', abiertos: 'tt_arbol_abiertos', insp: 'tt_inspeccion_borrador', vistaAct: 'tt_vista_actual', destFoto: 'tt_destino_foto', ubk: 'tt_ubic_actual' };
  const $ = (id) => document.getElementById(id);
  const st = { sesion: null, cat: null, tag: null, sinc: false, filtro: { st: 'ot', q: '', estado: '', crit: '' }, pagina: 60,
    fotosCierre: [], fotosNuevo: [], fotosTag: [], fotosServidor: {}, ub: { k: '', modo: '', q: '' }, ubNuevas: [], ubRemotas: {}, ubQuitadas: new Set(), vista: 'arbol', abiertos: new Set(), plan: { tab: 'semana', dia: '' }, pr: null };
  const TIPO_TXT = { foto: 'Fotos', estado: 'En Proceso', cierre: 'Cierre', nuevo: 'Nuevo TAG', plan: 'Programación', estado_ot: 'Cambio de estado', tag_editar: 'Modificar TAG', inspeccion: 'Inspección infraestructura',
    ubic_nueva: 'Ubicación nueva', ubic_editar: 'Modificar ubicación', ubic_foto: 'Fotos de ubicación', ubic_foto_quitar: 'Quitar foto' };
  const EST_TXT = {
    guardado: ['Guardado en el teléfono', 'pend'], pendiente: ['Pendiente de envío', 'pend'],
    pendiente_aplicar: ['Recibido por Google · por aplicar en Plan Infra', 'pend'],
    aplicado: ['Aplicado en Plan Infra', 'ok'], rechazado: ['Rechazado en Plan Infra', 'rech'],
    rechazado_google: ['Rechazado por el servidor', 'rech'],
  };
  const ORDEN_CRIT = { Critica: 0, Mayor: 1, Menor: 2 };
  const MAX_LADO = 1600, CALIDAD = 0.72, MINI_LADO = 220, MAX_FOTOS = 8;

  // ── Almacenamiento local (con respaldo en memoria si el navegador no deja guardar) ──
  const memoria = {};
  const leer = (k, def) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : (k in memoria ? memoria[k] : def); } catch (e) { return k in memoria ? memoria[k] : def; } };
  const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); delete memoria[k]; return true; } catch (e) { memoria[k] = v; return false; } };
  const borrar = (k) => { delete memoria[k]; try { localStorage.removeItem(k); } catch (e) { /* nada */ } };
  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p2 = (n) => String(n).padStart(2, '0');
  function dispositivo() { let d = leer(K.disp, ''); if (!d) { d = 'Tel-' + uuid().slice(0, 8); guardar(K.disp, d); } return d; }
  function ahoraIso() { const d = new Date(); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()); }
  function hoyIso() { return ahoraIso().slice(0, 10); }
  function fechaCorta(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '-' + m[2] + '-' + m[1] : String(iso || ''); }

  // ── Fotos en IndexedDB (las grandes no caben en localStorage) ──
  let dbp = null;
  function idb() {
    if (!dbp) dbp = new Promise((ok, mal) => {
      if (!window.indexedDB) { mal(new Error('sin IndexedDB')); return; }
      const r = indexedDB.open('tag_terreno', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('fotos');
      r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
    });
    return dbp;
  }
  const fotosMem = {};
  async function fotoGuardar(id, v) { try { const db = await idb(); await new Promise((ok, mal) => { const t = db.transaction('fotos', 'readwrite'); t.objectStore('fotos').put(v, id); t.oncomplete = ok; t.onerror = () => mal(t.error); }); return true; } catch (e) { fotosMem[id] = v; return false; } }
  async function fotoLeer(id) { if (fotosMem[id]) return fotosMem[id]; try { const db = await idb(); return await new Promise((ok, mal) => { const r = db.transaction('fotos').objectStore('fotos').get(id); r.onsuccess = () => ok(r.result || null); r.onerror = () => mal(r.error); }); } catch (e) { return null; } }
  async function fotoBorrar(id) { delete fotosMem[id]; try { const db = await idb(); db.transaction('fotos', 'readwrite').objectStore('fotos').delete(id); } catch (e) { /* nada */ } }

  function cargarImagen(file) {
    return new Promise((ok, mal) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); ok(img); };
      img.onerror = () => { URL.revokeObjectURL(url); mal(new Error('No se pudo leer la imagen.')); };
      img.src = url;
    });
  }
  function reducir(img, lado, calidad) {
    const an = img.naturalWidth || img.width, al = img.naturalHeight || img.height;
    const f = Math.min(1, lado / Math.max(an, al));
    const c = document.createElement('canvas');
    c.width = Math.round(an * f); c.height = Math.round(al * f);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { url: c.toDataURL('image/jpeg', calidad), canvas: c };
  }
  /** Reduce la foto (≈ 300 KB) y crea su miniatura; queda en IndexedDB hasta que Google la recibe. */
  async function procesarFoto(file, momento) {
    const img = await cargarImagen(file);
    const g = reducir(img, MAX_LADO, CALIDAD);                 // la foto original (12 MP o más) se decodifica una sola vez
    const grande = g.url, mini = reducir(g.canvas, MINI_LADO, 0.6).url;
    img.src = ''; g.canvas.width = g.canvas.height = 1;
    const foto = { foto_id: uuid(), momento: momento, mini: mini, subida: false };
    await fotoGuardar(foto.foto_id, { datos: grande.split(',')[1], mini: mini });
    return foto;
  }
  let destinoFotos = null;
  function pedirFotos(camara, destino) { destinoFotos = destino; const i = camara ? $('in-camara') : $('in-galeria'); i.value = ''; i.click(); }
  /** Si el celular cerró la página mientras estaba la cámara abierta, la foto llega a una página recién abierta:
   *  el destino (ítem de la inspección) se recupera de lo guardado antes de abrir la cámara. */
  async function destinoRecuperado() {
    const dest = leer(K.destFoto, '') || '', mu = /^ubf:(.+)$/.exec(dest), m = /^insp:(\d+)$/.exec(dest);
    if (mu) {
      for (let i = 0; i < 30 && !st.sesion; i++) await new Promise((ok) => setTimeout(ok, 100));
      if (!st.sesion || st.sesion.cambiar) return null;
      st.ub.k = mu[1]; if ($('v-ubic-fotos').hidden) ir('ubic-fotos');
      return { lista: st.ubNuevas, momento: 'otro', estado: 'ufo-estado', pintar: subirFotosUb };
    }
    if (!m) return null;
    for (let i = 0; i < 30 && !st.sesion; i++) await new Promise((ok) => setTimeout(ok, 100));
    if (!st.sesion || st.sesion.cambiar) return null;
    if ($('v-inspeccion').hidden) ir('inspeccion');
    const n = Number(m[1]), it = st.insp && st.insp.items[n];
    if (!it) return null;
    const pintar = () => { pintarSelector('ifo-' + n, it.f, 'otro', 'Evidencia', 'q-estado', guardarInsp, 'insp:' + n); guardarInsp(); };
    return { lista: it.f, momento: 'otro', estado: 'q-estado', pintar: pintar };
  }
  async function fotosElegidas(ev) {
    const files = Array.from(ev.target.files || []); let d = destinoFotos; destinoFotos = null;
    if (!files.length) return;
    if (!d) d = await destinoRecuperado();
    borrar(K.destFoto);
    if (!d) return;
    d.estado && estado(d.estado, 'enviando', 'Preparando ' + files.length + ' foto(s)…');
    try {
      for (const f of files) {
        if (d.lista.length >= MAX_FOTOS) { alert('Máximo ' + MAX_FOTOS + ' fotos por registro.'); break; }
        d.lista.push(await procesarFoto(f, d.momento));
      }
      d.estado && estado(d.estado, '');
    } catch (e) { d.estado && estado(d.estado, 'error', 'No se pudo preparar la foto.', e.message); }
    d.pintar();
  }
  function pintarSelector(cont, lista, momento, etiqueta, estadoId, alCambiar, clave) {
    const c = $(cont);
    const repintar = () => { pintarSelector(cont, lista, momento, etiqueta, estadoId, alCambiar, clave); if (alCambiar) alCambiar(); };
    c.innerHTML = lista.map((f, i) => '<div class="ft"><img src="' + f.mini + '" alt=""><span>' + esc(etiqueta) + '</span><span class="x" data-quitar="' + i + '">✕</span></div>').join('') +
      (lista.length < MAX_FOTOS ? '<button type="button" class="ft add" data-cam="1"><div><b>📷</b>Cámara</div></button><button type="button" class="ft add" data-cam="0"><div><b>🖼</b>Galería</div></button>' : '');
    c.querySelectorAll('[data-quitar]').forEach((b) => b.addEventListener('click', () => { const f = lista.splice(Number(b.dataset.quitar), 1)[0]; if (f) fotoBorrar(f.foto_id); repintar(); }));
    c.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => { if (clave) guardar(K.destFoto, clave); pedirFotos(b.dataset.cam === '1', { lista: lista, momento: momento, estado: estadoId, pintar: repintar }); }));
  }

  // ── Comunicación con Apps Script (text/plain: sin consulta previa CORS) ──
  async function api(accion, datos, espera) {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(API)) throw new Error('Falta configurar la URL del servidor (config.js).');
    const cuerpo = Object.assign({ accion: accion }, datos || {});
    if (st.sesion) cuerpo.token = st.sesion.token;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), espera || 45000);
    try {
      const r = await fetch(API, { method: 'POST', body: JSON.stringify(cuerpo), redirect: 'follow', signal: ctrl.signal });
      if (!r.ok) throw new Error('El servidor respondió HTTP ' + r.status + '.');
      const j = await r.json();
      if (j && j.codigo === 'SESION' && accion !== 'login') sesionVencida(j.error);
      return j;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('El servidor no respondió a tiempo.');
      if (!navigator.onLine) throw new Error('Sin conexión a Internet.');
      if (e instanceof TypeError) throw new Error('No se pudo conectar con el servidor.');
      throw e;
    } finally { clearTimeout(t); }
  }

  // ── Vistas ──
  function ir(vista) {
    document.querySelectorAll('.vista').forEach((v) => { v.hidden = v.id !== 'v-' + vista; });
    window.scrollTo(0, 0);
    guardar(K.vistaAct, vista === 'inspeccion' || vista === 'ubic-fotos' ? vista : '');
    if (vista === 'ubic-fotos') guardar(K.ubk, st.ub.k);
    if (vista === 'inicio') pintarInicio();
    if (vista === 'lista') pintarLista();
    if (vista === 'nuevo') abrirNuevo();
    if (vista === 'plan') { if (!st.plan.dia) st.plan.dia = hoyIso(); pintarPlan(); }
    if (vista === 'inspeccion') abrirInsp();
    if (vista === 'ubic') pintarUb();
    if (vista === 'ubic-fotos') abrirFotosUb();
    if (vista === 'historial') cargarHistorial();
    if (vista === 'pendientes') pintarPendientes();
    if (vista === 'cuenta') { $('u-usuario').textContent = st.sesion ? st.sesion.usuario : ''; $('u-disp').textContent = dispositivo(); }
  }
  function estado(id, tipo, msg, detalle) {
    const e = $(id); if (!e) return;
    e.className = 'estado' + (tipo ? ' visible ' + tipo : '');
    e.innerHTML = tipo ? esc(msg) + (detalle ? '<span class="detalle">' + esc(detalle) + '</span>' : '') : '';
  }
  function conexion() { const c = $('conexion'); c.textContent = navigator.onLine ? 'EN LÍNEA' : 'SIN CONEXIÓN'; c.classList.toggle('off', !navigator.onLine); }

  // ── Sesión ──
  function sesionVencida(msg) {
    st.sesion = null; borrar(K.ses);
    ir('login');
    estado('l-estado', 'pendiente', msg || 'Tu sesión venció.', 'Ingresa de nuevo. Los registros pendientes se conservan en este teléfono.');
  }
  async function ingresar(ev) {
    ev.preventDefault();
    const usuario = $('l-usuario').value.trim().toLowerCase(), codigo = $('l-codigo').value;
    if (!usuario || !codigo) { estado('l-estado', 'error', 'Ingresa tu usuario y tu clave.'); return; }
    estado('l-estado', 'enviando', 'Verificando…');
    try {
      const r = await api('login', { usuario: usuario, codigo: codigo, dispositivo: dispositivo() });
      if (!r.ok) { estado('l-estado', 'error', r.error || 'No se pudo ingresar.'); return; }
      st.sesion = { token: r.token, usuario: r.usuario, nombre: r.nombre, rol: r.rol, modulos: r.modulos || ['tag'], cambiar: r.cambiar };
      guardar(K.ses, st.sesion); guardar(K.ult, r.usuario);
      $('l-codigo').value = ''; estado('l-estado', '');
      if (r.cambiar) { ir('definir'); return; }
      ir('inicio'); await cargarCatalogo(); pintarInicio(); sincronizar();
    } catch (e) { estado('l-estado', 'error', 'No se pudo ingresar.', e.message); }
  }
  async function definirCodigo(ev) {
    ev.preventDefault();
    const n = $('d-nuevo').value, r2 = $('d-repetir').value;
    if (n.length < 6) { estado('d-estado', 'error', 'La clave debe tener al menos 6 caracteres.'); return; }
    if (n !== r2) { estado('d-estado', 'error', 'Las claves no coinciden.'); return; }
    try {
      const r = await api('definirCodigo', { nuevo: n });
      if (!r.ok) { estado('d-estado', 'error', r.error); return; }
      st.sesion.cambiar = false; guardar(K.ses, st.sesion); $('d-nuevo').value = $('d-repetir').value = '';
      ir('inicio'); await cargarCatalogo(); pintarInicio(); sincronizar();
    } catch (e) { estado('d-estado', 'error', 'No se pudo guardar.', e.message); }
  }
  async function salir() {
    const mios = misPendientes().length;
    if (mios && !confirm('Tienes ' + mios + ' registro(s) sin enviar. Se conservan en el teléfono y se enviarán cuando vuelvas a ingresar. ¿Cerrar sesión?')) return;
    try { await api('salir', {}, 10000); } catch (e) { /* sin conexión: igual se cierra localmente */ }
    st.sesion = null; borrar(K.ses); borrar(K.cat); st.cat = null; ir('login');
  }

  // ── Datos publicados por Plan Infra ──
  async function cargarCatalogo() {
    try {
      const r = await api('catalogo', {});
      if (r.ok) {
        st.cat = r.catalogo; st.nombresArbol = null; guardar(K.cat, st.cat);
        if (st.cat.modulos && st.sesion) { st.sesion.modulos = st.cat.modulos; guardar(K.ses, st.sesion); }   // módulos nuevos sin volver a ingresar
        return true;
      }
      estado('x-estado', 'error', r.error || 'No se pudieron obtener los TAG.');
    } catch (e) { st.cat = st.cat || leer(K.cat, null); }
    return false;
  }
  function tags() { return (st.cat && st.cat.tags) || []; }
  function pintarInicio() {
    if (!st.sesion) return;
    $('i-nombre').textContent = st.sesion.nombre;
    $('i-rol').textContent = st.sesion.rol === 'supervisor' ? 'SUPERVISOR' : 'TÉCNICO';
    const n = (s) => tags().filter((t) => pestanaDe(t) === s).length;
    $('i-n-pend').textContent = st.cat ? n('ot') : '–';
    $('i-n-proc').textContent = st.cat ? n('ee') : '–';
    $('i-n-prog').textContent = st.cat ? n('sin') : '–';
    $('i-datos').textContent = st.cat ? 'Datos de Plan Infra al ' + String(st.cat.publicado || '—').replace('T', ' ') + ' · ' + tags().length + ' TAG abiertos'
      : 'Sin datos todavía. Toca «Actualizar datos» con conexión.';
    const h = $('i-hoja'); if (st.cat && st.cat.hoja) { h.href = st.cat.hoja; h.classList.remove('oculto'); } else h.classList.add('oculto');
    const bq = leer(K.insp, null); $('i-insp-res').textContent = bq && bq.uid === st.sesion.usuario ? 'Borrador en curso' : '';
    const nUb = misPendientes().filter((x) => String(x.tipo).indexOf('ubic_') === 0).length; $('i-ubic-res').textContent = nUb ? nUb + ' cambio(s) por enviar' : (bq && bq.uid === st.sesion.usuario ? 'Inspección en borrador' : '');
    const p = misPendientes().length; $('i-pend').textContent = p ? String(p) : '';
    document.querySelectorAll('[data-modulo]').forEach((m) => { m.hidden = (st.sesion.modulos || ['tag']).indexOf(m.dataset.modulo) === -1; });
    const ip = $('i-plan'); ip.classList.toggle('oculto', !(esSup() && planif()));
    if (esSup() && planif()) { const hoy = franjasDia(hoyIso()); const pers = new Set(); hoy.forEach((f) => quienesDe(f).forEach((e) => pers.add(e.k || e.n)));
      $('i-plan-res').textContent = 'Hoy: ' + hoy.length + ' trabajo' + (hoy.length === 1 ? '' : 's') + (pers.size ? ' · ' + pers.size + ' persona' + (pers.size === 1 ? '' : 's') : ''); }
  }

  // ── Lista de TAG ──
  function claseEstado(s) { return s === 'En Proceso' ? 'proc' : s === 'Programada' ? 'prog' : s === 'Realizada' ? 'ok' : ''; }
  function movilDe(t) {
    const nombre = (tipo, a) => tipo === 'tag_editar' ? 'Modificación' : tipo === 'cierre' ? 'Cierre' : tipo === 'estado_ot' ? 'Cambio a «' + (a || '') + '»' : 'En Proceso';
    const local = misPendientes().filter((x) => x.tag === t.tag && x.id === t.id && ['cierre', 'estado', 'estado_ot', 'tag_editar'].includes(x.tipo)).pop();
    if (local) return { tipo: local.tipo, txt: nombre(local.tipo, (local.datos || {}).a_nombre) + ' guardado en el teléfono' };
    if (t.movil) return { tipo: t.movil.tipo, txt: nombre(t.movil.tipo, t.movil.a_nombre) + ' enviado por ' + t.movil.nombre + (t.movil.tipo === 'estado_ot' || t.movil.tipo === 'tag_editar' ? ' · se aplica al sincronizar' : ' · por aplicar') };
    return null;
  }
  /** Pestaña de Plan Infra (OT / OT EE / Sin OT); con datos de un servidor anterior se deduce de si tiene OT. */
  function pestanaDe(t) { return t.pestana || (t.ot ? 'ot' : 'sin'); }
  function badgeEstado(t) {
    return '<span class="est-ot" style="background:' + esc(t.estado_color || '#5B6878') + '">' + esc(t.estado_ot || t.status_sp || '') + '</span>';
  }
  function rutaTexto(t) {
    if (!st.nombresArbol) { st.nombresArbol = {}; ((st.cat && st.cat.arbol) || []).forEach((n) => { st.nombresArbol[n.k] = n.n; }); }
    return String(t.ruta || '').split('>').map((k) => st.nombresArbol[k] || '').join(' ');
  }
  function filtrados() {
    const f = st.filtro, q = f.q.toLowerCase();
    return tags().filter((t) => (!f.st || pestanaDe(t) === f.st) && (!f.estado || t.estado_ot === f.estado) && (!f.crit || t.criticidad === f.crit) &&
      (!q || [t.tag, t.actividad, t.ubicacion, t.sub_ubicacion, t.observacion, t.zona, rutaTexto(t)].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (Number(a.orden) || 1e9) - (Number(b.orden) || 1e9));   // mismo orden de la lista de OT de Plan Infra
  }
  function pintarLista() {
    const sel = $('t-estado'), actual = st.filtro.estado;
    const enPestana = tags().filter((t) => !st.filtro.st || pestanaDe(t) === st.filtro.st);
    const estados = [...new Set(enPestana.map((t) => t.estado_ot).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">Estado: Todos</option>' + estados.map((p) => '<option' + (p === actual ? ' selected' : '') + '>' + esc(p) + '</option>').join('');
    ['ot', 'ee', 'sin'].forEach((p) => { $('c-' + p).textContent = st.cat ? '(' + tags().filter((t) => pestanaDe(t) === p).length + ')' : ''; });
    document.querySelectorAll('#t-chips .ch').forEach((c) => c.classList.toggle('on', c.dataset.st === st.filtro.st));
    if (!st.cat) { $('t-lista').innerHTML = '<p class="vacio">Sin datos. Vuelve al inicio y toca «Actualizar datos» con conexión.</p>'; $('t-total').textContent = ''; return; }
    const lista = filtrados();
    const arbol = st.vista === 'arbol' && ((st.cat && st.cat.arbol) || []).length;
    document.querySelectorAll('#t-vista button').forEach((b) => b.classList.toggle('activo', b.dataset.vista === (arbol ? 'arbol' : 'lista')));
    $('t-total').textContent = lista.length + ' TAG · ' + (arbol ? 'por ubicación (como Órdenes de Trabajo)' : 'más críticos primero');
    if (arbol) { pintarArbol(lista); $('t-mas').classList.add('oculto'); }
    else {
      $('t-lista').innerHTML = lista.slice(0, st.pagina).map(tarjetaTag).join('') || '<p class="vacio">No hay TAG con esos filtros.</p>';
      $('t-mas').classList.toggle('oculto', lista.length <= st.pagina);
    }
    document.querySelectorAll('#t-lista [data-tag]').forEach((b) => b.addEventListener('click', () => { st.volverPlan = false; abrirTag(b.dataset.tag, Number(b.dataset.id)); }));
  }
  function tarjetaTag(t) {
    const m = movilDe(t);
    return '<button type="button" class="tg" style="border-left-color:' + esc(t.estado_color || '#8A5A00') + '" data-tag="' + esc(t.tag) + '" data-id="' + esc(t.id) + '">' +
      '<span class="l1"><span class="num">' + esc(t.tag || 'Sin TAG') + '</span>' + (t.criticidad ? '<span class="crit ' + esc(t.criticidad.toLowerCase()) + '">' + esc(t.criticidad) + '</span>' : '') + '</span>' +
      '<span class="act">' + esc(t.actividad) + '</span>' +
      '<span class="s">' + esc([t.ubicacion, t.sub_ubicacion].filter(Boolean).join(' › ')) + '</span>' +
      (m ? '<span class="s" style="color:var(--ambar);font-weight:700">⏳ ' + esc(m.txt) + '</span>' : '') +
      '<span class="pie2"><span>' + esc(t.folio || ('Levantado ' + fechaCorta(t.levantamiento))) + '</span><span>📷 ' + (t.fotos || 0) + ' · ' + badgeEstado(t) + '</span></span></button>';
  }

  // ── Árbol de ubicaciones (el mismo de «Ubicaciones» que usa la lista de OT de Plan Infra) ──
  function pintarArbol(lista) {
    const nodos = {}, raices = [];
    (st.cat.arbol || []).forEach((n) => { nodos[n.k] = { k: n.k, n: n.n, l: n.l, hijos: [], tags: [] }; });
    (st.cat.arbol || []).forEach((n) => { if (n.p && nodos[n.p]) nodos[n.p].hijos.push(nodos[n.k]); else raices.push(nodos[n.k]); });
    const sin = { k: 'sin', n: 'Sin clasificar', l: 'sin', hijos: [], tags: [] };
    lista.forEach((t) => { const r = String(t.ruta || '').split('>'); const nodo = nodos[r[r.length - 1]]; (nodo || sin).tags.push(t); });
    const contar = (nodo) => {
      const c = { total: nodo.tags.length, Pendiente: 0, 'En Proceso': 0, Programada: 0, Critica: 0, Mayor: 0, Menor: 0 };
      const sumar = (t) => { if (c[t.status_sp] !== undefined) c[t.status_sp]++; if (c[t.criticidad] !== undefined) c[t.criticidad]++; };
      nodo.tags.forEach(sumar);
      nodo.hijos.forEach((h) => { const ch = contar(h); Object.keys(c).forEach((k) => { c[k] += ch[k]; }); });
      nodo.c = c;
      return c;
    };
    raices.concat(sin).forEach(contar);
    const abrirTodo = !!st.filtro.q;
    const icono = { plant: '🏭', location: '📍', sin: '❔' };
    const html = (nodo) => {
      if (!nodo.c.total) return '';
      const c = nodo.c, alerta = c.Critica ? 'critica' : c.Mayor ? 'mayor' : c.Menor ? 'menor' : 'nada';
      const abierto = abrirTodo || st.abiertos.has(nodo.k);
      return '<details class="arb al-' + alerta + '" data-k="' + esc(nodo.k) + '"' + (abierto ? ' open' : '') + '><summary>' +
        '<span class="arb-n">' + (icono[nodo.l] || '📁') + ' ' + esc(nodo.n) + ' <b>' + c.total + '</b></span>' +
        '<span class="arb-c"><span class="c-pend">' + c.Pendiente + ' pend.</span><span class="c-proc">' + c['En Proceso'] + ' proc.</span><span class="c-prog">' + c.Programada + ' prog.</span>' +
        (c.Critica ? '<span class="crit critica">Crít ' + c.Critica + '</span>' : '') + (c.Mayor ? '<span class="crit mayor">May ' + c.Mayor + '</span>' : '') +
        (c.Menor ? '<span class="crit">Men ' + c.Menor + '</span>' : '') + '</span></summary><div class="arb-h">' +
        (nodo.tags.length && nodo.hijos.some((h) => h.c.total) ? '<p class="arb-sub">TAG ' + (nodo.l === 'plant' ? 'de la planta' : 'de esta ubicación') + ' sin ubicación más específica</p>' : '') +
        nodo.tags.map(tarjetaTag).join('') + nodo.hijos.map(html).join('') + '</div></details>';
    };
    $('t-lista').innerHTML = raices.concat(sin).map(html).join('') || '<p class="vacio">No hay TAG con esos filtros.</p>';
    document.querySelectorAll('#t-lista details.arb').forEach((d) => d.addEventListener('toggle', () => {
      if (d.open) st.abiertos.add(d.dataset.k); else st.abiertos.delete(d.dataset.k);
      guardar(K.abiertos, [...st.abiertos]);
    }));
  }

  // ── Detalle ──
  function abrirTag(tag, id) {
    const t = tags().find((x) => x.tag === tag && (!id || x.id === id));
    if (!t) return;
    st.tag = t; st.fotosTag = [];
    $('x-tag').textContent = t.tag || 'Sin TAG';
    const c = $('x-crit'); c.textContent = t.criticidad || ''; c.className = 'crit ' + (t.criticidad || '').toLowerCase(); c.hidden = !t.criticidad;
    $('x-act').textContent = t.actividad;
    const fila = (k, v) => v ? '<dt>' + k + '</dt><dd>' + v + '</dd>' : '';
    $('x-datos').innerHTML = fila('Estado', badgeEstado(t) + (t.flujo ? ' <span class="ayuda" style="display:inline">' + esc(t.flujo) + (t.pestana === 'ee' ? ' · OT EE espera de pago' : '') + '</span>' : '')) +
      fila('OT', esc(t.folio || '')) + fila('Status SharePoint', esc(t.status_sp || '')) +
      fila('Planta / Zona', esc([t.planta, t.zona].filter(Boolean).join(' · '))) +
      fila('Ubicación', esc([t.ubicacion, t.sub_ubicacion].filter(Boolean).join(' › '))) +
      fila('Clase', esc([t.clase, t.clase_m].filter(Boolean).join(' · '))) +
      fila('Responsable', esc(t.responsable)) + fila('Levantado', esc(fechaCorta(t.levantamiento))) +
      fila('Observación', esc(t.observacion)) + fila('OT SAP', esc(t.ot_sap || '—'));
    pintarEstadoTag(); pintarPlanTag();
    $('x-subir').classList.add('oculto'); estado('x-estado', ''); estado('x-estado-fotos', '');
    pintarFotosTag();
    ir('detalle');
    cargarFotosServidor(t.tag);
  }
  /** Aviso «cierre / En Proceso guardado o enviado» y botones disponibles (se repinta tras sincronizar). */
  function pintarEstadoTag() {
    const t = st.tag; if (!t) return;
    const m = movilDe(t);
    $('x-movil').innerHTML = m ? '<div class="estado visible pendiente" style="margin:0 0 10px">⏳ ' + esc(m.txt) + '</div>' : '';
    $('x-proceso').hidden = !!t.ot || t.status_sp === 'En Proceso' || !!(m && m.tipo !== 'foto');
    let trans = []; try { trans = JSON.parse(t.transiciones || '[]'); } catch (e) { trans = []; }
    $('x-estado-ot').classList.toggle('oculto', !(esSup() && t.ot && trans.length && !(m && m.tipo === 'estado_ot')));
    $('x-editar').classList.toggle('oculto', !(esSup() && t.id > 0 && !(m && m.tipo === 'tag_editar')));
    $('x-cerrar').hidden = !!(m && m.tipo === 'cierre');
    $('x-acciones').style.gridTemplateColumns = $('x-proceso').hidden || $('x-cerrar').hidden ? '1fr' : '1fr 1fr';
  }
  function pintarFotosTag() {
    const t = st.tag; if (!t) return;
    const locales = [];
    misPendientes().filter((x) => x.tag === t.tag).forEach((x) => x.fotos.forEach((f) => locales.push({ mini: f.mini, momento: f.momento, local: true })));
    const serv = st.fotosServidor[t.tag] || [];
    const todas = locales.concat(serv);
    $('x-nfotos').textContent = '(' + todas.length + ')';
    $('x-fotos').innerHTML = todas.map((f, i) => '<button type="button" class="ft" data-i="' + i + '"><img src="' + f.mini + '" alt=""><span>' +
      esc(f.local ? 'en teléfono' : ({ antes: 'Antes', despues: 'Después' }[f.momento] || 'Foto')) + '</span></button>').join('') +
      '';
    $('x-fotos-add').innerHTML = '<div><b>📷 Fotos ANTES</b><button type="button" data-cam="1" data-mom="antes">Cámara</button> <button type="button" data-cam="0" data-mom="antes">Galería</button></div>' +
      '<div class="desp"><b>✅ Fotos DESPUÉS</b><button type="button" data-cam="1" data-mom="despues">Cámara</button> <button type="button" data-cam="0" data-mom="despues">Galería</button></div>';
    $('x-fotos').querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => verFoto(todas[Number(b.dataset.i)])));
    $('x-fotos-add').querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
      if (st.fotosTag.length && st.fotosTag[0].momento !== b.dataset.mom) { st.fotosTag.forEach((f) => fotoBorrar(f.foto_id)); st.fotosTag = []; }
      $('x-momento').value = b.dataset.mom;
      pedirFotos(b.dataset.cam === '1', { lista: st.fotosTag, momento: b.dataset.mom, estado: 'x-estado-fotos', pintar: pintarNuevasFotos });
    }));
    $('x-fotos-nota').textContent = t.fotos && !st.fotosServidor[t.tag] && !navigator.onLine ? 'Hay ' + t.fotos + ' foto(s) en el servidor; se ven con conexión.' : 'Toca una foto para verla grande.';
  }
  function pintarNuevasFotos() {
    const n = st.fotosTag.length;
    $('x-subir').classList.toggle('oculto', !n);
    $('x-nuevas').innerHTML = st.fotosTag.map((f) => '<div class="ft"><img src="' + f.mini + '" alt=""><span>nueva</span></div>').join('');
    $('x-enviar-fotos').textContent = 'SUBIR ' + n + ' FOTO' + (n === 1 ? '' : 'S');
  }
  async function cargarFotosServidor(tag) {
    if (!navigator.onLine || !/^\d{9}$/.test(tag)) return;
    try {
      const r = await api('fotosTag', { tag: tag });
      if (r.ok) { st.fotosServidor[tag] = r.fotos; if (st.tag && st.tag.tag === tag && !$('v-detalle').hidden) pintarFotosTag(); }
    } catch (e) { /* sin conexión: solo las del teléfono */ }
  }
  async function verFoto(f) {
    $('visor-img').src = f.mini; $('visor-txt').textContent = f.local ? 'Foto guardada en el teléfono (aún no enviada).' : 'Cargando foto…';
    $('visor').classList.remove('oculto');
    if (f.local || !f.foto_id) return;
    try {
      const r = await api('verFoto', { foto_id: f.foto_id });
      if (r.ok && !$('visor').classList.contains('oculto')) { $('visor-img').src = 'data:image/jpeg;base64,' + r.foto.datos; $('visor-txt').textContent = (f.usuario || '') + ' · ' + (f.subida || ''); }
    } catch (e) { $('visor-txt').textContent = 'Sin conexión: se muestra la miniatura.'; }
  }
  function encolar(tipo, t, datos, fotos) {
    const item = { origen_id: uuid(), uid: st.sesion.usuario, estado: 'guardado', creado: ahoraIso(), error: '', tipo: tipo,
      tag: t.tag, id: t.id || null, actividad: t.actividad, datos: datos, fotos: fotos.map((f) => ({ foto_id: f.foto_id, momento: f.momento, mini: f.mini, subida: false })),
      dispositivo: dispositivo() };
    const cola = leer(K.cola, []); cola.push(item);
    const ok = guardar(K.cola, cola);
    sincronizar();
    return ok;
  }
  function subirFotosTag() {
    if (!st.fotosTag.length) return;
    const momento = $('x-momento').value;
    st.fotosTag.forEach((f) => { f.momento = momento; });
    encolar('foto', st.tag, { momento: momento }, st.fotosTag);
    st.fotosTag = []; $('x-subir').classList.add('oculto');
    estado('x-estado-fotos', 'ok', 'Fotos guardadas', navigator.onLine ? 'Se están enviando.' : 'Se enviarán al volver la señal.');
    pintarFotosTag();
  }
  function marcarProceso() {
    if (!confirm('¿Marcar el TAG ' + st.tag.tag + ' como «En Proceso»?')) return;
    encolar('estado', st.tag, { status: 'En Proceso' }, []);
    estado('x-estado', 'ok', 'Guardado: TAG en proceso', 'Queda por aplicar en Plan Infra.');
    abrirTag(st.tag.tag, st.tag.id);
  }

  // ── Cerrar TAG ──
  function abrirCierre() {
    const t = st.tag;
    $('c-tag').innerHTML = '<b>' + esc(t.tag) + '</b> · ' + esc(t.actividad);
    $('c-fecha').value = hoyIso(); $('c-fecha').max = hoyIso();
    llenarSelect('c-colab', opciones('colaborador', ['Interno', 'Externo']), t.colaborador || 'Interno', false);
    $('c-coment').value = ''; $('c-ot').value = t.ot_sap || '';
    st.fotosCierre.forEach((f) => fotoBorrar(f.foto_id)); st.fotosCierre = [];
    pintarSelector('c-fotos', st.fotosCierre, 'despues', 'Después', 'c-estado');
    estado('c-estado', ''); ir('cerrar');
  }
  function enviarCierre(ev) {
    ev.preventDefault();
    const coment = $('c-coment').value.trim(), fecha = $('c-fecha').value;
    if (!st.fotosCierre.length) { estado('c-estado', 'error', 'Agrega al menos una foto del trabajo terminado.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) { estado('c-estado', 'error', 'Indica la fecha de cierre.'); return; }
    if (!coment) { estado('c-estado', 'error', 'Escribe el comentario de cierre.'); $('c-coment').classList.add('invalido'); return; }
    $('c-coment').classList.remove('invalido');
    const ok = encolar('cierre', st.tag, { fecha: fecha, comentario: coment, colaborador: $('c-colab').value, ot_sap: $('c-ot').value.replace(/\D/g, '') }, st.fotosCierre);
    st.fotosCierre = [];
    abrirTag(st.tag.tag, st.tag.id);
    estado('x-estado', ok ? 'ok' : 'pendiente', 'Cierre guardado ✔', (navigator.onLine ? 'Se está enviando. ' : 'Se enviará al volver la señal. ') + 'Queda «Realizada» cuando Plan Infra lo aplique.');
  }

  // ── Nuevo TAG ──
  function opciones(lista, def) { const v = ((st.cat && st.cat.listas) || {})[lista] || []; return v.length ? v : def; }
  function llenarSelect(id, valores, actual, vacio) {
    $(id).innerHTML = (vacio ? '<option value="">—</option>' : '') + valores.map((v) => '<option' + (v === actual ? ' selected' : '') + '>' + esc(v) + '</option>').join('');
  }
  function tagPropuesto() {
    const d = new Date(), pre = p2(d.getMonth() + 1) + p2(d.getDate()) + String(d.getFullYear()).slice(-1);
    const usados = new Set([].concat(((st.cat && st.cat.listas) || {}).usados || [], tags().map((t) => t.tag),
      ((st.cat && st.cat.nuevos) || []).map((n) => n.tag), leer(K.cola, []).filter((x) => x.tipo === 'nuevo').map((x) => x.tag)));
    for (let c = 9999; c >= 1; c--) { const t = pre + String(c).padStart(4, '0'); if (!usados.has(t)) return t; }
    return pre + '????';
  }
  function abrirNuevo() {
    const b = leer(K.bor, {}) || {};
    $('n-tag').textContent = tagPropuesto();
    llenarSelect('n-planta', opciones('planta', ['Masas', 'Carne']), b.planta, true);
    llenarSelect('n-zona', opciones('zona', ['Masas', 'Carnes', 'Dely', 'Otra']), b.zona, true);
    llenarSelect('n-crit', opciones('criticidad', ['Critica', 'Mayor', 'Menor']), b.criticidad, true);
    llenarSelect('n-clase', opciones('clase', []), b.clase, true);
    llenarSelect('n-clasem', opciones('clase_m', []), b.clase_m, true);
    llenarSelect('n-colab', opciones('colaborador', ['Interno', 'Externo']), b.colaborador || 'Interno', true);
    $('n-ubicaciones').innerHTML = opciones('ubicacion', []).map((u) => '<option value="' + esc(u) + '">').join('');
    $('n-actividad').value = b.actividad || ''; $('n-ubicacion').value = b.ubicacion || ''; $('n-sub').value = b.sub_ubicacion || ''; $('n-obs').value = b.observacion || '';
    pintarSelector('n-fotos', st.fotosNuevo, 'antes', 'Antes', 'n-estado');
    estado('n-estado', '');
  }
  function datosNuevo() {
    return { actividad: $('n-actividad').value.trim(), planta: $('n-planta').value, zona: $('n-zona').value, ubicacion: $('n-ubicacion').value.trim(),
      sub_ubicacion: $('n-sub').value.trim(), criticidad: $('n-crit').value, clase: $('n-clase').value, clase_m: $('n-clasem').value,
      colaborador: $('n-colab').value, observacion: $('n-obs').value.trim() };
  }
  function enviarNuevo(ev) {
    ev.preventDefault();
    const d = datosNuevo();
    const falta = [['n-actividad', d.actividad], ['n-planta', d.planta], ['n-zona', d.zona], ['n-crit', d.criticidad]].filter((x) => !x[1]);
    document.querySelectorAll('#f-nuevo .invalido').forEach((e) => e.classList.remove('invalido'));
    falta.forEach((x) => $(x[0]).classList.add('invalido'));
    if (falta.length) { estado('n-estado', 'error', 'Completa los campos marcados en rojo.'); return; }
    d.levantamiento = hoyIso();
    const tag = $('n-tag').textContent;
    encolar('nuevo', { tag: tag, id: null, actividad: d.actividad }, d, st.fotosNuevo);
    st.fotosNuevo = []; borrar(K.bor);
    ['n-actividad', 'n-ubicacion', 'n-sub', 'n-obs'].forEach((id) => { $(id).value = ''; });
    abrirNuevo();
    estado('n-estado', 'ok', 'TAG ' + tag + ' guardado ✔', (navigator.onLine ? 'Se está enviando. ' : 'Se enviará al volver la señal. ') +
      'El número queda confirmado al recibirlo Google; aparecerá en la lista cuando Plan Infra lo aplique.');
  }

  // ── Cambiar estado de la OT (supervisores; mismas reglas que Plan Infra) ──
  function abrirCambioEstado() {
    const t = st.tag; let trans = [];
    try { trans = JSON.parse(t.transiciones || '[]'); } catch (e) { trans = []; }
    $('e-tag').innerHTML = '<b>' + esc(t.tag) + '</b> · ' + esc(t.actividad) + '<span class="ayuda">' + esc(t.folio) + ' · estado actual ' + badgeEstado(t) + ' · ' + esc(t.flujo) + '</span>';
    const op = (x) => '<label class="' + x.t + '"><input type="radio" name="e-a" value="' + esc(x.c) + '" data-com="' + (x.com ? 1 : 0) + '" data-n="' + esc(x.n) + '"><span>' + esc(x.n) +
      '<small>' + (x.t === 'sig' ? 'Siguiente paso del flujo' : 'Volver a este estado') + (x.com ? ' · requiere comentario' : '') + '</small></span></label>';
    const sig = trans.filter((x) => x.t === 'sig'), ant = trans.filter((x) => x.t === 'ant');
    $('e-opciones').innerHTML = (sig.length ? '<h3>Avanzar</h3>' + sig.map(op).join('') : '') + (ant.length ? '<h3>Retroceder</h3>' + ant.map(op).join('') : '');
    $('e-coment').value = ''; $('e-req').classList.add('oculto'); estado('e-estado', '');
    document.querySelectorAll('#e-opciones input').forEach((i) => i.addEventListener('change', () => $('e-req').classList.toggle('oculto', i.dataset.com !== '1')));
    ir('estado');
  }
  function enviarCambioEstado(ev) {
    ev.preventDefault();
    const sel = document.querySelector('#e-opciones input:checked'), t = st.tag, com = $('e-coment').value.trim();
    if (!sel) { estado('e-estado', 'error', 'Elige el nuevo estado.'); return; }
    if (sel.dataset.com === '1' && !com) { estado('e-estado', 'error', 'Este cambio requiere un comentario.'); return; }
    encolar('estado_ot', t, { ot: t.ot, de: t.estado_cod, de_nombre: t.estado_ot, a: sel.value, a_nombre: sel.dataset.n, comentario: com }, []);
    abrirTag(t.tag, t.id);
    estado('x-estado', 'ok', 'Cambio a «' + sel.dataset.n + '» guardado ✔', 'Se aplica en Plan Infra al sincronizar. Toca «Sincronizar» en el inicio para hacerlo ahora.');
  }

  // ── Modificar datos del TAG (supervisores; se aplica al sincronizar) ──
  const CAMPOS_EDIT = [['actividad', 'te-actividad'], ['planta', 'te-planta'], ['zona', 'te-zona'],
    ['criticidad', 'te-crit'], ['clase', 'te-clase'], ['clase_m', 'te-clasem'], ['colaborador', 'te-colab'], ['observacion', 'te-obs']];
  function abrirEditarTag() {
    const t = st.tag;
    $('te-tag').innerHTML = '<span>' + esc(t.tag) + '</span><small>' + esc(t.folio || t.status_sp || '') + '</small>';
    const sel = (id, lista, def, v) => { const o = opciones(lista, def).slice(); if (v && o.indexOf(v) === -1) o.push(v); llenarSelect(id, o, v, true); };
    sel('te-planta', 'planta', ['Masas', 'Carne'], t.planta); sel('te-zona', 'zona', ['Masas', 'Carnes', 'Dely', 'Otra'], t.zona);
    sel('te-crit', 'criticidad', ['Critica', 'Mayor', 'Menor'], t.criticidad); sel('te-clase', 'clase', [], t.clase);
    sel('te-clasem', 'clase_m', [], t.clase_m); sel('te-colab', 'colaborador', ['Interno', 'Externo'], t.colaborador);
    CAMPOS_EDIT.filter((c) => ['actividad', 'observacion'].includes(c[0])).forEach((c) => { $(c[1]).value = t[c[0]] || ''; });
    const por = {}; ((st.cat && st.cat.arbol) || []).forEach((n) => { por[n.k] = n; });
    const r0 = String(t.ruta || '').split('>').filter(Boolean);
    st.teRuta0 = r0.every((k) => por[k]) ? r0 : [];
    st.teRuta = st.teRuta0.slice();
    pintarUbEdit();
    estado('te-estado', ''); ir('tagedit');
  }
  /** Selector en cascada con el árbol de ubicaciones de Plan Infra (Planta › Área › …), igual que la lista de OT. */
  function pintarUbEdit() {
    const arbol = (st.cat && st.cat.arbol) || [], hijos = (p) => arbol.filter((n) => n.p === p);
    const ruta = st.teRuta, niveles = [];
    for (let i = 0; i <= ruta.length; i++) {
      const lista = hijos(i === 0 ? '' : ruta[i - 1]);
      if (!lista.length) break;
      niveles.push('<select data-i="' + i + '"><option value="">' + (i === 0 ? '— Planta —' : '— (aquí) —') + '</option>' +
        lista.map((n) => '<option value="' + esc(n.k) + '"' + (ruta[i] === n.k ? ' selected' : '') + '>' + esc(n.n) + '</option>').join('') + '</select>');
    }
    $('te-ub').innerHTML = niveles.join('');
    $('te-ub').querySelectorAll('select').forEach((s) => s.addEventListener('change', () => {
      st.teRuta = st.teRuta.slice(0, Number(s.dataset.i)); if (s.value) st.teRuta.push(s.value); pintarUbEdit();
    }));
    const nom = rutaNombres(ruta);
    $('te-ub-txt').textContent = ruta.length ? 'Quedará en: ' + nom.join(' › ') : 'Sin ubicación del árbol.';
  }
  function rutaNombres(ruta) { const m = {}; ((st.cat && st.cat.arbol) || []).forEach((n) => { m[n.k] = n.n; }); return ruta.map((k) => m[k] || ''); }
  function enviarEditarTag(ev) {
    ev.preventDefault();
    const t = st.tag, cambios = {}, antes = {};
    CAMPOS_EDIT.forEach((c) => { const n = $(c[1]).value.trim(), a = String(t[c[0]] || ''); if (n !== a) { cambios[c[0]] = n; antes[c[0]] = a; } });
    if (!$('te-actividad').value.trim()) { $('te-actividad').classList.add('invalido'); estado('te-estado', 'error', 'La actividad es obligatoria.'); return; }
    $('te-actividad').classList.remove('invalido');
    if (st.teRuta.join('>') !== st.teRuta0.join('>')) {
      if (!st.teRuta.length) { estado('te-estado', 'error', 'Elige al menos la planta de la ubicación.'); return; }
      const nom = rutaNombres(st.teRuta);
      cambios.ubicacion_ruta = st.teRuta.slice(); antes.ubicacion_ruta = st.teRuta0.slice();
      cambios.ubicacion = nom[1] || ''; antes.ubicacion = String(t.ubicacion || '');
      cambios.sub_ubicacion = nom.slice(2).join(' › '); antes.sub_ubicacion = String(t.sub_ubicacion || '');
    }
    if (!Object.keys(cambios).length) { estado('te-estado', 'error', 'No cambiaste nada.'); return; }
    encolar('tag_editar', t, { cambios: cambios, antes: antes }, []);
    abrirTag(t.tag, t.id);
    estado('x-estado', 'ok', 'Cambios guardados ✔', 'Se aplican en Plan Infra al sincronizar. Toca «Sincronizar» en el inicio para hacerlo ahora.');
  }

  // ── Sincronizar con Plan Infra (lo atiende el PC de Plan Infra, que revisa cada 30 s) ──
  async function sincronizarConPlanInfra() {
    if (st.sincPI) return;
    st.sincPI = true;
    const b = $('b-actualizar'), info = $('i-datos');
    b.disabled = true;
    try {
      await sincronizar();                        // primero sube lo pendiente del teléfono
      info.textContent = 'Pidiendo sincronización a Plan Infra…';
      const r = await api('pedirSync', {});
      if (!r.ok) throw new Error(r.error || 'No se pudo pedir la sincronización.');
      const pedido = r.pedido, hasta = Date.now() + 3 * 60000;
      while (Date.now() < hasta) {
        info.textContent = 'Esperando a Plan Infra… (el PC con Plan Infra debe estar encendido)';
        await new Promise((ok) => setTimeout(ok, 8000));
        await cargarCatalogo();
        const s = (st.cat && st.cat.sync) || {};
        if (s.atendido && s.atendido >= pedido) { pintarInicio(); info.textContent = 'Sincronizado ✔ · datos de Plan Infra al ' + String(st.cat.publicado || '').replace('T', ' '); return; }
      }
      pintarInicio();
      info.textContent = 'Plan Infra no respondió en 3 minutos: revisa que el PC esté encendido con Plan Infra abierto. Quedó pedido y se hará apenas responda.';
    } catch (e) {
      await cargarCatalogo(); pintarInicio();
      info.textContent = 'No se pudo sincronizar: ' + e.message;
    } finally { st.sincPI = false; b.disabled = false; }
  }

  // ── Planificación (solo supervisores; mismos datos del Planificador de Plan Infra) ──
  const DIAS_C = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const DIAS_L = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  function esSup() { return !!(st.sesion && st.sesion.rol === 'supervisor'); }
  function planif() { return (st.cat && st.cat.planificacion) || null; }
  function fIso(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  function fDate(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso); return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])); }
  function sumarDias(iso, n) { const d = fDate(iso); d.setDate(d.getDate() + n); return fIso(d); }
  function lunesDe(iso) { const d = fDate(iso); const w = (d.getDay() + 6) % 7; d.setDate(d.getDate() - w); return fIso(d); }
  function minutos(hhmm) { const m = /^(\d{2}):(\d{2})/.exec(hhmm || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
  function hhmm(min) { return p2(Math.floor(min / 60)) + ':' + p2(min % 60); }
  function diaLargo(iso) { const d = fDate(iso); return DIAS_L[d.getDay()] + ' ' + d.getDate() + ' de ' + MESES[d.getMonth()]; }
  function nombreRecurso(k) { const r = ((planif() || {}).recursos || []).find((x) => x.k === k); return r ? r.n : k; }
  function claveDeNombre(n) { const r = ((planif() || {}).recursos || []).find((x) => x.n.toLowerCase() === String(n || '').trim().toLowerCase()); return r ? r.k : ''; }
  /** Quién hace una franja: su equipo o, si no tiene, el responsable de la OT (como el Planificador). */
  function quienesDe(f) { return (f.equipo || []).length ? f.equipo : [{ k: claveDeNombre(f.responsable), n: f.responsable || 'Sin asignar' }]; }
  function tipoRecurso(k) { const r = ((planif() || {}).recursos || []).find((x) => x.k === k); return r ? r.tipo : ''; }
  /** Programaciones aún no aplicadas en Plan Infra: las del teléfono y las recibidas por Google. */
  function planesPendientes() {
    const locales = misPendientes().filter((x) => x.tipo === 'plan').map((x) => ({ tag: x.tag, datos: x.datos, local: true }));
    const enGoogle = ((st.cat && st.cat.planes_pendientes) || []).filter((m) => !locales.some((l) => l.tag === m.tag)).map((m) => ({ tag: m.tag, datos: m.datos, local: false }));
    return locales.concat(enGoogle);
  }
  /** Franjas de un día: las de Plan Infra (menos las OT con una reprogramación pendiente) + las pendientes. */
  function franjasDia(iso) {
    const p = planif(); if (!p) return [];
    const pend = planesPendientes();
    const tagsPend = new Set(pend.map((x) => x.tag));
    const out = (p.franjas || []).filter((f) => f.inicio.slice(0, 10) === iso && !(f.tag && tagsPend.has(f.tag))).map((f) => Object.assign({}, f));
    pend.forEach((x) => {
      const t = tags().find((y) => y.tag === x.tag) || {};
      (x.datos.bloques || []).filter((b) => b.fecha === iso).forEach((b) => out.push({
        ot: t.ot, folio: '', tag: x.tag, titulo: t.actividad || '', inicio: b.fecha + 'T' + b.desde, fin: b.fecha + 'T' + b.hasta,
        responsable: x.datos.responsable || '', criticidad: t.criticidad || '', ruta: t.ruta || '', pendiente: true,
        equipo: (x.datos.equipo || []).map((k, i) => ({ k: k, n: (x.datos.equipo_nombres || [])[i] || nombreRecurso(k) })) }));
    });
    return out.sort((a, b) => a.inicio.localeCompare(b.inicio));
  }
  function horasFranja(f) { const a = minutos(f.inicio.slice(11)), b = f.fin ? minutos(f.fin.slice(11)) : null; return b !== null && b > a ? (b - a) / 60 : 1; }
  function dispDia(k, iso) { const d = (((planif() || {}).disponibilidad || {})[k] || {})[iso]; return d || null; }
  function dispTotal(iso) { let h = 0; Object.values((planif() || {}).disponibilidad || {}).forEach((x) => { if (x[iso]) h += Number(x[iso][0]) || 0; }); return h; }
  function fmtH(h) { return (Math.round(h * 10) / 10).toString().replace('.', ','); }

  function abrirPlan() {
    if (!st.plan.dia) st.plan.dia = hoyIso();
    pintarPlan(); ir('plan');
  }
  function pintarPlan() {
    const p = planif();
    document.querySelectorAll('#pl-tabs button').forEach((b) => b.classList.toggle('activo', b.dataset.pltab === st.plan.tab));
    const conMsg = st.plan.msg && Date.now() < (st.plan.msgHasta || 0);
    estado('pl-estado', conMsg ? 'ok' : '', conMsg ? st.plan.msg : '', conMsg ? st.plan.msgDet || '' : '');
    if (!p) { $('pl-cont').innerHTML = '<p class="vacio">Sin datos de planificación. Vuelve al inicio y toca «Actualizar datos» con conexión.</p>'; return; }
    const tab = st.plan.tab;
    $('pl-nav').hidden = tab === 'sin'; $('pl-semana').hidden = tab !== 'semana';
    $('pl-titulo').hidden = tab !== 'dia'; $('pl-resumen').hidden = tab === 'sin';
    if (tab === 'semana') pintarSemana();
    else if (tab === 'dia') pintarDia();
    else pintarSinProgramar();
    $('pl-nota').textContent = 'Planificación de Plan Infra al ' + String((st.cat || {}).publicado || '').replace('T', ' ') + '. Lo programado aquí queda «por aplicar» hasta que se aplique en Plan Infra.';
  }
  function tarjetaFranja(f) {
    const crit = (f.criticidad || '').toLowerCase();
    const eq = (f.equipo || []).map((e) => '<span class="' + (tipoRecurso(e.k) === 'Externo' ? 'ext' : '') + '">' + esc(e.n) + '</span>').join('') ||
      (f.responsable ? '<span class="res">' + esc(f.responsable) + '</span>' : '<span class="ext">Sin equipo</span>');
    return '<button type="button" class="blq ' + crit + (f.pendiente ? ' pend' : '') + '" data-tag="' + esc(f.tag) + '">' +
      '<span class="h"><span>' + esc(f.inicio.slice(11, 16) + (f.fin ? ' – ' + f.fin.slice(11, 16) : '')) + '</span>' +
      (f.pendiente ? '<span class="est" style="background:#FFF4D6;color:#8A5A00">⏳ por aplicar</span>' : (f.criticidad ? '<span class="crit ' + crit + '">' + esc(f.criticidad) + '</span>' : '')) + '</span>' +
      '<span class="t">' + esc(f.tag || f.folio) + '</span><span class="a">' + esc(f.titulo) + '</span>' +
      '<span class="s">' + esc(rutaNombres(f.ruta)) + (f.estado ? ' · ' + esc(f.estado) : '') + '</span>' +
      '<span class="eq">' + eq + '</span></button>';
  }
  function rutaNombres(ruta) {
    if (!st.nombresArbol) rutaTexto({ ruta: '' });
    return String(ruta || '').split('>').map((k) => st.nombresArbol[k] || '').filter(Boolean).join(' › ');
  }
  function enlazarFranjas() {
    document.querySelectorAll('#pl-cont [data-tag]').forEach((b) => b.addEventListener('click', () => {
      const t = tags().find((x) => x.tag === b.dataset.tag);
      if (t) { st.volverPlan = true; abrirTag(t.tag, t.id); }
    }));
  }
  function pintarSemana() {
    const ini = lunesDe(st.plan.dia), hoy = hoyIso();
    $('pl-semana').innerHTML = [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const iso = sumarDias(ini, i), d = fDate(iso), n = franjasDia(iso).length;
      return '<button type="button" class="dia' + (iso === st.plan.dia ? ' on' : '') + (iso === hoy ? ' hoy' : '') + '" data-dia="' + iso + '">' +
        DIAS_C[d.getDay()] + '<b>' + d.getDate() + '</b><i>' + n + '</i></button>';
    }).join('');
    document.querySelectorAll('#pl-semana [data-dia]').forEach((b) => b.addEventListener('click', () => { st.plan.dia = b.dataset.dia; pintarPlan(); }));
    const lista = franjasDia(st.plan.dia);
    const hh = lista.reduce((s, f) => s + horasFranja(f) * Math.max(1, (f.equipo || []).length), 0), disp = dispTotal(st.plan.dia);
    const d = fDate(st.plan.dia);
    $('pl-resumen').innerHTML = '<span>' + DIAS_C[d.getDay()] + ' ' + d.getDate() + ' · <b>' + lista.length + ' trabajo' + (lista.length === 1 ? '' : 's') + '</b></span><span>HH <b>' + fmtH(hh) + ' / ' + fmtH(disp) + '</b> disponibles</span>';
    $('pl-cont').innerHTML = (lista.map(tarjetaFranja).join('') || '<p class="vacio">Nada programado este día.</p>') +
      '<button type="button" class="boton peq" id="pl-programar" style="margin-top:6px">＋ PROGRAMAR UN TAG</button>';
    $('pl-programar').addEventListener('click', () => { st.plan.tab = 'sin'; pintarPlan(); });
    enlazarFranjas();
  }
  function pintarDia() {
    const iso = st.plan.dia, lista = franjasDia(iso);
    $('pl-titulo').textContent = diaLargo(iso);
    const filas = {};      // persona → {k, bars}
    lista.forEach((f) => {
      const quienes = quienesDe(f);
      quienes.forEach((q) => { (filas[q.n] = filas[q.n] || { k: q.k, n: q.n, bars: [] }).bars.push(f); });
    });
    Object.entries((planif() || {}).disponibilidad || {}).forEach(([k, v]) => { if (v[iso] && v[iso][0] > 0) { const n = nombreRecurso(k); filas[n] = filas[n] || { k: k, n: n, bars: [] }; filas[n].k = filas[n].k || k; } });
    let a = 7 * 60, b = 19 * 60;
    lista.forEach((f) => { a = Math.min(a, minutos(f.inicio.slice(11))); if (f.fin) b = Math.max(b, minutos(f.fin.slice(11))); });
    a = Math.floor(a / 60) * 60; b = Math.ceil(b / 60) * 60; const span = b - a;
    const pos = (m1, m2) => 'left:' + Math.max(0, 100 * (m1 - a) / span) + '%;width:' + Math.max(3, 100 * (Math.min(m2, b) - Math.max(m1, a)) / span) + '%';
    const ordenadas = Object.values(filas).sort((x, y) => y.bars.length - x.bars.length || x.n.localeCompare(y.n));
    const hhTot = lista.reduce((s, f) => s + horasFranja(f) * Math.max(1, (f.equipo || []).length), 0);
    $('pl-resumen').innerHTML = '<span><b>' + lista.length + '</b> trabajos · <b>' + ordenadas.filter((f) => f.bars.length).length + '</b> personas</span><span>HH <b>' + fmtH(hhTot) + ' / ' + fmtH(dispTotal(iso)) + '</b></span>';
    const marcas = []; for (let m = a; m <= b; m += 120) marcas.push('<span>' + p2(m / 60 | 0) + '</span>');
    $('pl-cont').innerHTML = !ordenadas.length ? '<p class="vacio">Nada programado ni disponibilidad cargada para este día.</p>' :
      '<div class="horas"><span></span><div>' + marcas.join('') + '</div></div>' + ordenadas.map((f) => {
        const d = f.k ? dispDia(f.k, iso) : null;
        const h = f.bars.reduce((s, x) => s + horasFranja(x), 0);
        const sombra = d && d[1] && d[2] ? '<div class="disp" style="' + pos(minutos(d[1]), minutos(d[2])) + '"></div>' : '';
        return '<div class="fila-p"><div class="n">' + esc(f.n) + '<small>' + fmtH(h) + (d ? ' / ' + fmtH(d[0]) : '') + ' h</small></div><div class="pista">' + sombra +
          f.bars.map((x) => { const i = minutos(x.inicio.slice(11)), e = x.fin ? minutos(x.fin.slice(11)) : i + 60;
            return '<button type="button" class="bar ' + (x.criticidad || '').toLowerCase() + (x.pendiente ? ' pend' : '') + '" style="' + pos(i, e) + '" data-tag="' + esc(x.tag) + '">' + esc(x.tag || x.folio) + '</button>'; }).join('') +
          '</div></div>';
      }).join('') + '<div class="ley"><span><i style="background:rgba(30,142,62,.3)"></i>disponible</span><span><i style="background:#B3261E"></i>crítica</span><span><i style="background:#C26A00"></i>mayor</span><span><i style="background:#5B6878"></i>menor</span><span><i style="background:#fff;outline:2px dashed #8A5A00"></i>por aplicar</span></div>';
    enlazarFranjas();
  }
  function pintarSinProgramar() {
    const p = planif(), con = new Set((p.ots_con_plan || []).map(Number)), pend = new Set(planesPendientes().map((x) => x.tag));
    const lista = tags().filter((t) => t.ot && !con.has(Number(t.ot)) && !pend.has(t.tag))
      .sort((x, y) => ((ORDEN_CRIT[x.criticidad] ?? 3) - (ORDEN_CRIT[y.criticidad] ?? 3)) || String(y.levantamiento).localeCompare(String(x.levantamiento)));
    const sinOt = tags().filter((t) => !t.ot).length;
    $('pl-cont').innerHTML = '<p class="total">' + lista.length + ' TAG con OT y sin programar · más críticos primero' + (sinOt ? ' · ' + sinOt + ' TAG sin OT (créala en Plan Infra)' : '') + '</p>' +
      (lista.slice(0, 80).map((t) => tarjetaTag(t).replace('<button type="button" class="tg', '<button type="button" data-prog="1" class="tg')).join('') || '<p class="vacio">Todos los TAG con OT están programados.</p>');
    document.querySelectorAll('#pl-cont [data-tag]').forEach((b) => b.addEventListener('click', () => {
      const t = tags().find((x) => x.tag === b.dataset.tag); if (t) { st.prVolver = 'plan'; abrirProgramar(t); }
    }));
  }

  // ── Programar un TAG ──
  function abrirProgramar(t) {
    if (!t.ot) { estado('x-estado', 'error', 'Este TAG no tiene OT en Plan Infra.', 'Créala en Plan Infra para poder programarlo.'); return; }
    st.pr = { t: t, bloques: [], equipo: [], resp: '' };
    const p = planif() || {}, hoy = hoyIso();
    const actuales = (p.franjas || []).filter((f) => Number(f.ot) === Number(t.ot));
    const pend = planesPendientes().find((x) => x.tag === t.tag);
    if (pend) {
      st.pr.bloques = (pend.datos.bloques || []).map((b) => Object.assign({}, b)); st.pr.equipo = (pend.datos.equipo || []).slice(); st.pr.resp = pend.datos.responsable || '';
    } else if (actuales.length) {
      st.pr.bloques = actuales.map((f) => ({ fecha: f.inicio.slice(0, 10), desde: f.inicio.slice(11, 16), hasta: (f.fin || f.inicio).slice(11, 16) }));
      st.pr.equipo = (actuales[0].equipo || []).map((e) => e.k); st.pr.resp = actuales[0].responsable || '';
    } else st.pr.bloques = [{ fecha: sumarDias(hoy, 1), desde: '08:00', hasta: '10:00' }];
    $('pr-tag').innerHTML = '<b>' + esc(t.tag) + '</b> · ' + esc(t.actividad) + '<span class="ayuda">' + esc(rutaNombres(t.ruta) || [t.ubicacion, t.sub_ubicacion].filter(Boolean).join(' › ')) +
      (actuales.length ? ' · reemplaza ' + actuales.length + ' franja(s) actual(es)' : '') + '</span>';
    const nombres = [...new Set([st.pr.resp].concat((p.recursos || []).map((r) => r.n)).filter(Boolean))];
    $('pr-resp').innerHTML = '<option value="">— Primero del equipo —</option>' + nombres.map((n) => '<option' + (n === st.pr.resp ? ' selected' : '') + '>' + esc(n) + '</option>').join('');
    $('pr-buscar').value = '';
    estado('pr-estado', '');
    pintarBloques(); pintarEquipo();
    ir('programar');
  }
  function pintarBloques() {
    $('pr-bloques').innerHTML = st.pr.bloques.map((b, i) => '<div class="bloque">' + (st.pr.bloques.length > 1 ? '<button type="button" class="quitar" data-q="' + i + '">✕</button>' : '') +
      '<div class="fila3"><div class="campo"><label>Día</label><input type="date" data-b="' + i + '" data-c="fecha" value="' + esc(b.fecha) + '"></div>' +
      '<div class="campo"><label>Desde</label><input type="time" step="900" data-b="' + i + '" data-c="desde" value="' + esc(b.desde) + '"></div>' +
      '<div class="campo"><label>Hasta</label><input type="time" step="900" data-b="' + i + '" data-c="hasta" value="' + esc(b.hasta) + '"></div></div></div>').join('');
    document.querySelectorAll('#pr-bloques [data-b]').forEach((inp) => inp.addEventListener('change', () => { st.pr.bloques[Number(inp.dataset.b)][inp.dataset.c] = inp.value; pintarEquipo(); }));
    document.querySelectorAll('#pr-bloques [data-q]').forEach((b) => b.addEventListener('click', () => { st.pr.bloques.splice(Number(b.dataset.q), 1); pintarBloques(); pintarEquipo(); }));
  }
  /** Choques: otras OT de ese recurso el mismo día con horario que se cruza. */
  function choquesDe(k) {
    const out = [];
    st.pr.bloques.forEach((b) => {
      const a1 = minutos(b.desde), b1 = minutos(b.hasta); if (a1 === null || b1 === null) return;
      franjasDia(b.fecha).forEach((f) => {
        if (Number(f.ot) === Number(st.pr.t.ot) || !quienesDe(f).some((e) => e.k === k)) return;
        const a2 = minutos(f.inicio.slice(11)), b2 = f.fin ? minutos(f.fin.slice(11)) : a2 + 60;
        if (a1 < b2 && a2 < b1) out.push(fechaCorta(b.fecha).slice(0, 5) + ' ' + hhmm(a2) + '–' + hhmm(b2));
      });
    });
    return out;
  }
  function pintarEquipo() {
    const q = $('pr-buscar').value.trim().toLowerCase(), recursos = (planif() || {}).recursos || [];
    const lista = recursos.filter((r) => st.pr.equipo.includes(r.k) || !q || r.n.toLowerCase().includes(q))
      .sort((x, y) => (st.pr.equipo.includes(y.k) - st.pr.equipo.includes(x.k)) || (x.tipo === y.tipo ? x.n.localeCompare(y.n) : x.tipo === 'Interno' ? -1 : 1));
    $('pr-equipo').innerHTML = lista.map((r) => {
      const ch = choquesDe(r.k), on = st.pr.equipo.includes(r.k);
      const d = st.pr.bloques.length ? dispDia(r.k, st.pr.bloques[0].fecha) : null;
      const info = ch.length ? 'ocupado ' + ch[0].split(' ')[1] : (r.tipo === 'Externo' ? 'externo' : d ? (d[0] > 0 ? 'libre ' + fmtH(d[0]) + ' h' : 'sin jornada') : 'libre');
      return '<button type="button" class="' + (on ? 'on ' : '') + (ch.length || (d && d[0] <= 0) ? 'ocup' : '') + '" data-k="' + esc(r.k) + '">' + esc(r.n) + '<small>' + esc(info) + '</small></button>';
    }).join('') || '<p class="nota">No hay recursos con ese nombre.</p>';
    document.querySelectorAll('#pr-equipo [data-k]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.k, i = st.pr.equipo.indexOf(k);
      if (i === -1) st.pr.equipo.push(k); else st.pr.equipo.splice(i, 1);
      pintarEquipo();
    }));
    const horas = st.pr.bloques.reduce((s, b) => { const a1 = minutos(b.desde), b1 = minutos(b.hasta); return s + (a1 !== null && b1 > a1 ? (b1 - a1) / 60 : 0); }, 0);
    const n = Math.max(1, st.pr.equipo.length), choques = st.pr.equipo.filter((k) => choquesDe(k).length);
    const hh = $('pr-hh');
    hh.classList.toggle('alerta', choques.length > 0);
    hh.textContent = fmtH(horas) + ' h planificadas × ' + n + ' persona' + (n === 1 ? '' : 's') + ' = ' + fmtH(horas * n) + ' HH · ' +
      (choques.length ? 'choque de horario: ' + choques.map(nombreRecurso).join(', ') : 'sin choques de horario');
  }
  function enviarProgramacion(ev) {
    ev.preventDefault();
    const bl = st.pr.bloques.filter((b) => b.fecha || b.desde || b.hasta);
    if (!bl.length) { estado('pr-estado', 'error', 'Agrega al menos un día.'); return; }
    for (const b of bl) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha) || minutos(b.desde) === null || minutos(b.hasta) === null) { estado('pr-estado', 'error', 'Completa día, desde y hasta en cada bloque.'); return; }
      if (minutos(b.hasta) <= minutos(b.desde)) { estado('pr-estado', 'error', 'El ' + fechaCorta(b.fecha) + ' la hora «hasta» debe ser posterior a «desde».'); return; }
    }
    const resp = $('pr-resp').value || (st.pr.equipo.length ? nombreRecurso(st.pr.equipo[0]) : '');
    const t = st.pr.t;
    encolar('plan', t, { bloques: bl.sort((x, y) => (x.fecha + x.desde).localeCompare(y.fecha + y.desde)), responsable: resp,
      equipo: st.pr.equipo.slice(), equipo_nombres: st.pr.equipo.map(nombreRecurso) }, []);
    st.plan.dia = bl[0].fecha; st.plan.tab = 'semana';
    st.plan.msg = 'Programación guardada ✔'; st.plan.msgHasta = Date.now() + 15000;
    st.plan.msgDet = 'TAG ' + t.tag + ': ' + (navigator.onLine ? 'se está enviando' : 'se enviará al volver la señal') + '. Queda en el Planificador cuando se aplique en Plan Infra.';
    abrirPlan();
  }
  function pintarPlanTag() {
    const t = st.tag, caja = $('x-plan'); if (!caja) return;
    if (!esSup() || !planif()) { caja.classList.add('oculto'); return; }
    caja.classList.remove('oculto');
    if (!t.ot) { $('x-plan-l').innerHTML = '<p class="nota" style="margin:0">Este TAG no tiene OT en Plan Infra: créala allá para poder programarlo.</p>'; $('x-programar').hidden = true; return; }
    const pend = planesPendientes().find((x) => x.tag === t.tag);
    const fr = pend ? (pend.datos.bloques || []).map((b) => ({ inicio: b.fecha + 'T' + b.desde, fin: b.fecha + 'T' + b.hasta, pendiente: true,
      equipo: (pend.datos.equipo || []).map((k, i) => ({ k: k, n: (pend.datos.equipo_nombres || [])[i] || nombreRecurso(k) })), responsable: pend.datos.responsable }))
      : (planif().franjas || []).filter((f) => Number(f.ot) === Number(t.ot));
    const programada = pend || fr.length || (planif().ots_con_plan || []).map(Number).includes(Number(t.ot));
    $('x-plan-l').innerHTML = fr.map((f) => { const d = fDate(f.inicio.slice(0, 10));
      return '<div class="blq' + (f.pendiente ? ' pend' : '') + '" style="cursor:default"><span class="h"><span>' + DIAS_C[d.getDay()] + ' ' + d.getDate() + ' · ' + f.inicio.slice(11, 16) + (f.fin ? ' – ' + f.fin.slice(11, 16) : '') + '</span>' +
        (f.pendiente ? '<span class="est" style="background:#FFF4D6;color:#8A5A00">⏳ por aplicar</span>' : '') + '</span><span class="eq">' +
        ((f.equipo || []).map((e) => '<span>' + esc(e.n) + '</span>').join('') || (f.responsable ? '<span class="res">' + esc(f.responsable) + '</span>' : '')) + '</span></div>'; }).join('') ||
      '<p class="nota" style="margin:0">' + (programada ? 'Programada fuera de las próximas semanas (ver en Plan Infra).' : 'Sin programar.') + '</p>';
    $('x-programar').hidden = false;
    $('x-programar').textContent = fr.length || programada ? 'REPROGRAMAR' : 'PROGRAMAR';
  }

  // ── Inspección de infraestructura (mismo checklist de /auditorias; cada «No conforme» genera un hallazgo en Plan Infra) ──
  const INFRA_BASE = { plantas: [], zonas: ['Planta de Masas', 'Planta de Carnes'], checklist: [
    { c: 'Pisos', e: ['Estructura', 'Sellos', 'Pintura (demarcación)', 'Zócalos'] },
    { c: 'Desagües', e: ['Tapa/Rejilla', 'Canastillo', 'Estructura', 'Sellos'] },
    { c: 'Paredes/Paneles', e: ['Estructura', 'Sellos (Termopanel)', 'Ventanas', 'Pintura'] },
    { c: 'Puertas/Accesos', e: ['Estructura', 'Manillas', 'Gomas', 'Brazo hidráulico', 'Burletes (por plagas)'] },
    { c: 'Techos', e: ['Estructura', 'Pintura', 'Luminarias'] }] };
  const RES_TXT = { conforme: 'Conforme', no_conforme: 'No conforme', na: 'No aplica' };
  const infra = () => Object.assign({}, INFRA_BASE, (st.cat && st.cat.infra) || {});
  /** Etiqueta del registro en las listas: el TAG, o «Infraestructura» para una inspección. */
  const etq = (x) => x.tipo === 'inspeccion' ? 'Infraestructura' : String(x.tipo || '').indexOf('ubic_') === 0 ? ((x.datos && (x.datos.nombre || x.datos.k || x.datos.padre)) || 'Ubicación') : x.tag;
  function nuevaInsp() {
    const inf = infra(), items = [];
    inf.checklist.forEach((g) => g.e.forEach((e) => items.push({ c: g.c, e: e, r: 'conforme', o: '', f: [] })));
    return { uid: st.sesion.usuario, planta_id: inf.plantas.length === 1 ? String(inf.plantas[0].id) : '', zona: '', fecha: hoyIso(), hora: ahoraIso().slice(11, 16), items: items };
  }
  function guardarInsp() { if (st.insp) guardar(K.insp, st.insp); }
  function abrirInsp() {
    const b = leer(K.insp, null);
    if (!(st.insp && st.insp.uid === st.sesion.usuario)) st.insp = b && b.uid === st.sesion.usuario && Array.isArray(b.items) ? b : nuevaInsp();
    const inf = infra(), q = st.insp;
    $('q-planta-c').hidden = !inf.plantas.length;
    $('q-planta').innerHTML = '<option value="">—</option>' + inf.plantas.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.n) + '</option>').join('');
    $('q-planta').value = q.planta_id;
    llenarSelect('q-zona', inf.zonas, q.zona, true);
    pintarUbicInsp();
    $('q-zona').value = q.zona; $('q-fecha').value = q.fecha; $('q-fecha').max = hoyIso(); $('q-hora').value = q.hora;
    $('q-auditor').textContent = st.sesion.nombre;
    $('q-libre').hidden = !!q.ub_k; $('q-ctx').hidden = !q.ub_k;
    if (q.ub_k) {
      st.ub.k = q.ub_k;
      const a = ubArbol();
      $('q-ctx').innerHTML = 'Ubicación<b>' + esc(ubRuta(a.por, q.ub_k).map((x) => x.n).join(' › ') || q.ub_k) + '</b>Mes de la inspección: <b>' + esc(mesTxt(q.mes)) + '</b>';
    }
    estado('q-estado', '');
    pintarInsp();
  }
  function htmlItemInsp(it, i) {
    return '<div class="ii-n">' + esc(it.e) + '</div><div class="seg">' + ['conforme', 'no_conforme', 'na'].map((r) =>
      '<button type="button" data-r="' + r + '" class="' + (it.r === r ? 'on-' + (r === 'conforme' ? 'c' : r === 'na' ? 'a' : 'n') : '') + '">' + RES_TXT[r] + '</button>').join('') + '</div>' +
      '<input class="ii-o" type="text" maxlength="600" placeholder="' + (it.r === 'no_conforme' ? 'Observación OBLIGATORIA' : 'Observación (opcional)') + '" value="' + esc(it.o) + '">' +
      '<div class="fotos" id="ifo-' + i + '"></div>';
  }
  function enlazarItemInsp(i) {
    const caja = $('ii-' + i), it = st.insp.items[i];
    caja.className = 'ii' + (it.r === 'no_conforme' ? ' nc' : it.r === 'na' ? ' na' : '');
    caja.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => {
      it.r = b.dataset.r; guardarInsp(); caja.innerHTML = htmlItemInsp(it, i); enlazarItemInsp(i); resumenInsp();
      if (it.r === 'no_conforme' && !it.o) caja.querySelector('.ii-o').focus();
    }));
    const o = caja.querySelector('.ii-o');
    o.addEventListener('input', () => { it.o = o.value; o.classList.remove('invalido'); guardarInsp(); });
    pintarSelector('ifo-' + i, it.f, 'otro', 'Evidencia', 'q-estado', guardarInsp, 'insp:' + i);
  }
  function resumenInsp() {
    const n = { conforme: 0, no_conforme: 0, na: 0 };
    st.insp.items.forEach((it) => { n[it.r]++; });
    document.querySelectorAll('#q-lista [data-gn]').forEach((e) => {
      const its = st.insp.items.filter((it) => it.c === e.dataset.gn), nc = its.filter((it) => it.r === 'no_conforme').length;
      e.textContent = nc ? nc + ' No conforme' : its.length + ' ítems'; e.classList.toggle('hay', nc > 0);
    });
    $('q-resumen').innerHTML = '<span class="c">✔ ' + n.conforme + '</span><span class="n">✖ ' + n.no_conforme + '</span><span class="a">– ' + n.na + '</span>';
  }
  const ICO_CAT = { 'Pisos': '▦', 'Desagües': '🚰', 'Paredes/Paneles': '🧱', 'Puertas/Accesos': '🚪', 'Techos': '🏠' };
  function pintarInsp() {
    const grupos = [];
    st.insp.items.forEach((it, i) => {
      let g = grupos.find((x) => x.c === it.c);
      if (!g) { g = { c: it.c, html: '' }; grupos.push(g); }
      g.html += '<div class="ii" id="ii-' + i + '">' + htmlItemInsp(it, i) + '</div>';
    });
    $('q-lista').innerHTML = grupos.map((g, n) => '<section class="q-grupo g' + (n % 5) + '"><div class="q-grupo-h"><span class="ico">' + (ICO_CAT[g.c] || '▣') + '</span>' + esc(g.c) +
      '<span class="n" data-gn="' + esc(g.c) + '"></span></div><div class="q-grupo-c">' + g.html + '</div></section>').join('');
    st.insp.items.forEach((it, i) => enlazarItemInsp(i));
    resumenInsp();
  }
  /** Ubicación: se baja nivel por nivel por el árbol de Ubicaciones de Plan Infra (planta › área › sector › …). */
  function nombreUbic(ruta) { const m = {}; ((st.cat && st.cat.arbol) || []).forEach((n) => { m[n.k] = n.n; }); return (ruta || []).map((k) => m[k] || '').filter(Boolean).join(' › '); }
  function pintarUbicInsp() {
    const q = st.insp, arbol = (st.cat && st.cat.arbol) || [];
    $('q-ubic-c').hidden = !arbol.length; if (!arbol.length) return;
    q.ubic = Array.isArray(q.ubic) ? q.ubic : [];
    let html = '', padre = '';
    for (let nivel = 0; ; nivel++) {
      const hijos = arbol.filter((n) => n.p === padre); if (!hijos.length) break;
      const sel = q.ubic[nivel] || '';
      html += '<select data-n="' + nivel + '"><option value="">' + (nivel ? '— sin más detalle —' : '— Elegir ubicación —') + '</option>' +
        hijos.map((n) => '<option value="' + esc(n.k) + '"' + (n.k === sel ? ' selected' : '') + '>' + esc(n.n) + '</option>').join('') + '</select>';
      if (!sel) break; padre = sel;
    }
    $('q-ubic').innerHTML = html;
    $('q-ubic').querySelectorAll('select').forEach((s) => s.addEventListener('change', () => {
      const n = Number(s.dataset.n); q.ubic = q.ubic.slice(0, n); if (s.value) q.ubic[n] = s.value;
      const raiz = /^plant:(\d+)$/.exec(q.ubic[0] || '');
      if (raiz && infra().plantas.some((p) => String(p.id) === raiz[1])) { q.planta_id = raiz[1]; $('q-planta').value = raiz[1]; }
      guardarInsp(); pintarUbicInsp();
    }));
  }
  function leerCabeceraInsp() {
    const q = st.insp;
    if (q.ub_k) { guardarInsp(); return; }
    q.planta_id = $('q-planta').value; q.zona = $('q-zona').value; q.fecha = $('q-fecha').value; q.hora = $('q-hora').value;
    guardarInsp();
  }
  function enviarInsp() {
    leerCabeceraInsp();
    const q = st.insp, inf = infra();
    if (inf.plantas.length && !q.planta_id) { estado('q-estado', 'error', 'Elige la planta.'); $('q-planta').scrollIntoView(); return; }
    if (!q.zona) { estado('q-estado', 'error', 'Elige la zona / sector.'); $('q-zona').scrollIntoView(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(q.fecha)) { estado('q-estado', 'error', 'Indica la fecha.'); return; }
    document.querySelectorAll('.ii-o.invalido').forEach((e) => e.classList.remove('invalido'));
    const falta = q.items.map((it, i) => (it.r === 'no_conforme' && !it.o.trim()) ? i : -1).filter((i) => i >= 0);
    if (falta.length) {
      falta.forEach((i) => $('ii-' + i).querySelector('.ii-o').classList.add('invalido'));
      estado('q-estado', 'error', falta.length + ' ítem(s) No conforme sin observación.', 'La observación es obligatoria (marcadas en rojo).');
      $('ii-' + falta[0]).scrollIntoView({ block: 'center' }); return;
    }
    const nc = q.items.filter((it) => it.r === 'no_conforme').length;
    if (!confirm('¿Enviar la inspección? ' + nc + ' ítem(s) No conforme generarán hallazgo en Plan Infra.')) return;
    const fotos = []; q.items.forEach((it) => it.f.forEach((f) => fotos.push(f)));
    const pl = inf.plantas.find((p) => String(p.id) === String(q.planta_id));
    const datos = { planta_id: q.planta_id ? Number(q.planta_id) : '', planta: pl ? pl.n : '', zona: q.zona, fecha: q.fecha, hora: q.hora,
      ubicacion: q.ub_k ? { ruta: q.ubic.slice(), nombre: q.ub_nombre } : { ruta: (q.ubic || []).slice(), nombre: nombreUbic(q.ubic) },
      ub_k: q.ub_k || '', mes: q.mes || '',
      items: q.items.map((it) => ({ c: it.c, e: it.e, r: it.r, o: it.o.trim(), f: it.f.map((f) => f.foto_id) })) };
    const ok = encolar('inspeccion', { tag: 'INFRA', id: null, actividad: 'Inspección · ' + (q.ub_nombre || q.zona) + (q.mes ? ' · ' + q.mes : '') }, datos, fotos);
    const deNodo = !!q.ub_k, msgOk = 'Inspección guardada ✔ ' + (navigator.onLine ? 'Se está enviando.' : 'Se enviará al volver la señal.') + ' Mírala en «Mis registros».';
    st.insp = null; borrar(K.insp);
    if (deNodo) { ir('ubic'); estado('ub-estado', 'ok', msgOk); } else { ir('inicio'); $('i-datos').textContent = msgOk; }
    if (!ok) alert('Atención: el teléfono casi no tiene espacio; revisa «Pendientes de envío».');
  }
  function descartarInsp() {
    if (!confirm('¿Descartar el borrador de la inspección (resultados y fotos)? No se puede deshacer.')) return;
    (st.insp ? st.insp.items : []).forEach((it) => it.f.forEach((f) => fotoBorrar(f.foto_id)));
    const nodo = st.insp && st.insp.ub_k; st.insp = null; borrar(K.insp);
    if (nodo) ir('ubic'); else abrirInsp();
  }

  // ── Inspección desde una ubicación (módulos fusionados): se elige el nodo y el mes ──
  const MESES_C = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  function mesTxt(m) { const x = /^(\d{4})-(\d{2})$/.exec(m || ''); return x ? MESES[Number(x[2]) - 1] + ' ' + x[1] : ''; }
  function mesesRecientes(n) { const h = new Date(), r = []; for (let i = 0; i < n; i++) { const d = new Date(h.getFullYear(), h.getMonth() - i, 1); r.push(d.getFullYear() + '-' + p2(d.getMonth() + 1)); } return r; }
  /** Estado de la inspección de una ubicación en un mes: hecha en Plan Infra, enviada sin aplicar, o por enviar. */
  function estadoMes(k, mes) {
    const h = (infra().hechas || []).filter((x) => x.k === k && x.m === mes);
    if (h.length) return { t: 'ok', folio: h[0].a, nc: h.reduce((a, x) => a + (x.nc || 0), 0) };
    const pend = misPendientes().concat(((st.cat && st.cat.insp_pendientes) || []).map((x) => ({ tipo: x.tipo, datos: x.datos })))
      .some((x) => x.tipo === 'inspeccion' && x.datos && x.datos.ub_k === k && x.datos.mes === mes);
    return pend ? { t: 'pe' } : null;
  }
  function iniciarInspNodo(k, mes) {
    const a = ubArbol(), n = a.por[k]; if (!n) return;
    if (k.indexOf('nuevo:') === 0) { alert('Esta ubicación aún no se sincroniza con Plan Infra. Toca «Sincronizar» en el inicio y vuelve a intentar.'); return; }
    const ya = estadoMes(k, mes);
    if (ya && !confirm(ya.t === 'ok' ? 'Ya hay una inspección de ' + mesTxt(mes) + ' (' + ya.folio + '). ¿Hacer otra de todos modos?' : 'Ya enviaste una inspección de ' + mesTxt(mes) + ' que aún no se sincroniza. ¿Hacer otra?')) return;
    const b = leer(K.insp, null);
    if (b && b.uid === st.sesion.usuario && b.items && (b.ub_k !== k || b.mes !== mes)) {
      if (!confirm('Tienes un borrador de inspección sin enviar' + (b.ub_nombre ? ' (' + b.ub_nombre + ' · ' + mesTxt(b.mes) + ')' : '') + '. ¿Descartarlo y empezar esta?')) return;
      b.items.forEach((it) => (it.f || []).forEach((f) => fotoBorrar(f.foto_id))); borrar(K.insp); st.insp = null;
    }
    if (!(b && b.uid === st.sesion.usuario && b.ub_k === k && b.mes === mes)) {
      const ruta = ubRuta(a.por, k), q = nuevaInsp(), hoy = hoyIso(), actual = hoy.slice(0, 7) === mes;
      const ult = new Date(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0).getDate();
      const raiz = /^plant:(\d+)$/.exec(ruta[0] ? ruta[0].k : '');
      Object.assign(q, { ub_k: k, mes: mes, ubic: ruta.map((x) => x.k), ub_nombre: ruta.map((x) => x.n).join(' › '),
        planta_id: raiz ? raiz[1] : q.planta_id, zona: (ruta[1] || ruta[0]).n, fecha: actual ? hoy : mes + '-' + p2(ult) });
      st.insp = q; guardarInsp();
    } else st.insp = b;
    ir('inspeccion');
  }
  function pintarMesesUb(n) {
    const caja = $('ub-insp'); caja.hidden = !(n && n.l !== 'plant' && n.k.indexOf('nuevo:') !== 0);
    if (caja.hidden) return;
    $('ub-meses').innerHTML = mesesRecientes(6).map((m) => {
      const e = estadoMes(n.k, m), cls = e ? (e.t === 'ok' ? (e.nc ? 'nc' : 'ok') : 'pe') : '';
      return '<button type="button" class="ub-mes ' + cls + '" data-m="' + m + '">' + MESES_C[Number(m.slice(5)) - 1].toUpperCase() + ' ' + m.slice(2, 4) +
        '<small>' + (e ? (e.t === 'ok' ? '✔ ' + (e.nc ? e.nc + ' NC' : 'OK') : '⏳ por enviar') : 'inspeccionar') + '</small></button>';
    }).join('');
    $('ub-meses').querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => iniciarInspNodo(n.k, b.dataset.m)));
  }

  // ── Ubicaciones: crear / modificar y fotos (el árbol es el de Plan Infra; lo creado aquí se aplica solo al sincronizar) ──
  const NIVEL_UB = { plant: 'Planta', area: 'Área', sector: 'Sector', subsector: 'Subsector', location: 'Ubicación' };
  const HIJO_UB = { plant: 'area', area: 'sector', sector: 'subsector', subsector: 'location' };
  /** Cambios de ubicaciones aún no aplicados en Plan Infra: los del teléfono y los que ya recibió Google. */
  function ubPendientes() {
    const loc = misPendientes().filter((x) => String(x.tipo).indexOf('ubic_') === 0).map((x) => ({ origen_id: x.origen_id, tipo: x.tipo, datos: x.datos, fotos: x.fotos.length, creado: x.creado }));
    const ids = new Set(loc.map((x) => x.origen_id));
    const goo = ((st.cat && st.cat.ubic_pendientes) || []).filter((x) => !ids.has(x.origen_id))
      .map((x) => ({ origen_id: x.origen_id, tipo: x.tipo, datos: x.datos || {}, fotos: (x.fotos || []).length, creado: x.creado || '' }));
    return goo.concat(loc).sort((a, b) => String(a.creado).localeCompare(String(b.creado)));
  }
  /** Árbol de Plan Infra + lo pendiente (nuevas con clave «nuevo:<id>», nombres cambiados, fotos por subir). */
  function ubArbol() {
    const base = (((st.cat && st.cat.arbol) || [])).map((n) => Object.assign({ f: 0 }, n, { pend: false })), por = {};
    base.forEach((n) => { por[n.k] = n; });
    const pend = ubPendientes();
    pend.filter((x) => x.tipo === 'ubic_nueva').forEach((x) => {
      const padre = x.datos.padre ? por[x.datos.padre] : null, nivel = padre ? HIJO_UB[padre.l] : null; if (!nivel) return;
      const n = { k: 'nuevo:' + x.origen_id, p: x.datos.padre, n: x.datos.nombre, l: nivel, f: 0, pend: true };
      base.push(n); por[n.k] = n;
    });
    pend.filter((x) => x.tipo === 'ubic_editar').forEach((x) => { const n = por[x.datos.k]; if (n) { n.n = x.datos.nombre; n.pend = true; } });
    pend.filter((x) => x.tipo === 'ubic_foto').forEach((x) => { const n = por[x.datos.k]; if (n) n.f += x.fotos; });
    return { lista: base, por: por };
  }
  function ubRuta(por, k) { const r = []; for (let n = por[k], i = 0; n && i < 10; n = por[n.p], i++) r.unshift(n); return r; }
  function pintarUb() {
    const a = ubArbol(), k = st.ub.k, nodo = a.por[k] || null; if (!nodo) st.ub.k = '';
    const actual = nodo, q = st.ub.q.trim().toLowerCase();
    $('ub-q').value = st.ub.q;
    const ruta = ubRuta(a.por, st.ub.k);
    $('ub-ruta').innerHTML = '<button type="button" data-k="">Inicio</button>' + ruta.slice(0, -1).map((n) => ' › <button type="button" data-k="' + esc(n.k) + '">' + esc(n.n) + '</button>').join('');
    $('ub-ruta').querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => { st.ub.k = b.dataset.k; st.ub.q = ''; pintarUb(); }));
    $('ub-titulo').textContent = actual ? actual.n : 'Ubicaciones';
    const sup = esSup();
    $('ub-nota').textContent = !a.lista.length ? 'Sin datos del árbol: vuelve al inicio y toca «Sincronizar» con conexión.' :
      (actual ? NIVEL_UB[actual.l] + (actual.pend ? ' · pendiente de sincronizar' : '') : 'Elige una planta y baja por el árbol de Ubicaciones de Plan Infra.');
    $('ub-fotos').hidden = !actual; $('ub-fotos').textContent = '📷 FOTOS' + (actual && actual.f ? ' (' + actual.f + ')' : '');
    $('ub-agregar').hidden = !(sup && actual && HIJO_UB[actual.l]);
    if (actual && HIJO_UB[actual.l]) $('ub-agregar').textContent = '＋ AGREGAR ' + NIVEL_UB[HIJO_UB[actual.l]].toUpperCase();
    $('ub-editar').hidden = !(sup && actual && actual.l !== 'plant');
    $('ub-acc').hidden = !actual; pintarMesesUb(actual);
    const hijos = q ? a.lista.filter((n) => n.n.toLowerCase().includes(q)) : a.lista.filter((n) => n.p === (st.ub.k || ''));
    hijos.sort((x, y) => x.n.localeCompare(y.n));
    const nietos = (n) => a.lista.filter((h) => h.p === n.k).length;
    $('ub-lista').innerHTML = hijos.map((n) => '<button type="button" class="ub-n' + (n.pend ? ' pend' : '') + '" data-k="' + esc(n.k) + '"><span><span class="niv">' + esc(NIVEL_UB[n.l]) + '</span><b>' + esc(n.n) + '</b>' +
      (q ? '<span class="niv" style="text-transform:none">' + esc(ubRuta(a.por, n.k).slice(0, -1).map((x) => x.n).join(' › ')) + '</span>' : '') +
      (n.pend ? '<span class="nota-p">⏳ por sincronizar</span>' : '') + '</span><small>' + (nietos(n) ? nietos(n) + ' ▸' : '') + (n.f ? ' 📷' + n.f : '') + (estadoMes(n.k, mesesRecientes(1)[0]) ? ' 📋✔' : '') + '</small></button>').join('') ||
      '<p class="vacio">' + (q ? 'Nada con ese nombre.' : (actual ? 'Sin ubicaciones dentro.' + (sup && HIJO_UB[actual.l] ? ' Usa «＋ AGREGAR».' : '') : 'Sin datos.')) + '</p>';
    $('ub-lista').querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => { st.ub.k = b.dataset.k; st.ub.q = ''; pintarUb(); window.scrollTo(0, 0); }));
  }
  function ubAtras() { const a = ubArbol(), n = a.por[st.ub.k]; if (!n) { ir('inicio'); return; } st.ub.k = n.p || ''; st.ub.q = ''; pintarUb(); }
  function abrirFormUb(modo) {
    const a = ubArbol(), n = a.por[st.ub.k]; if (!n) return;
    st.ub.modo = modo;
    $('uf-titulo').textContent = modo === 'nueva' ? 'Agregar ' + NIVEL_UB[HIJO_UB[n.l]].toLowerCase() : 'Modificar ' + NIVEL_UB[n.l].toLowerCase();
    $('uf-dentro').innerHTML = modo === 'nueva' ? 'Se agregará dentro de: <b>' + esc(ubRuta(a.por, n.k).map((x) => x.n).join(' › ')) + '</b>' : 'Ahora se llama: <b>' + esc(n.n) + '</b>';
    $('uf-nombre').value = modo === 'nueva' ? '' : n.n; $('uf-detalle').value = '';
    $('uf-detalle-n').textContent = modo === 'nueva' ? '(opcional)' : '(opcional · vacío = no cambiar el detalle actual)';
    estado('uf-estado', ''); ir('ubic-form');
  }
  function guardarFormUb(ev) {
    ev.preventDefault();
    const a = ubArbol(), n = a.por[st.ub.k], nombre = $('uf-nombre').value.trim().replace(/\s+/g, ' '), det = $('uf-detalle').value.trim();
    if (!n) return;
    if (!nombre) { estado('uf-estado', 'error', 'Escribe el nombre.'); return; }
    const t = { tag: 'UBIC', id: null, actividad: 'Ubicación · ' + nombre };
    let msg;
    if (st.ub.modo === 'nueva') {
      if (a.lista.some((x) => x.p === n.k && x.n.toLowerCase() === nombre.toLowerCase())) { estado('uf-estado', 'error', 'Ya existe «' + nombre + '» ahí dentro.'); return; }
      encolar('ubic_nueva', t, { padre: n.k, nombre: nombre, descripcion: det }, []);
      msg = '«' + nombre + '» guardada ✔';
    } else {
      if (nombre === n.n && !det) { estado('uf-estado', 'error', 'No cambiaste nada.'); return; }
      const d = { k: n.k, nombre: nombre }; if (det) d.descripcion = det;
      encolar('ubic_editar', t, d, []);
      msg = 'Cambio guardado ✔';
    }
    ir('ubic');
    estado('ub-estado', 'ok', msg, (navigator.onLine ? 'Se está enviando. ' : 'Se enviará al volver la señal. ') + 'Queda en Plan Infra al sincronizar (botón «Sincronizar» del inicio).');
  }
  // Fotos de una ubicación
  function abrirFotosUb() {
    const a = ubArbol(), n = a.por[st.ub.k]; if (!n) { ir('ubic'); return; }
    $('ufo-ruta').textContent = ubRuta(a.por, n.k).slice(0, -1).map((x) => x.n).join(' › ');
    $('ufo-titulo').textContent = '📷 ' + n.n;
    $('ufo-add').innerHTML = '<button type="button" class="ft add" data-cam="1"><div><b>📷</b>Cámara</div></button><button type="button" class="ft add" data-cam="0"><div><b>🖼</b>Galería</div></button>';
    $('ufo-add').querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
      guardar(K.destFoto, 'ubf:' + st.ub.k);
      pedirFotos(b.dataset.cam === '1', { lista: st.ubNuevas, momento: 'otro', estado: 'ufo-estado', pintar: subirFotosUb });
    }));
    estado('ufo-estado', ''); pintarFotosUb();
    if (navigator.onLine) cargarFotosUb(st.ub.k);
  }
  /** Cada vez que se eligen fotos quedan en la cola del teléfono (con IndexedDB) y se envían solas: se pueden cargar de a poco. */
  function subirFotosUb() {
    const fs = st.ubNuevas.splice(0), a = ubArbol(), n = a.por[st.ub.k];
    if (fs.length && n) {
      encolar('ubic_foto', { tag: st.ub.k, id: null, actividad: 'Ubicación · ' + n.n }, { k: st.ub.k, nombre: n.n }, fs);
      estado('ufo-estado', 'ok', fs.length + ' foto(s) guardada(s) ✔', navigator.onLine ? 'Se están enviando.' : 'Se enviarán al volver la señal.');
    }
    pintarFotosUb();
  }
  async function cargarFotosUb(k) {
    try {
      const r = await api('fotosUbic', { k: k });
      if (r.ok) { st.ubRemotas[k] = r.fotos; if (st.ub.k === k && !$('v-ubic-fotos').hidden) pintarFotosUb(); }
    } catch (e) { /* sin conexión: solo las del teléfono */ }
  }
  function pintarFotosUb() {
    const k = st.ub.k, sup = esSup(), remotas = (st.ubRemotas[k] || []).filter((f) => !(f.adj && st.ubQuitadas.has(f.adj)));
    const locales = misPendientes().filter((x) => x.tipo === 'ubic_foto' && x.datos && x.datos.k === k).reduce((l, x) => l.concat(x.fotos.map((f) => ({ mini: f.mini, loc: true }))), []);
    const subidasLocal = new Set(remotas.filter((f) => f.foto_id).map((f) => f.foto_id));
    const todas = locales.concat(remotas.map((f) => Object.assign({ loc: false }, f)));
    $('ufo-grid').innerHTML = todas.map((f, i) => '<div class="ft"><img src="' + esc(f.mini) + '" alt="" data-v="' + i + '"><span>' + (f.loc ? 'en teléfono' : f.estado === 'por_aplicar' ? 'por aplicar' : 'Plan Infra') + '</span>' +
      (sup && f.adj ? '<span class="x" data-q="' + f.adj + '">✕</span>' : '') + '</div>').join('') || '<p class="vacio" style="grid-column:1/-1">Aún sin fotos.</p>';
    $('ufo-nota').textContent = todas.length ? 'Toca una foto para verla. Los supervisores pueden quitar fotos de Plan Infra con la ✕.' : '';
    $('ufo-grid').querySelectorAll('[data-v]').forEach((im) => im.addEventListener('click', () => {
      const f = todas[Number(im.dataset.v)];
      $('visor-img').src = f.mini; $('visor-txt').textContent = f.foto_id ? 'Cargando foto…' : 'Miniatura (la foto completa está en Plan Infra).'; $('visor').classList.remove('oculto');
      if (f.foto_id) api('verFoto', { foto_id: f.foto_id }).then((r) => { if (r.ok && !$('visor').classList.contains('oculto')) { $('visor-img').src = 'data:image/jpeg;base64,' + r.foto.datos; $('visor-txt').textContent = ''; } }).catch(() => {});
    }));
    $('ufo-grid').querySelectorAll('[data-q]').forEach((x) => x.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (!confirm('¿Quitar esta foto de Plan Infra? Se elimina al sincronizar.')) return;
      const a = ubArbol(), n = a.por[k];
      st.ubQuitadas.add(Number(x.dataset.q));
      encolar('ubic_foto_quitar', { tag: 'UBIC', id: null, actividad: 'Ubicación · ' + (n ? n.n : k) }, { k: k, adj: Number(x.dataset.q) }, []);
      pintarFotosUb();
    }));
  }

  // ── Cola local y sincronización ──
  function misPendientes() { return st.sesion ? leer(K.cola, []).filter((x) => x.uid === st.sesion.usuario) : []; }
  function actualizarItem(id, cambios) {
    const cola = leer(K.cola, []); const x = cola.find((c) => c.origen_id === id);
    if (x) { Object.assign(x, cambios); guardar(K.cola, cola); }
    return x;
  }
  async function sincronizar() {
    if (st.sinc || !st.sesion || st.sesion.cambiar) return;
    st.sinc = true; pintarSync();
    let enviados = 0;
    try {
      for (const item of misPendientes().filter((x) => x.estado !== 'rechazado_google')) {
        try {
          for (const f of item.fotos.filter((x) => !x.subida)) {
            const dato = await fotoLeer(f.foto_id);
            if (!dato) throw new Error('Una foto ya no está en el teléfono. Descarta el registro y vuelve a tomarla.');
            const r = await api('subirFoto', { foto_id: f.foto_id, origen_id: item.origen_id, tag: item.tag, momento: f.momento, datos: dato.datos, mini: dato.mini }, 90000);
            if (!r.ok) { const e = new Error(r.error || 'No se pudo subir la foto.'); e.codigo = r.codigo; throw e; }
            f.subida = true; actualizarItem(item.origen_id, { fotos: item.fotos });
          }
          const r = await api('registrar', { movimiento: { origen_id: item.origen_id, tipo: item.tipo, tag: item.tag, id: item.id, datos: item.datos,
            fotos: item.fotos.map((f) => f.foto_id), creado: item.creado, dispositivo: item.dispositivo } });
          if (!r.ok) { const e = new Error(r.error || 'El servidor no aceptó el registro.'); e.codigo = r.codigo; throw e; }
          guardar(K.cola, leer(K.cola, []).filter((x) => x.origen_id !== item.origen_id));
          item.fotos.forEach((f) => fotoBorrar(f.foto_id));
          enviados++;
        } catch (e) {
          const rechazo = ['VALIDACION', 'PERMISO'].includes(e.codigo);
          actualizarItem(item.origen_id, { estado: rechazo ? 'rechazado_google' : 'pendiente', error: e.message });
          if (!navigator.onLine || e.codigo === 'SESION') break;
        }
      }
      if (enviados) await cargarCatalogo();
    } finally {
      st.sinc = false; pintarSync();
      if (!$('v-inicio').hidden) pintarInicio();
      if (!$('v-pendientes').hidden) pintarPendientes();
      if (!$('v-lista').hidden) pintarLista();
      if (!$('v-detalle').hidden && st.tag) {
        st.tag = tags().find((x) => x.tag === st.tag.tag && x.id === st.tag.id) || st.tag;
        if (enviados) cargarFotosServidor(st.tag.tag);
        pintarEstadoTag(); pintarFotosTag(); pintarPlanTag();
      }
      if (!$('v-plan').hidden) pintarPlan();
    }
  }
  function pintarSync() {
    const b = $('sync'), mios = misPendientes();
    b.classList.remove('ok', 'error');
    if (st.sinc) { b.textContent = '⟳ Enviando registros…'; b.classList.remove('oculto'); return; }
    if (mios.length) { b.textContent = '⟳ ' + mios.length + ' envío(s) pendiente(s)' + (navigator.onLine ? ' · toca para ver' : ' · se enviarán al volver la señal'); b.classList.remove('oculto'); return; }
    b.classList.add('oculto');
  }
  function pintarPendientes() {
    const mios = misPendientes();
    $('p-lista').innerHTML = mios.length ? mios.map((x) => {
      const e = EST_TXT[x.estado] || EST_TXT.pendiente;
      return '<div class="item ' + e[1] + '"><span class="t">' + esc(TIPO_TXT[x.tipo]) + ' · ' + esc(etq(x)) + (x.tipo === 'nuevo' ? ' (propuesto)' : '') + '</span><br>' +
        '<span class="s">' + esc(fechaCorta(x.creado) + ' ' + x.creado.slice(11, 16)) + ' · ' + x.fotos.length + ' foto(s) · <b>' + esc(e[0]) + '</b>' +
        (x.error ? '<br>' + esc(x.error) : '') + '</span>' +
        (x.estado === 'rechazado_google' || x.error.indexOf('ya no está en el teléfono') !== -1 ? '<br><button type="button" class="enlace" data-descartar="' + esc(x.origen_id) + '">Descartar</button>' : '') + '</div>';
    }).join('') : '<p class="nota">No hay registros pendientes. Todo fue recibido por Google.</p>';
    document.querySelectorAll('[data-descartar]').forEach((b) => b.addEventListener('click', () => {
      if (!confirm('¿Descartar este registro? No se envió a ningún lado.')) return;
      const cola = leer(K.cola, []), x = cola.find((c) => c.origen_id === b.dataset.descartar);
      if (x) x.fotos.forEach((f) => fotoBorrar(f.foto_id));
      guardar(K.cola, cola.filter((c) => c.origen_id !== b.dataset.descartar)); pintarPendientes(); pintarSync();
    }));
  }

  // ── Mis registros ──
  async function cargarHistorial() {
    const clave = K.hist + (st.sesion ? st.sesion.usuario : '');
    pintarHistorial(leer(clave, []));
    estado('h-estado', 'enviando', 'Consultando estados…');
    try {
      const r = await api('historial', {});
      if (!r.ok) { estado('h-estado', 'error', r.error); return; }
      guardar(clave, r.movimientos); estado('h-estado', ''); pintarHistorial(r.movimientos);
    } catch (e) { estado('h-estado', 'pendiente', 'Sin conexión: se muestran los últimos estados conocidos.', e.message); }
  }
  function pintarHistorial(lista) {
    const locales = misPendientes().map((x) => ({ tipo: x.tipo, tag: x.tag, actividad: x.actividad, estado: x.estado, recibido: fechaCorta(x.creado) + ' ' + x.creado.slice(11, 16), fotos: x.fotos, mensaje: x.error }));
    const todo = locales.concat(lista || []);
    $('h-lista').innerHTML = todo.length ? todo.map((m) => {
      const e = EST_TXT[m.estado] || [m.estado, ''];
      return '<div class="item ' + e[1] + '"><span class="t">' + esc(TIPO_TXT[m.tipo] || m.tipo) + ' · ' + esc(etq(m)) + '</span>' + (m.recepcion ? ' <span class="s">' + esc(m.recepcion) + '</span>' : '') +
        '<br><span class="s">' + esc(m.actividad) + '<br>' + esc(m.recibido) + ' · ' + (m.fotos || []).length + ' foto(s)<br><b>' + esc(e[0]) + '</b>' +
        (m.mensaje ? ' · ' + esc(m.mensaje) : '') + '</span></div>';
    }).join('') : '<p class="nota">Aún no envías registros.</p>';
  }

  // ── Cuenta ──
  async function cambiarCodigo(ev) {
    ev.preventDefault();
    try {
      const r = await api('cambiarCodigo', { actual: $('u-actual').value, nuevo: $('u-nuevo').value });
      if (r.ok) { $('u-actual').value = $('u-nuevo').value = ''; estado('u-estado', 'ok', 'Clave cambiada.'); }
      else estado('u-estado', 'error', r.error);
    } catch (e) { estado('u-estado', 'error', 'No se pudo cambiar.', e.message); }
  }

  // ── Arranque ──
  const vistaPrevia = leer(K.vistaAct, '');      // la vista en que estaba antes de que el celular cerrara la página
  document.addEventListener('DOMContentLoaded', async () => {
    $('version').textContent = VERSION;
    document.querySelectorAll('[data-ir]').forEach((b) => b.addEventListener('click', () => ir(b.dataset.ir)));
    document.querySelectorAll('[data-filtro]').forEach((b) => b.addEventListener('click', () => { st.filtro.st = b.dataset.filtro; st.pagina = 60; ir('lista'); }));
    $('f-login').addEventListener('submit', ingresar);
    $('f-definir').addEventListener('submit', definirCodigo);
    $('f-cuenta').addEventListener('submit', cambiarCodigo);
    $('f-cerrar').addEventListener('submit', enviarCierre);
    $('f-nuevo').addEventListener('submit', enviarNuevo);
    $('f-nuevo').addEventListener('change', () => { const d = datosNuevo(); guardar(K.bor, d); });
    $('b-salir').addEventListener('click', salir);
    $('b-actualizar').addEventListener('click', sincronizarConPlanInfra);
    $('x-estado-ot').addEventListener('click', abrirCambioEstado);
    $('f-estado').addEventListener('submit', enviarCambioEstado);
    $('x-editar').addEventListener('click', abrirEditarTag);
    $('f-tagedit').addEventListener('submit', enviarEditarTag);
    $('t-estado').addEventListener('change', (e) => { st.filtro.estado = e.target.value; pintarLista(); });
    $('t-q').addEventListener('input', (e) => { st.filtro.q = e.target.value.trim(); st.pagina = 60; pintarLista(); });
    $('t-crit').addEventListener('change', (e) => { st.filtro.crit = e.target.value; pintarLista(); });
    document.querySelectorAll('#t-chips .ch').forEach((c) => c.addEventListener('click', () => { st.filtro.st = c.dataset.st; st.pagina = 60; pintarLista(); }));
    $('t-mas').addEventListener('click', () => { st.pagina += 60; pintarLista(); });
    st.vista = leer(K.vista, 'arbol') === 'lista' ? 'lista' : 'arbol'; st.abiertos = new Set(leer(K.abiertos, []));
    document.querySelectorAll('#t-vista button').forEach((b) => b.addEventListener('click', () => { st.vista = b.dataset.vista; guardar(K.vista, st.vista); pintarLista(); }));
    ['q-planta', 'q-zona', 'q-fecha', 'q-hora'].forEach((id) => $(id).addEventListener('change', leerCabeceraInsp));
    $('ub-volver').addEventListener('click', ubAtras);
    $('q-volver').addEventListener('click', () => ir(st.insp && st.insp.ub_k ? 'ubic' : 'inicio'));
    $('ub-q').addEventListener('input', (e) => { st.ub.q = e.target.value; pintarUb(); });
    $('ub-agregar').addEventListener('click', () => abrirFormUb('nueva'));
    $('ub-editar').addEventListener('click', () => abrirFormUb('editar'));
    $('ub-fotos').addEventListener('click', () => ir('ubic-fotos'));
    $('uf-volver').addEventListener('click', () => ir('ubic'));
    $('ufo-volver').addEventListener('click', () => ir('ubic'));
    $('f-ubic').addEventListener('submit', guardarFormUb);
    $('q-enviar').addEventListener('click', enviarInsp);
    $('q-descartar').addEventListener('click', descartarInsp);
    $('x-proceso').addEventListener('click', marcarProceso);
    $('x-volver').addEventListener('click', () => ir(st.volverPlan ? 'plan' : 'lista'));
    $('x-programar').addEventListener('click', () => { st.prVolver = 'detalle'; abrirProgramar(st.tag); });
    $('pr-volver').addEventListener('click', () => ir(st.prVolver === 'plan' ? 'plan' : 'detalle'));
    $('f-programar').addEventListener('submit', enviarProgramacion);
    $('pr-buscar').addEventListener('input', pintarEquipo);
    $('pr-resp').addEventListener('change', () => { st.pr.resp = $('pr-resp').value; });
    $('pr-mas').addEventListener('click', () => { const u = st.pr.bloques[st.pr.bloques.length - 1] || { fecha: hoyIso(), desde: '08:00', hasta: '10:00' };
      if (st.pr.bloques.length < 10) st.pr.bloques.push({ fecha: sumarDias(u.fecha || hoyIso(), 1), desde: u.desde, hasta: u.hasta }); pintarBloques(); pintarEquipo(); });
    document.querySelectorAll('#pl-tabs button').forEach((b) => b.addEventListener('click', () => { st.plan.tab = b.dataset.pltab; pintarPlan(); }));
    $('pl-prev').addEventListener('click', () => { st.plan.dia = sumarDias(st.plan.dia, st.plan.tab === 'dia' ? -1 : -7); pintarPlan(); });
    $('pl-next').addEventListener('click', () => { st.plan.dia = sumarDias(st.plan.dia, st.plan.tab === 'dia' ? 1 : 7); pintarPlan(); });
    $('x-cerrar').addEventListener('click', abrirCierre);
    $('x-enviar-fotos').addEventListener('click', subirFotosTag);
    $('x-cancelar').addEventListener('click', () => { st.fotosTag.forEach((f) => fotoBorrar(f.foto_id)); st.fotosTag = []; pintarNuevasFotos(); });
    $('in-camara').addEventListener('change', fotosElegidas);
    $('in-galeria').addEventListener('change', fotosElegidas);
    $('visor-cerrar').addEventListener('click', () => { $('visor').classList.add('oculto'); $('visor-img').src = ''; });
    $('p-sync').addEventListener('click', sincronizar);
    $('sync').addEventListener('click', () => { if (st.sesion) { ir('pendientes'); sincronizar(); } });
    window.addEventListener('online', () => { conexion(); pintarSync(); sincronizar(); });
    window.addEventListener('offline', () => { conexion(); pintarSync(); });
    conexion();
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
    $('l-usuario').value = leer(K.ult, '');
    st.sesion = leer(K.ses, null); st.cat = leer(K.cat, null);
    if (!st.sesion) { ir('login'); return; }
    if (st.sesion.cambiar) { ir('definir'); return; }
    ir('inicio'); pintarSync();
    if (vistaPrevia === 'inspeccion' && leer(K.insp, null)) ir('inspeccion');
    else if (vistaPrevia === 'ubic-fotos' && leer(K.ubk, null) != null) { st.ub.k = leer(K.ubk, ''); ir('ubic-fotos'); }      // volvió de la cámara: seguir en la inspección
    await cargarCatalogo(); if (!$('v-inicio').hidden) pintarInicio(); sincronizar();
    setInterval(() => { if (navigator.onLine && misPendientes().length) sincronizar(); }, 60000);
  });
})();
