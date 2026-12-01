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

  const VERSION = 'tt-v3';
  const API = (window.TT_CONFIG || {}).API_URL || '';
  const K = { ses: 'tt_sesion', cat: 'tt_catalogo', cola: 'tt_cola', disp: 'tt_dispositivo', ult: 'tt_ultimo_usuario', hist: 'tt_historial_', bor: 'tt_borrador_nuevo', vista: 'tt_vista_lista', abiertos: 'tt_arbol_abiertos' };
  const $ = (id) => document.getElementById(id);
  const st = { sesion: null, cat: null, tag: null, sinc: false, filtro: { st: 'Pendiente', q: '', planta: '', crit: '' }, pagina: 60,
    fotosCierre: [], fotosNuevo: [], fotosTag: [], fotosServidor: {}, vista: 'arbol', abiertos: new Set() };
  const TIPO_TXT = { foto: 'Fotos', estado: 'En Proceso', cierre: 'Cierre', nuevo: 'Nuevo TAG' };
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
    const f = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * f); c.height = Math.round(img.naturalHeight * f);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', calidad);
  }
  /** Reduce la foto (≈ 300 KB) y crea su miniatura; queda en IndexedDB hasta que Google la recibe. */
  async function procesarFoto(file, momento) {
    const img = await cargarImagen(file);
    const grande = reducir(img, MAX_LADO, CALIDAD), mini = reducir(img, MINI_LADO, 0.6);
    const foto = { foto_id: uuid(), momento: momento, mini: mini, subida: false };
    await fotoGuardar(foto.foto_id, { datos: grande.split(',')[1], mini: mini });
    return foto;
  }
  let destinoFotos = null;
  function pedirFotos(camara, destino) { destinoFotos = destino; const i = camara ? $('in-camara') : $('in-galeria'); i.value = ''; i.click(); }
  async function fotosElegidas(ev) {
    const files = Array.from(ev.target.files || []); const d = destinoFotos; destinoFotos = null;
    if (!d || !files.length) return;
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
  function pintarSelector(cont, lista, momento, etiqueta, estadoId, alCambiar) {
    const c = $(cont);
    const repintar = () => { pintarSelector(cont, lista, momento, etiqueta, estadoId, alCambiar); if (alCambiar) alCambiar(); };
    c.innerHTML = lista.map((f, i) => '<div class="ft"><img src="' + f.mini + '" alt=""><span>' + esc(etiqueta) + '</span><span class="x" data-quitar="' + i + '">✕</span></div>').join('') +
      (lista.length < MAX_FOTOS ? '<button type="button" class="ft add" data-cam="1"><div><b>📷</b>Cámara</div></button><button type="button" class="ft add" data-cam="0"><div><b>🖼</b>Galería</div></button>' : '');
    c.querySelectorAll('[data-quitar]').forEach((b) => b.addEventListener('click', () => { const f = lista.splice(Number(b.dataset.quitar), 1)[0]; if (f) fotoBorrar(f.foto_id); repintar(); }));
    c.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => pedirFotos(b.dataset.cam === '1', { lista: lista, momento: momento, estado: estadoId, pintar: repintar })));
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
    if (vista === 'inicio') pintarInicio();
    if (vista === 'lista') pintarLista();
    if (vista === 'nuevo') abrirNuevo();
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
      if (r.ok) { st.cat = r.catalogo; st.nombresArbol = null; guardar(K.cat, st.cat); return true; }
      estado('x-estado', 'error', r.error || 'No se pudieron obtener los TAG.');
    } catch (e) { st.cat = st.cat || leer(K.cat, null); }
    return false;
  }
  function tags() { return (st.cat && st.cat.tags) || []; }
  function pintarInicio() {
    if (!st.sesion) return;
    $('i-nombre').textContent = st.sesion.nombre;
    $('i-rol').textContent = st.sesion.rol === 'supervisor' ? 'SUPERVISOR' : 'TÉCNICO';
    const n = (s) => tags().filter((t) => t.status_sp === s).length;
    $('i-n-pend').textContent = st.cat ? n('Pendiente') : '–';
    $('i-n-proc').textContent = st.cat ? n('En Proceso') : '–';
    $('i-n-prog').textContent = st.cat ? n('Programada') : '–';
    $('i-datos').textContent = st.cat ? 'Datos de Plan Infra al ' + String(st.cat.publicado || '—').replace('T', ' ') + ' · ' + tags().length + ' TAG abiertos'
      : 'Sin datos todavía. Toca «Actualizar datos» con conexión.';
    const h = $('i-hoja'); if (st.cat && st.cat.hoja) { h.href = st.cat.hoja; h.classList.remove('oculto'); } else h.classList.add('oculto');
    const p = misPendientes().length; $('i-pend').textContent = p ? String(p) : '';
    document.querySelectorAll('[data-modulo]').forEach((m) => { m.hidden = (st.sesion.modulos || ['tag']).indexOf(m.dataset.modulo) === -1; });
  }

  // ── Lista de TAG ──
  function claseEstado(s) { return s === 'En Proceso' ? 'proc' : s === 'Programada' ? 'prog' : s === 'Realizada' ? 'ok' : ''; }
  function movilDe(t) {
    const local = misPendientes().filter((x) => x.tag === t.tag && (x.tipo === 'cierre' || x.tipo === 'estado')).pop();
    if (local) return { tipo: local.tipo, txt: (local.tipo === 'cierre' ? 'Cierre' : 'En Proceso') + ' guardado en el teléfono' };
    if (t.movil) return { tipo: t.movil.tipo, txt: (t.movil.tipo === 'cierre' ? 'Cierre enviado' : 'En Proceso enviado') + ' por ' + t.movil.nombre + ' · por aplicar' };
    return null;
  }
  function rutaTexto(t) {
    if (!st.nombresArbol) { st.nombresArbol = {}; ((st.cat && st.cat.arbol) || []).forEach((n) => { st.nombresArbol[n.k] = n.n; }); }
    return String(t.ruta || '').split('>').map((k) => st.nombresArbol[k] || '').join(' ');
  }
  function filtrados() {
    const f = st.filtro, q = f.q.toLowerCase();
    return tags().filter((t) => (!f.st || t.status_sp === f.st) && (!f.planta || t.planta === f.planta) && (!f.crit || t.criticidad === f.crit) &&
      (!q || [t.tag, t.actividad, t.ubicacion, t.sub_ubicacion, t.observacion, t.zona, rutaTexto(t)].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => ((ORDEN_CRIT[a.criticidad] ?? 3) - (ORDEN_CRIT[b.criticidad] ?? 3)) || String(b.levantamiento).localeCompare(String(a.levantamiento)));
  }
  function pintarLista() {
    const sel = $('t-planta'), actual = st.filtro.planta;
    const plantas = [...new Set(tags().map((t) => t.planta).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">Planta: Todas</option>' + plantas.map((p) => '<option' + (p === actual ? ' selected' : '') + '>' + esc(p) + '</option>').join('');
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
    document.querySelectorAll('#t-lista [data-tag]').forEach((b) => b.addEventListener('click', () => abrirTag(b.dataset.tag, Number(b.dataset.id))));
  }
  function tarjetaTag(t) {
    const m = movilDe(t), ce = claseEstado(t.status_sp);
    return '<button type="button" class="tg ' + ce + '" data-tag="' + esc(t.tag) + '" data-id="' + esc(t.id) + '">' +
      '<span class="l1"><span class="num">' + esc(t.tag || 'Sin TAG') + '</span>' + (t.criticidad ? '<span class="crit ' + esc(t.criticidad.toLowerCase()) + '">' + esc(t.criticidad) + '</span>' : '') + '</span>' +
      '<span class="act">' + esc(t.actividad) + '</span>' +
      '<span class="s">' + esc([t.ubicacion, t.sub_ubicacion].filter(Boolean).join(' › ')) + '</span>' +
      (m ? '<span class="s" style="color:var(--ambar);font-weight:700">⏳ ' + esc(m.txt) + '</span>' : '') +
      '<span class="pie2"><span>Levantado ' + esc(fechaCorta(t.levantamiento)) + '</span><span>📷 ' + (t.fotos || 0) + ' · <span class="est ' + ce + '">' + esc(t.status_sp) + '</span></span></span></button>';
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
    $('x-datos').innerHTML = fila('Status', '<span class="est ' + claseEstado(t.status_sp) + '">' + esc(t.status_sp) + '</span>') +
      fila('Planta / Zona', esc([t.planta, t.zona].filter(Boolean).join(' · '))) +
      fila('Ubicación', esc([t.ubicacion, t.sub_ubicacion].filter(Boolean).join(' › '))) +
      fila('Clase', esc([t.clase, t.clase_m].filter(Boolean).join(' · '))) +
      fila('Responsable', esc(t.responsable)) + fila('Levantado', esc(fechaCorta(t.levantamiento))) +
      fila('Observación', esc(t.observacion)) + fila('OT SAP', esc(t.ot_sap || '—'));
    pintarEstadoTag();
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
    $('x-proceso').hidden = t.status_sp === 'En Proceso' || !!(m && m.tipo !== 'foto');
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
      '<button type="button" class="ft add" data-cam="1"><div><b>📷</b>Cámara</div></button><button type="button" class="ft add" data-cam="0"><div><b>🖼</b>Galería</div></button>';
    $('x-fotos').querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => verFoto(todas[Number(b.dataset.i)])));
    $('x-fotos').querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => pedirFotos(b.dataset.cam === '1',
      { lista: st.fotosTag, momento: 'antes', estado: 'x-estado-fotos', pintar: pintarNuevasFotos })));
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
        pintarEstadoTag(); pintarFotosTag();
      }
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
      return '<div class="item ' + e[1] + '"><span class="t">' + esc(TIPO_TXT[x.tipo]) + ' · ' + esc(x.tag) + (x.tipo === 'nuevo' ? ' (propuesto)' : '') + '</span><br>' +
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
      return '<div class="item ' + e[1] + '"><span class="t">' + esc(TIPO_TXT[m.tipo] || m.tipo) + ' · ' + esc(m.tag) + '</span>' + (m.recepcion ? ' <span class="s">' + esc(m.recepcion) + '</span>' : '') +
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
    $('b-actualizar').addEventListener('click', async () => { $('i-datos').textContent = 'Actualizando…'; await cargarCatalogo(); pintarInicio(); sincronizar(); });
    $('t-q').addEventListener('input', (e) => { st.filtro.q = e.target.value.trim(); st.pagina = 60; pintarLista(); });
    $('t-planta').addEventListener('change', (e) => { st.filtro.planta = e.target.value; pintarLista(); });
    $('t-crit').addEventListener('change', (e) => { st.filtro.crit = e.target.value; pintarLista(); });
    document.querySelectorAll('#t-chips .ch').forEach((c) => c.addEventListener('click', () => { st.filtro.st = c.dataset.st; st.pagina = 60; pintarLista(); }));
    $('t-mas').addEventListener('click', () => { st.pagina += 60; pintarLista(); });
    st.vista = leer(K.vista, 'arbol') === 'lista' ? 'lista' : 'arbol'; st.abiertos = new Set(leer(K.abiertos, []));
    document.querySelectorAll('#t-vista button').forEach((b) => b.addEventListener('click', () => { st.vista = b.dataset.vista; guardar(K.vista, st.vista); pintarLista(); }));
    $('x-proceso').addEventListener('click', marcarProceso);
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
    await cargarCatalogo(); if (!$('v-inicio').hidden) pintarInicio(); sincronizar();
    setInterval(() => { if (navigator.onLine && misPendientes().length) sincronizar(); }, 60000);
  });
})();
