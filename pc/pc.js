/* Inspecciones de infraestructura · página para PC (alternativa a la pantalla /auditorias de Plan Infra).
 *
 * Usa el MISMO servidor, usuarios y tipo de registro («inspeccion») que la app del celular: Plan Infra la aplica igual
 * y el celular no cambia. Borradores, cola de envío y fotos quedan en este navegador (IndexedDB) hasta que Google
 * confirma que los recibió. No hay claves privadas aquí: solo la URL pública del Apps Script (../config.js). */
(function () {
  'use strict';

  const API = (window.TT_CONFIG || {}).API_URL || '';
  const K = { ses: 'ttpc_sesion', cat: 'ttpc_catalogo', disp: 'ttpc_dispositivo', ult: 'ttpc_usuario', hist: 'ttpc_historial_' };
  const BASE = { plantas: [], zonas: ['Planta de Masas', 'Planta de Carnes'], checklist: [
    { c: 'Pisos', e: ['Estructura', 'Sellos', 'Pintura (demarcación)', 'Zócalos'] },
    { c: 'Desagües', e: ['Tapa/Rejilla', 'Canastillo', 'Estructura', 'Sellos'] },
    { c: 'Paredes/Paneles', e: ['Estructura', 'Sellos (Termopanel)', 'Ventanas', 'Pintura'] },
    { c: 'Puertas/Accesos', e: ['Estructura', 'Manillas', 'Gomas', 'Brazo hidráulico', 'Burletes (por plagas)'] },
    { c: 'Techos', e: ['Estructura', 'Pintura', 'Luminarias'] }] };
  const RES = { conforme: ['Conforme', '#198754'], no_conforme: ['No conforme', '#dc3545'], na: ['No aplica', '#6c757d'] };
  const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const ESTADO = {
    planificada: ['Planificada', 'chip-media'], en_curso: ['En curso', 'chip-baja'], cerrada: ['Cerrada', 'chip-muted'],
    por_enviar: ['Por enviar', 'chip-alta'], pendiente_aplicar: ['Por aplicar en Plan Infra', 'chip-media'],
    aplicado: ['Aplicada en Plan Infra', 'chip-baja'], rechazado: ['Rechazada en Plan Infra', 'chip-critica'],
    rechazado_google: ['Rechazada por el servidor', 'chip-critica'],
  };
  const SIN_P = 'Sin planta asignada', SIN_A = 'Sin área';
  const MAX_LADO = 1600, CALIDAD = 0.72, MINI_LADO = 220, MAX_FOTOS_ITEM = 8, MAX_FOTOS = 60;

  const $ = (id) => document.getElementById(id);
  const st = { sesion: null, cat: null, hist: [], cola: [], borradores: [], borrador: null, nueva: null, filtros: {},
    sinc: false, pidiendo: false, aviso: null, fotoItem: null };

  // ── Utilidades ──
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p2 = (n) => String(n).padStart(2, '0');
  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };
  function ahoraIso() { const d = new Date(); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()); }
  const hoyIso = () => ahoraIso().slice(0, 10);
  function fechaCorta(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '-' + m[2] + '-' + m[1] : String(iso || ''); }
  function mesTexto(m) { const x = /^(\d{4})-(\d{2})$/.exec(m || ''); return x ? MESES[Number(x[2]) - 1] + ' ' + x[1] : 'Sin fecha'; }
  const memoria = {};
  const leer = (k, def) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : (k in memoria ? memoria[k] : def); } catch (e) { return k in memoria ? memoria[k] : def; } };
  const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); delete memoria[k]; } catch (e) { memoria[k] = v; } };
  const borrar = (k) => { delete memoria[k]; try { localStorage.removeItem(k); } catch (e) { /* nada */ } };
  function dispositivo() { let d = leer(K.disp, ''); if (!d) { d = 'PC-' + uuid().slice(0, 8); guardar(K.disp, d); } return d; }

  // ── IndexedDB: borradores, cola de envío y fotos (con respaldo en memoria si el navegador no deja guardar) ──
  const mem = { borradores: new Map(), cola: new Map(), fotos: new Map() };
  let dbp = null;
  function idb() {
    if (!dbp) dbp = new Promise((ok, mal) => {
      if (!window.indexedDB) { mal(new Error('sin IndexedDB')); return; }
      const r = indexedDB.open('tag_terreno_pc', 1);
      r.onupgradeneeded = () => { ['borradores', 'cola', 'fotos'].forEach((n) => r.result.createObjectStore(n)); };
      r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
    });
    return dbp;
  }
  function pedir(almacen, modo, accion) {
    return idb().then((db) => new Promise((ok, mal) => {
      const t = db.transaction(almacen, modo), r = accion(t.objectStore(almacen));
      t.oncomplete = () => ok(r && r.result); t.onerror = () => mal(t.error); t.onabort = () => mal(t.error);
    }));
  }
  async function poner(a, k, v) { try { await pedir(a, 'readwrite', (s) => s.put(v, k)); mem[a].delete(k); return true; } catch (e) { mem[a].set(k, v); return false; } }
  async function traer(a, k) { if (mem[a].has(k)) return mem[a].get(k); try { return (await pedir(a, 'readonly', (s) => s.get(k))) || null; } catch (e) { return null; } }
  async function todos(a) {
    let l = []; try { l = (await pedir(a, 'readonly', (s) => s.getAll())) || []; } catch (e) { l = []; }
    return l.concat(Array.from(mem[a].values()));
  }
  async function quitar(a, k) { mem[a].delete(k); try { await pedir(a, 'readwrite', (s) => s.delete(k)); } catch (e) { /* nada */ } }

  // ── Fotos: se reducen en el PC antes de subirlas (igual que en el celular) ──
  function cargarImagen(file) {
    return new Promise((ok, mal) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); ok(img); };
      img.onerror = () => { URL.revokeObjectURL(url); mal(new Error('No se pudo leer «' + file.name + '»: usa fotos JPG o PNG.')); };
      img.src = url;
    });
  }
  function reducir(img, lado, calidad) {
    const an = img.naturalWidth || img.width, al = img.naturalHeight || img.height, f = Math.min(1, lado / Math.max(an, al));
    const c = document.createElement('canvas');
    c.width = Math.round(an * f); c.height = Math.round(al * f);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { url: c.toDataURL('image/jpeg', calidad), canvas: c };
  }
  async function procesarFoto(file) {
    const img = await cargarImagen(file), g = reducir(img, MAX_LADO, CALIDAD), mini = reducir(g.canvas, MINI_LADO, 0.6).url;
    img.src = ''; g.canvas.width = g.canvas.height = 1;
    const foto = { foto_id: uuid(), mini: mini };
    await poner('fotos', foto.foto_id, { datos: g.url.split(',')[1], mini: mini });
    return foto;
  }

  // ── Comunicación con Apps Script (text/plain: sin consulta previa CORS) ──
  async function api(accion, datos, espera) {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(API)) throw new Error('Falta configurar la URL del servidor (config.js).');
    const cuerpo = Object.assign({ accion: accion }, datos || {});
    if (st.sesion) cuerpo.token = st.sesion.token;
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), espera || 45000);
    try {
      const r = await fetch(API, { method: 'POST', body: JSON.stringify(cuerpo), redirect: 'follow', signal: ctrl.signal });
      if (!r.ok) throw new Error('El servidor respondió HTTP ' + r.status + '.');
      const j = await r.json();
      if (j && j.codigo === 'SESION' && accion !== 'login' && accion !== 'sal') sesionVencida(j.error);
      return j;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('El servidor no respondió a tiempo.');
      if (!navigator.onLine) throw new Error('Sin conexión a Internet.');
      if (e instanceof TypeError) throw new Error('No se pudo conectar con el servidor.');
      throw e;
    } finally { clearTimeout(t); }
  }
  function fallo(r, def) { const e = new Error((r && r.error) || def); e.codigo = r && r.codigo; return e; }

  // ── Sesión ──
  function mensaje(id, texto, tipo) { const e = $(id); e.textContent = texto || ''; e.className = 'small mt-2 ' + (tipo === 'error' ? 'text-danger' : 'text-muted'); }
  function mostrarLogin(msg) {
    $('p-app').hidden = true; $('p-login').hidden = false; $('f-login').hidden = false; $('f-definir').hidden = true;
    $('l-usuario').value = $('l-usuario').value || leer(K.ult, ''); $('l-clave').value = '';
    mensaje('l-msg', msg || '');
  }
  function mostrarDefinir() { $('p-app').hidden = true; $('p-login').hidden = false; $('f-login').hidden = true; $('f-definir').hidden = false; }
  function sesionVencida(msg) {
    st.sesion = null; st.borrador = null; borrar(K.ses);
    mostrarLogin((msg || 'Tu sesión venció.') + ' Los borradores y envíos pendientes se conservan en este PC.');
  }
  /** Huella argon2id con la sal y los parámetros con que Plan Infra guarda la clave (ver argon2.js). */
  function huellaClave(clave, s) {
    const sal = Uint8Array.from(atob(s.sal), (c) => c.charCodeAt(0));
    return btoa(String.fromCharCode.apply(null, argon2id(new TextEncoder().encode(clave), sal, { m: s.m, t: s.t, p: s.p, largo: s.largo })));
  }
  async function ingresar(ev) {
    ev.preventDefault();
    const usuario = $('l-usuario').value.trim().toLowerCase(), codigo = $('l-clave').value;
    mensaje('l-msg', 'Verificando…'); $('l-boton').disabled = true;
    try {
      const datos = { usuario: usuario, dispositivo: dispositivo() };
      const s = await api('sal', { usuario: usuario });
      if (s.ok && s.tipo === 'pi') {                               // cuenta de Plan Infra: la clave no sale de este PC
        mensaje('l-msg', 'Verificando tu clave…');
        await new Promise((r) => setTimeout(r, 50));               // que el aviso se alcance a ver
        datos.prueba = huellaClave(codigo, s);
      } else datos.codigo = codigo;                                // usuario de la app del celular
      const r = await api('login', datos);
      if (!r.ok) { mensaje('l-msg', r.error || 'No se pudo ingresar.', 'error'); return; }
      st.sesion = { token: r.token, usuario: r.usuario, nombre: r.nombre, rol: r.rol, modulos: r.modulos || [], cambiar: r.cambiar, pi: !!r.pi };
      guardar(K.ses, st.sesion); guardar(K.ult, r.usuario); $('l-clave').value = ''; mensaje('l-msg', '');
      if (r.cambiar) mostrarDefinir(); else await entrar();
    } catch (e) { mensaje('l-msg', 'No se pudo ingresar. ' + e.message, 'error'); } finally { $('l-boton').disabled = false; }
  }
  async function definirClave(ev) {
    ev.preventDefault();
    const n = $('d-nueva').value;
    if (n.length < 6) { mensaje('d-msg', 'La clave debe tener al menos 6 caracteres.', 'error'); return; }
    if (n !== $('d-repetir').value) { mensaje('d-msg', 'Las claves no coinciden.', 'error'); return; }
    try {
      const r = await api('definirCodigo', { nuevo: n });
      if (!r.ok) { mensaje('d-msg', r.error, 'error'); return; }
      st.sesion.cambiar = false; guardar(K.ses, st.sesion); $('d-nueva').value = $('d-repetir').value = ''; mensaje('d-msg', '');
      await entrar();
    } catch (e) { mensaje('d-msg', 'No se pudo guardar. ' + e.message, 'error'); }
  }
  async function salir() {
    if (st.cola.length && !confirm('Tienes ' + st.cola.length + ' envío(s) sin terminar. Se conservan en este PC y se envían cuando vuelvas a ingresar. ¿Cerrar sesión?')) return;
    try { await api('salir', {}, 10000); } catch (e) { /* sin conexión: igual se cierra aquí */ }
    st.sesion = null; st.cat = null; st.hist = []; st.borrador = null; st.nueva = null; st.filtros = {};
    borrar(K.ses); borrar(K.cat); history.replaceState(null, '', location.pathname); mostrarLogin('');
  }
  async function entrar() {
    $('p-login').hidden = true; $('p-app').hidden = false;
    $('t-nombre').textContent = st.sesion.nombre;
    $('t-clave').hidden = !!st.sesion.pi;                          // la clave de Plan Infra se cambia en Plan Infra
    $('t-inicial').textContent = st.sesion.nombre.split(/\s+/).slice(0, 2).map((x) => x.charAt(0)).join('').toUpperCase();
    st.cat = leer(K.cat, null); st.hist = leer(K.hist + st.sesion.usuario, []);
    await recargarLocal(); await pintar();
    await actualizarDatos();
    sincronizar();
  }

  // ── Datos publicados por Plan Infra ──
  async function cargarCatalogo() {
    const r = await api('catalogo', {});
    if (!r.ok) throw fallo(r, 'No se pudieron obtener los datos.');
    const c = r.catalogo;
    st.cat = { arbol: c.arbol || [], infra: c.infra || null, insp_pendientes: c.insp_pendientes || [], publicado: c.publicado || '',
      modulos: c.modulos || [], campos_pc: !!c.campos_pc, sync: c.sync || {} };
    guardar(K.cat, st.cat);
  }
  async function cargarHistorial() {
    if (!st.sesion) return;
    const r = await api('historial', {});
    if (!r.ok) throw fallo(r, 'No se pudo consultar tus envíos.');
    st.hist = (r.movimientos || []).filter((m) => m.tipo === 'inspeccion'); guardar(K.hist + st.sesion.usuario, st.hist);
  }
  async function actualizarDatos() {
    if (!st.sesion) return;
    const primera = !st.cat;
    try { await cargarCatalogo(); await cargarHistorial(); pintarDatos(); }
    catch (e) { pintarDatos('Sin conexión con el servidor: se muestran los últimos datos.'); }
    repintar(primera);
  }
  const inf = () => Object.assign({}, BASE, (st.cat && st.cat.infra) || {});
  /** «Responsable» y «Observaciones generales» solo se envían si el servidor Y Plan Infra ya saben guardarlos. */
  const admiteCampos = () => !!(st.cat && st.cat.campos_pc && st.cat.infra && st.cat.infra.admite_responsable);

  // ── Árbol de ubicaciones (el mismo que publica Plan Infra para la app) ──
  function arbol() {
    const nodos = (st.cat && st.cat.arbol) || [], por = {}, hijos = {};
    nodos.forEach((n) => { por[n.k] = n; (hijos[n.p] = hijos[n.p] || []).push(n); });
    return { por: por, hijos: hijos };
  }
  function rutaDe(k) { const a = arbol(), r = []; for (let n = a.por[k], i = 0; n && i < 10; n = a.por[n.p], i++) r.unshift(n); return r; }
  const nombreRuta = (k) => rutaDe(k).map((n) => n.n).join(' › ');
  function arbolHtml(elegido) {
    const a = arbol();
    const nodo = (n, nivel) => {
      const h = a.hijos[n.k] || [];
      const boton = ['area', 'sector', 'subsector'].indexOf(n.l) !== -1 ? '<button type="button" class="btn btn-xs btn-outline-primary ms-auto" data-elegir="' + esc(n.k) + '">Elegir</button>' : '';
      const abierto = nivel <= 1 || rutaDe(elegido).some((x) => x.k === n.k);
      return '<div class="ubi-node' + (n.k === elegido ? ' elegido' : '') + '" data-k="' + esc(n.k) + '" style="margin-left:' + (nivel ? 1.1 : 0) + 'rem">' + (h.length
        ? '<details' + (abierto ? ' open' : '') + '><summary class="d-flex align-items-center gap-2 py-1 px-1"><i class="bi ' + (nivel ? 'bi-folder2' : 'bi-building text-primary') + '"></i><span class="fw-semibold">' + esc(n.n) + '</span>' + boton + '</summary>' + h.map((x) => nodo(x, nivel + 1)).join('') + '</details>'
        : '<div class="hoja d-flex align-items-center gap-2 py-1 px-1"><i class="bi bi-geo-alt"></i><span>' + esc(n.n) + '</span>' + boton + '</div>') + '</div>';
    };
    const raices = a.hijos[''] || [];
    return raices.length ? raices.map((n) => nodo(n, 0)).join('') : '<p class="text-muted small mb-0">Plan Infra aún no publica el árbol de ubicaciones: usa «Sincronizar».</p>';
  }
  /** Datos de la inspección que salen de la ubicación elegida (igual que en la app del celular). */
  function deUbicacion(k) {
    const r = rutaDe(k);
    if (!r.length) return { ub_k: '', ubic: [], ub_nombre: '', planta_id: '', zona: '' };
    const raiz = /^plant:(\d+)$/.exec(r[0].k);
    return { ub_k: k, ubic: r.map((n) => n.k), ub_nombre: r.map((n) => n.n).join(' › '), planta_id: raiz ? raiz[1] : '', zona: (r.length > 1 ? r.slice(1) : r).map((n) => n.n).join(' › ') };
  }

  // ── Datos locales del usuario ──
  async function recargarLocal() {
    if (!st.sesion) return;
    const u = st.sesion.usuario;
    st.cola = (await todos('cola')).filter((x) => x.usuario === u).sort((a, b) => b.creado.localeCompare(a.creado));
    st.borradores = (await todos('borradores')).filter((x) => x.usuario === u).sort((a, b) => b.creado.localeCompare(a.creado));
    const n = st.cola.length; $('n-pend').hidden = !n; $('n-pend').textContent = n;
  }
  /** Mis inspecciones: las que aún salen de este PC y las que ya recibió Google. */
  function misEnvios() {
    const locales = st.cola.map((x) => ({ local: true, origen_id: x.origen_id, recepcion: '', enviado: fechaCorta(x.creado) + ' ' + x.creado.slice(11, 16),
      datos: x.datos, fotos: x.fotos, mensaje: x.error, estado: x.estado === 'rechazado_google' ? 'rechazado_google' : 'por_enviar' }));
    return locales.concat(st.hist.map((m) => ({ local: false, origen_id: m.origen_id, recepcion: m.recepcion, enviado: m.recibido,
      datos: m.datos || {}, fotos: m.fotos || [], mensaje: m.mensaje, estado: m.estado })));
  }
  /** ¿Ya hay inspección de esa ubicación en ese mes? (hecha, enviada o en borrador) */
  function yaInspeccionada(k, mes, sinBorrador) {
    if (!k) return '';
    const h = (inf().hechas || []).find((x) => x.k === k && x.m === mes);
    if (h) return 'Ya hay una inspección de ' + mesTexto(mes) + ' en esta ubicación (' + h.a + ').';
    const enviada = misEnvios().filter((x) => x.estado === 'por_enviar' || x.estado === 'pendiente_aplicar')
      .concat((st.cat && st.cat.insp_pendientes) || []).some((x) => x.datos && x.datos.ub_k === k && x.datos.mes === mes);
    if (enviada) return 'Ya se envió una inspección de ' + mesTexto(mes) + ' de esta ubicación que aún no se aplica en Plan Infra.';
    return st.borradores.some((b) => b.id !== sinBorrador && b.ub_k === k && b.fecha.slice(0, 7) === mes)
      ? 'Tienes un borrador sin enviar de ' + mesTexto(mes) + ' para esta ubicación.' : '';
  }

  // ── Avisos y navegación ──
  function avisar(tipo, texto) {
    $('m-avisos').innerHTML = '<div class="alert alert-' + tipo + ' alert-dismissible py-2 small" role="alert">' + esc(texto) + '<button type="button" class="btn-close" data-cerrar aria-label="Cerrar"></button></div>';
  }
  function ir(hash) { if (location.hash === hash) pintar(); else location.hash = hash; }
  function vista() { const m = /^#\/([a-z]+)(?:\/(.+))?$/.exec(location.hash); return m ? { v: m[1], id: m[2] ? decodeURIComponent(m[2]) : '' } : { v: 'lista', id: '' }; }
  async function pintar() {
    if (!st.sesion || st.sesion.cambiar) return;
    const r = vista(), activa = r.v === 'borrador' || r.v === 'cuenta' ? 'lista' : r.v;
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === activa));
    if (st.aviso) { avisar(st.aviso[0], st.aviso[1]); st.aviso = null; }
    pintarDatos();
    const modulos = (st.cat && st.cat.modulos && st.cat.modulos.length ? st.cat.modulos : st.sesion.modulos) || [];
    if (modulos.length && modulos.indexOf('infra') === -1) { $('m-contenido').innerHTML = '<div class="alert alert-warning">Tu usuario no tiene el módulo de Inspección de infraestructura. Pídelo al responsable de Plan Infra.</div>'; return; }
    if (r.v === 'nueva') pintarNueva(); else if (r.v === 'borrador') await pintarBorrador(r.id);
    else if (r.v === 'envios') pintarEnvios(); else if (r.v === 'cuenta') pintarCuenta(); else pintarLista();
  }
  /** Repinta tras llegar datos nuevos sin pisar lo que se está escribiendo. */
  function repintar(todo) { const v = vista().v; if (todo || v === 'lista' || v === 'envios' || !location.hash) pintar(); }
  function pintarDatos(extra) {
    const p = st.cat && st.cat.publicado;
    $('t-datos').textContent = (p ? 'Datos de Plan Infra al ' + fechaCorta(p) + ' ' + p.slice(11, 16) : 'Sin datos de Plan Infra todavía') + (extra ? ' · ' + extra : '') + (navigator.onLine ? '' : ' · SIN CONEXIÓN');
  }
  const chip = (e) => { const x = ESTADO[e]; return x ? '<span class="chip ' + x[1] + '">' + esc(x[0]) + '</span>' : '—'; };
  const contarNc = (items) => (items || []).filter((i) => i.r === 'no_conforme').length;

  // ── Lista: planta › área › mes (igual que /auditorias) ──
  function filasLista() {
    const info = inf(), filas = [];
    const deRuta = (k) => { const r = rutaDe(k); return { planta: r[0] ? r[0].n : '', area: r.slice(1).map((n) => n.n).join(' › '), ubic: r.map((n) => n.n).join(' › ') }; };
    if (Array.isArray(info.lista)) info.lista.forEach((x) => filas.push({ folio: x.a, fecha: x.f, mes: (x.f || '').slice(0, 7), hora: x.h, planta: x.p, area: x.z, ubic: x.u || x.z, auditor: x.au, items: x.it, nc: x.nc, st: x.st, ot: x.ot, estado: x.e }));
    else (info.hechas || []).forEach((x) => { const u = deRuta(x.k); filas.push({ folio: x.a, fecha: '', mes: x.m, hora: '', planta: u.planta, area: u.area, ubic: u.ubic || x.k, auditor: '', items: null, nc: x.nc, st: null, ot: null, estado: '' }); });
    const propias = new Set();
    misEnvios().forEach((x) => {
      if (x.estado === 'aplicado') return;                         // ya viene en la lista de Plan Infra
      const d = x.datos, partes = ((d.ubicacion && d.ubicacion.nombre) || '').split('›').map((s) => s.trim()).filter(Boolean);
      if (d.ub_k) propias.add(d.ub_k + '|' + d.mes);
      filas.push({ folio: x.recepcion || '—', fecha: d.fecha, mes: (d.fecha || '').slice(0, 7), hora: d.hora, planta: partes[0] || d.planta, area: partes.slice(1).join(' › ') || d.zona,
        ubic: partes.join(' › ') || d.zona, auditor: d.responsable || st.sesion.nombre, items: (d.items || []).length, nc: contarNc(d.items), st: null, ot: null, estado: x.estado, mio: true });
    });
    ((st.cat && st.cat.insp_pendientes) || []).forEach((x) => {
      const d = x.datos || {}; if (!d.ub_k || propias.has(d.ub_k + '|' + d.mes)) return;
      const u = deRuta(d.ub_k);
      filas.push({ folio: '—', fecha: '', mes: d.mes, hora: '', planta: u.planta, area: u.area, ubic: u.ubic, auditor: 'Otra persona', items: null, nc: null, st: null, ot: null, estado: 'pendiente_aplicar' });
    });
    return filas;
  }
  function filtrar(filas) {
    const f = st.filtros, txt = (s) => String(s || '').toLowerCase();
    return filas.filter((x) => {
      const dia = x.fecha || (x.mes ? x.mes + '-01' : '');
      return (!f.desde || dia >= f.desde) && (!f.hasta || (dia && dia <= f.hasta)) && (!f.planta || x.planta === f.planta) &&
        (!f.zona || txt(x.area) === txt(f.zona)) && (!f.auditor || txt(x.auditor).indexOf(txt(f.auditor)) !== -1) && (!f.estado || x.estado === f.estado);
    });
  }
  function agrupar(filas) {
    const plantas = new Map();
    filas.forEach((x) => {
      const p = x.planta || SIN_P, a = (x.area || '').trim() || SIN_A, m = x.mes || '';
      if (!plantas.has(p)) plantas.set(p, new Map());
      const areas = plantas.get(p); if (!areas.has(a)) areas.set(a, new Map());
      const meses = areas.get(a); if (!meses.has(m)) meses.set(m, []);
      meses.get(m).push(x);
    });
    const orden = (ultimo) => (a, b) => ((a === ultimo) - (b === ultimo)) || a.localeCompare(b, 'es', { sensitivity: 'base' });
    return Array.from(plantas.keys()).sort(orden(SIN_P)).map((p) => {
      const areas = plantas.get(p);
      const lista = Array.from(areas.keys()).sort(orden(SIN_A)).map((a) => {
        const meses = Array.from(areas.get(a).keys()).sort().reverse().map((m) => ({ label: mesTexto(m), filas: areas.get(a).get(m).sort((x, y) => (y.fecha || '').localeCompare(x.fecha || '')) }));
        return { area: a, total: meses.reduce((n, x) => n + x.filas.length, 0), meses: meses };
      });
      return { planta: p, total: lista.reduce((n, x) => n + x.total, 0), areas: lista };
    });
  }
  function tablaGrupos(filas) {
    const n = (v) => (v == null ? '—' : v);
    return agrupar(filas).map((g) => '<div class="card mb-3"><div class="card-header d-flex justify-content-between align-items-center">' +
      '<span class="fw-bold"><i class="bi bi-building me-2"></i>' + esc(g.planta) + '</span><span class="small text-muted">' + g.total + (g.total === 1 ? ' inspección' : ' inspecciones') + '</span></div>' +
      '<div class="table-responsive"><table class="table table-hover align-middle mb-0"><thead><tr><th>Nº</th><th>Fecha</th><th>Ubicación</th><th>Auditor</th><th class="text-end">Ítems</th><th class="text-end">No conf.</th><th class="text-end">ST</th><th class="text-end">OT</th><th>Estado</th></tr></thead>' +
      g.areas.map((a) => '<tbody><tr class="table-secondary"><td colspan="9" class="fw-bold"><i class="bi bi-geo-alt me-1"></i>' + esc(a.area) + ' <span class="fw-normal text-muted">· ' + a.total + '</span></td></tr></tbody>' +
        a.meses.map((m) => '<tbody><tr class="table-light"><td colspan="9" class="fw-semibold small text-uppercase ps-4"><i class="bi bi-calendar3 me-1"></i>' + esc(m.label) + ' <span class="text-muted fw-normal">· ' + m.filas.length + '</span></td></tr>' +
          m.filas.map((x) => '<tr' + (x.mio ? ' style="cursor:pointer" data-ir="#/envios"' : '') + '><td><span class="badge text-bg-light border font-monospace">' + esc(x.folio) + '</span></td>' +
            '<td class="small">' + (x.fecha ? esc(fechaCorta(x.fecha) + ' ' + (x.hora || '')) : '—') + '</td><td class="small">' + esc(x.ubic || '—') + '</td><td class="small">' + esc(x.auditor || '—') + '</td>' +
            '<td class="text-end small">' + n(x.items) + '</td><td class="text-end small' + (x.nc ? ' text-danger fw-semibold' : '') + '">' + n(x.nc) + '</td><td class="text-end small">' + n(x.st) + '</td><td class="text-end small">' + n(x.ot) + '</td>' +
            '<td>' + chip(x.estado) + '</td></tr>').join('') + '</tbody>').join('')).join('') +
      '</table></div></div>').join('');
  }
  function pintarResultados() {
    const filas = filtrar(filasLista());
    $('r-lista').innerHTML = filas.length ? tablaGrupos(filas) : '<div class="card"><div class="card-body text-center text-muted py-4"><i class="bi bi-clipboard-check d-block fs-2 mb-1"></i>No hay inspecciones de infraestructura.</div></div>';
  }
  function pintarLista() {
    const todas = filasLista(), f = st.filtros;
    const plantas = Array.from(new Set(todas.map((x) => x.planta).filter(Boolean))).sort();
    const zonas = Array.from(new Set(todas.map((x) => x.area).filter(Boolean).concat(inf().zonas))).sort();
    const campo = (id, etiqueta, control) => '<div class="col-auto"><label class="form-label small fw-semibold" for="' + id + '">' + etiqueta + '</label>' + control + '</div>';
    const borradores = st.borradores.length ? '<div class="card mb-3 border-warning"><div class="card-header"><i class="bi bi-pencil-square me-2"></i>Borradores en este PC (sin enviar)</div>' +
      '<div class="table-responsive"><table class="table align-middle mb-0"><thead><tr><th>Ubicación</th><th>Fecha</th><th class="text-end">No conf.</th><th class="text-end">Fotos</th><th></th></tr></thead><tbody>' +
      st.borradores.map((b) => '<tr><td class="small">' + esc(b.ub_nombre || 'Sin ubicación') + '</td><td class="small">' + esc(fechaCorta(b.fecha) + ' ' + b.hora) + '</td><td class="text-end small">' + contarNc(b.items) + '</td>' +
        '<td class="text-end small">' + b.items.reduce((n, i) => n + i.f.length, 0) + '</td><td class="text-end"><a class="btn btn-xs btn-primary" href="#/borrador/' + esc(b.id) + '">Continuar</a> ' +
        '<button type="button" class="btn btn-xs btn-outline-secondary" data-descartar-borrador="' + esc(b.id) + '">Descartar</button></td></tr>').join('') + '</tbody></table></div></div>' : '';
    $('m-contenido').innerHTML = '<div class="d-flex justify-content-between align-items-start mb-3 flex-wrap gap-2"><div><h1 class="page-title mb-0">Auditorías internas de infraestructura</h1>' +
      '<p class="page-subtitle mb-0">Por planta, área y mes · hallazgos y trazabilidad ST → OT</p></div><a href="#/nueva" class="btn btn-primary btn-sm"><i class="bi bi-plus-lg me-1"></i>Nueva auditoría de infraestructura</a></div>' +
      (st.cat && !Array.isArray(inf().lista) ? '<div class="alert alert-info py-2 small">Plan Infra aún no publica la lista completa: se ven las inspecciones hechas desde la app y las tuyas.</div>' : '') +
      borradores +
      '<div class="card mb-3"><div class="card-body"><form class="row g-2 align-items-end" id="f-filtros">' +
      campo('fi-desde', 'Desde', '<input type="date" class="form-control form-control-sm" id="fi-desde" name="desde" value="' + esc(f.desde || '') + '">') +
      campo('fi-hasta', 'Hasta', '<input type="date" class="form-control form-control-sm" id="fi-hasta" name="hasta" value="' + esc(f.hasta || '') + '">') +
      campo('fi-planta', 'Planta', '<select class="form-select form-select-sm" id="fi-planta" name="planta"><option value="">Todas</option>' + plantas.map((p) => '<option' + (p === f.planta ? ' selected' : '') + '>' + esc(p) + '</option>').join('') + '</select>') +
      campo('fi-zona', 'Zona', '<input class="form-control form-control-sm" id="fi-zona" name="zona" list="zl" value="' + esc(f.zona || '') + '"><datalist id="zl">' + zonas.map((z) => '<option value="' + esc(z) + '">').join('') + '</datalist>') +
      campo('fi-auditor', 'Auditor', '<input class="form-control form-control-sm" id="fi-auditor" name="auditor" value="' + esc(f.auditor || '') + '">') +
      campo('fi-estado', 'Estado', '<select class="form-select form-select-sm" id="fi-estado" name="estado"><option value="">Todos</option>' + ['planificada', 'en_curso', 'cerrada', 'por_enviar', 'pendiente_aplicar', 'rechazado'].map((e) => '<option value="' + e + '"' + (e === f.estado ? ' selected' : '') + '>' + ESTADO[e][0] + '</option>').join('') + '</select>') +
      '<div class="col-auto"><button class="btn btn-outline-primary btn-sm"><i class="bi bi-funnel me-1"></i>Filtrar</button> <button type="button" class="btn btn-outline-secondary btn-sm" data-limpiar>Limpiar</button></div></form></div></div>' +
      '<div id="r-lista"></div>';
    pintarResultados();
  }

  // ── Nueva inspección: ubicación en el árbol, formato y datos (igual que /auditorias/infra/nueva) ──
  function camposDatos(x, conUbicacion) {
    const admite = admiteCampos();
    return '<div class="col-6 col-md-' + (conUbicacion ? 2 : 6) + '"><label class="form-label small fw-semibold" for="c-fecha">Fecha *</label><input type="date" class="form-control form-control-sm" id="c-fecha" data-campo="fecha" max="' + hoyIso() + '" value="' + esc(x.fecha) + '" required></div>' +
      '<div class="col-6 col-md-' + (conUbicacion ? 2 : 6) + '"><label class="form-label small fw-semibold" for="c-hora">Hora</label><input type="time" class="form-control form-control-sm" id="c-hora" data-campo="hora" value="' + esc(x.hora) + '"></div>' +
      (conUbicacion ? '<div class="col-md-8"><label class="form-label small fw-semibold">Planta y zona / sector (árbol de ubicaciones)</label>' +
        '<button type="button" class="form-select form-select-sm text-start" data-abrir-arbol>' + esc(x.ub_nombre || 'Sin definir — elegir en el árbol') + '</button>' +
        '<div class="border rounded p-2 mt-1 bg-white arbol" id="b-arbol" hidden><div class="mb-1"><button type="button" class="btn btn-xs btn-light" data-elegir="">Sin definir</button></div>' + arbolHtml(x.ub_k) + '</div></div>' : '') +
      '<div class="col-' + (conUbicacion ? 'md-6' : '12') + '"><label class="form-label small fw-semibold" for="c-resp">Responsable</label><input class="form-control form-control-sm" id="c-resp" data-campo="responsable" maxlength="120" value="' + esc(admite ? x.responsable : st.sesion.nombre) + '"' + (admite ? '' : ' readonly title="Queda registrado tu usuario"') + '></div>' +
      (admite ? '<div class="col-' + (conUbicacion ? 'md-6' : '12') + '"><label class="form-label small fw-semibold" for="c-obs">Observaciones generales</label><input class="form-control form-control-sm" id="c-obs" data-campo="resumen" maxlength="500" value="' + esc(x.resumen) + '"></div>' : '');
  }
  function vistaPrevia() {
    const x = st.nueva, checklist = inf().checklist, total = checklist.reduce((n, g) => n + g.e.length, 0);
    const ya = yaInspeccionada(x.k, x.fecha.slice(0, 7));
    $('n-prev').innerHTML = x.k ? (ya ? '<div class="alert alert-warning py-1 px-2 mb-2">' + esc(ya) + '</div>' : '') +
      '<div class="mb-2"><span class="badge text-bg-primary">Estándar</span> <span class="text-muted">' + total + ' ítems</span></div>' +
      checklist.map((g) => '<div class="mb-1"><b>' + esc(g.c) + '</b>: ' + g.e.map(esc).join(' · ') + '</div>').join('') : '<span class="text-muted">Elige una ubicación para ver su checklist.</span>';
    $('n-lbl').textContent = x.k ? nombreRuta(x.k) : '— ninguna —';
    $('n-crear').disabled = !x.k;
  }
  function pintarNueva() {
    if (!st.nueva) st.nueva = { k: '', fecha: hoyIso(), hora: ahoraIso().slice(11, 16), responsable: st.sesion.nombre, resumen: '' };
    $('m-contenido').innerHTML = '<a href="#/lista" class="text-decoration-none small text-muted"><i class="bi bi-arrow-left"></i> Inspecciones de infraestructura</a>' +
      '<h1 class="page-title mb-1"><i class="bi bi-clipboard-check me-1"></i>Nueva inspección de infraestructura</h1><p class="text-muted small mb-3">Elige la ubicación en el árbol y completa los datos.</p>' +
      '<div class="row g-3"><div class="col-lg-6"><div class="card"><div class="card-header small fw-semibold">1. Ubicación</div><div class="card-body">' +
      '<div class="small mb-2">Elegida: <b id="n-lbl" class="text-primary"></b></div><div class="border rounded p-2 bg-white arbol" id="n-arbol">' + arbolHtml(st.nueva.k) + '</div></div></div></div>' +
      '<div class="col-lg-6"><div class="card mb-3"><div class="card-header small fw-semibold">2. Formato que se usará</div><div class="card-body small" id="n-prev"></div></div>' +
      '<div class="card"><div class="card-header small fw-semibold">3. Datos</div><div class="card-body row g-2">' + camposDatos(st.nueva, false) + '</div></div></div>' +
      '<div class="col-12 d-flex gap-2 flex-wrap"><button type="button" class="btn btn-primary" id="n-crear" data-crear="1"><i class="bi bi-check-lg me-1"></i>Crear y completar checklist</button>' +
      '<button type="button" class="btn btn-outline-secondary" data-crear="0">Sin ubicación (estándar)</button><button type="button" class="btn btn-light" data-cancelar-nueva>Cancelar</button></div></div>';
    vistaPrevia();
  }
  async function crear(conUbicacion) {
    const x = st.nueva;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.fecha) || x.fecha > hoyIso()) { avisar('danger', 'Indica una fecha válida (no futura).'); return; }
    const k = conUbicacion ? x.k : '';
    const ya = yaInspeccionada(k, x.fecha.slice(0, 7));
    if (ya && !confirm(ya + ' ¿Hacer otra de todos modos?')) return;
    const items = [];
    inf().checklist.forEach((g) => g.e.forEach((e) => items.push({ c: g.c, e: e, r: 'conforme', o: '', f: [] })));
    const b = Object.assign({ id: uuid(), usuario: st.sesion.usuario, creado: ahoraIso(), fecha: x.fecha, hora: x.hora, responsable: x.responsable, resumen: x.resumen, items: items }, deUbicacion(k));
    if (!(await poner('borradores', b.id, b))) st.aviso = ['warning', 'Este navegador no deja guardar el borrador: no cierres la página antes de enviar.'];
    st.borrador = b; st.nueva = null; await recargarLocal(); ir('#/borrador/' + b.id);
  }

  // ── Checklist (igual que la ficha de la auditoría en Plan Infra) ──
  let reloj = null;
  function guardarBorrador() {
    const b = st.borrador; if (!b) return;
    clearTimeout(reloj); reloj = setTimeout(() => { if (st.borrador === b) poner('borradores', b.id, b); }, 250);
  }
  function celdaEvidencia(i) {
    const it = st.borrador.items[i];
    return it.f.map((f, n) => '<figure><img src="' + esc(f.mini) + '" alt="Evidencia" data-ver="' + esc(f.foto_id) + '"><button type="button" data-quitar-foto="' + i + ':' + n + '" title="Quitar">✕</button></figure>').join('') +
      (it.f.length < MAX_FOTOS_ITEM ? '<button type="button" class="btn btn-xs btn-outline-secondary agregar" data-agregar="' + i + '"><i class="bi bi-image me-1"></i>Agregar o arrastrar fotos</button>' : '');
  }
  function resumenChecklist() {
    const b = st.borrador, n = { conforme: 0, no_conforme: 0, na: 0 };
    b.items.forEach((it) => { n[it.r]++; });
    $('b-cuenta').innerHTML = '<span class="text-success">✔ ' + n.conforme + '</span> · <span class="text-danger">✖ ' + n.no_conforme + '</span> · <span class="text-muted">– ' + n.na + '</span>';
    const nc = b.items.filter((it) => it.r === 'no_conforme');
    $('b-hallazgos').innerHTML = '<div class="card-header">Hallazgos que se generarán (' + nc.length + ')</div>' + (nc.length
      ? '<ul class="list-group list-group-flush">' + nc.map((it) => '<li class="list-group-item small"><b>' + esc(it.c + ' · ' + it.e) + '</b> — ' + (it.o.trim() ? esc(it.o) : '<span class="text-danger">falta la observación</span>') + '</li>').join('') + '</ul>'
      : '<div class="card-body"><p class="text-muted small mb-0">Sin hallazgos.</p></div>');
  }
  function textoCabecera() {
    const b = st.borrador, r = b.ub_nombre.split(' › ');
    $('b-cabecera').textContent = (r[0] || 'Sin planta') + ' · ' + (b.zona || 'Sin zona') + ' · ' + fechaCorta(b.fecha) + ' ' + b.hora;
    $('b-titulo').textContent = 'Borrador · Inspección de infraestructura' + (b.zona ? ' — ' + b.zona : '');
  }
  async function pintarBorrador(id) {
    const b = st.borrador && st.borrador.id === id ? st.borrador : await traer('borradores', id);
    if (!b || b.usuario !== st.sesion.usuario) { st.aviso = ['warning', 'Ese borrador ya no existe en este PC.']; ir('#/lista'); return; }
    st.borrador = b;
    let cat = null, num = 0, filas = '';
    b.items.forEach((it, i) => {
      if (it.c !== cat) { cat = it.c; num++; filas += '<tr class="table-light"><td colspan="4" class="fw-bold small text-uppercase">' + num + '. ' + esc(it.c) + '</td></tr>'; }
      filas += '<tr data-fila="' + i + '"' + (it.r === 'no_conforme' ? ' class="es-nc"' : '') + '><td class="fw-semibold small">' + esc(it.e) + '</td><td class="col-res"><div class="btn-group btn-group-sm" role="group" aria-label="Resultado de ' + esc(it.c + ' ' + it.e) + '">' +
        Object.keys(RES).map((k) => '<input type="radio" class="btn-check" name="res_' + i + '" id="r' + i + k + '" value="' + k + '" data-res="' + i + '"' + (it.r === k ? ' checked' : '') + '><label class="btn btn-outline-secondary btn-res r-' + k + '" for="r' + i + k + '" style="color:' + RES[k][1] + ';border-color:' + RES[k][1] + '">' + RES[k][0] + '</label>').join('') +
        '</div></td><td class="col-obs"><input class="form-control form-control-sm" data-obs="' + i + '" maxlength="600" value="' + esc(it.o) + '" placeholder="Obligatoria si No conforme" aria-label="Observación de ' + esc(it.c + ' ' + it.e) + '"></td>' +
        '<td class="col-evi"><div class="evi" data-evi="' + i + '">' + celdaEvidencia(i) + '</div></td></tr>';
    });
    $('m-contenido').innerHTML = '<a href="#/lista" class="text-decoration-none small text-muted"><i class="bi bi-arrow-left"></i> Auditorías</a>' +
      '<div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2"><h1 class="page-title mb-0" id="b-titulo"></h1><span class="chip" style="background:#0d6efd">Inspección de Infraestructura</span></div>' +
      '<div class="card mb-3"><div class="card-header d-flex justify-content-between align-items-center"><span><i class="bi bi-geo-alt me-1"></i>Datos de la auditoría <span class="text-muted small ms-2" id="b-cabecera"></span></span>' +
      '<button class="btn btn-xs btn-outline-secondary" type="button" data-mostrar-datos>Mostrar / ocultar</button></div>' +
      '<div class="card-body" id="b-datos"' + (b.ub_k ? ' hidden' : '') + '><div class="row g-3">' + camposDatos(b, true) +
      '<div class="col-12"><button type="button" class="btn btn-light btn-sm" data-descartar-borrador="' + esc(b.id) + '">Descartar borrador</button></div></div></div></div>' +
      '<div class="card mb-3"><div class="card-header d-flex justify-content-between align-items-center"><span><i class="bi bi-list-check me-1"></i>Checklist de inspección <span class="text-muted small ms-2">Formato: Estándar</span></span><span class="small" id="b-cuenta"></span></div>' +
      '<div class="table-responsive"><table class="table align-middle mb-0 tabla-check"><thead><tr><th>Elemento</th><th>Resultado</th><th>Observación</th><th>Evidencia</th></tr></thead><tbody>' + filas + '</tbody></table></div>' +
      '<div class="card-body"><button type="button" class="btn btn-primary btn-sm" data-enviar><i class="bi bi-send me-1"></i>Enviar inspección</button> <button type="button" class="btn btn-outline-secondary btn-sm" data-guardar><i class="bi bi-save me-1"></i>Guardar borrador y salir</button>' +
      '<span class="text-muted small ms-2">El borrador se guarda solo en este PC. Cada «No conforme» genera un hallazgo en Plan Infra.</span></div></div>' +
      '<div class="card" id="b-hallazgos"></div>';
    textoCabecera(); resumenChecklist();
  }
  async function agregarFotos(i, files) {
    const b = st.borrador; if (!b) return;
    const it = b.items[i], caja = () => document.querySelector('[data-evi="' + i + '"]');
    let error = '';
    for (const f of files) {
      if (it.f.length >= MAX_FOTOS_ITEM) { error = 'Máximo ' + MAX_FOTOS_ITEM + ' fotos por ítem.'; break; }
      if (b.items.reduce((n, x) => n + x.f.length, 0) >= MAX_FOTOS) { error = 'Máximo ' + MAX_FOTOS + ' fotos por inspección.'; break; }
      try { it.f.push(await procesarFoto(f)); } catch (e) { error = e.message; }
    }
    await poner('borradores', b.id, b);
    if (st.borrador === b && caja()) caja().innerHTML = celdaEvidencia(i);
    if (error) avisar('warning', error);
  }
  async function descartarBorrador(id) {
    const b = await traer('borradores', id); if (!b) return;
    if (!confirm('¿Descartar el borrador de la inspección (resultados y fotos)? No se puede deshacer.')) return;
    clearTimeout(reloj);
    for (const it of b.items) for (const f of it.f) await quitar('fotos', f.foto_id);
    await quitar('borradores', id);
    if (st.borrador && st.borrador.id === id) st.borrador = null;
    await recargarLocal(); ir('#/lista');
  }
  async function enviarInspeccion() {
    const b = st.borrador; if (!b) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha) || b.fecha > hoyIso()) { $('b-datos').hidden = false; avisar('danger', 'Indica una fecha válida (no futura).'); window.scrollTo(0, 0); return; }
    const falta = b.items.map((it, i) => (it.r === 'no_conforme' && !it.o.trim()) ? i : -1).filter((i) => i >= 0);
    if (falta.length) {
      falta.forEach((i) => document.querySelector('[data-obs="' + i + '"]').classList.add('falta'));
      avisar('danger', falta.length + ' ítem(s) «No conforme» sin observación: es obligatoria (marcados en rojo).');
      document.querySelector('[data-obs="' + falta[0] + '"]').scrollIntoView({ block: 'center' }); return;
    }
    const nc = contarNc(b.items);
    if (!confirm('¿Enviar la inspección? ' + nc + ' ítem(s) «No conforme» generarán hallazgo en Plan Infra.')) return;
    const fotos = []; b.items.forEach((it) => it.f.forEach((f) => fotos.push({ foto_id: f.foto_id, subida: false })));
    const planta = inf().plantas.find((p) => String(p.id) === String(b.planta_id));
    const datos = { pc: true, planta_id: b.planta_id ? Number(b.planta_id) : '', planta: planta ? planta.n : b.ub_nombre.split(' › ')[0], zona: b.zona, fecha: b.fecha, hora: b.hora,
      ubicacion: { ruta: b.ubic, nombre: b.ub_nombre }, ub_k: b.ub_k, mes: b.ub_k ? b.fecha.slice(0, 7) : '',
      items: b.items.map((it) => ({ c: it.c, e: it.e, r: it.r, o: it.o.trim(), f: it.f.map((f) => f.foto_id) })) };
    if (admiteCampos()) { datos.responsable = b.responsable.trim(); datos.resumen = b.resumen.trim(); }
    const item = { origen_id: uuid(), usuario: st.sesion.usuario, tipo: 'inspeccion', tag: 'INFRA', datos: datos, fotos: fotos,
      creado: ahoraIso(), dispositivo: dispositivo(), estado: 'pendiente', error: '' };
    clearTimeout(reloj);
    const guardada = await poner('cola', item.origen_id, item);
    await quitar('borradores', b.id); st.borrador = null;
    st.aviso = guardada ? ['success', 'Inspección guardada ✔ Se está enviando; abajo ves su estado.']
      : ['warning', 'Se está enviando. Este navegador no deja guardar: no cierres la página hasta que diga «Por aplicar en Plan Infra».'];
    await recargarLocal(); ir('#/envios'); sincronizar();
  }

  // ── Envío (cola local → Google) ──
  async function sincronizar() {
    if (st.sinc || !st.sesion || st.sesion.cambiar) return;
    st.sinc = true; let enviados = 0;
    try {
      await recargarLocal();
      for (const item of st.cola.filter((x) => x.estado !== 'rechazado_google')) {
        if (!st.sesion) break;
        try {
          for (const f of item.fotos.filter((x) => !x.subida)) {
            const dato = await traer('fotos', f.foto_id);
            if (!dato) throw fallo({ codigo: 'VALIDACION' }, 'Una foto ya no está en este PC. Descarta el envío y vuelve a cargarla.');
            const r = await api('subirFoto', { foto_id: f.foto_id, origen_id: item.origen_id, tag: item.tag, momento: 'otro', datos: dato.datos, mini: dato.mini }, 90000);
            if (!r.ok) throw fallo(r, 'No se pudo subir la foto.');
            f.subida = true; await poner('cola', item.origen_id, item);
          }
          const r = await api('registrar', { movimiento: { origen_id: item.origen_id, tipo: item.tipo, tag: item.tag, id: null, datos: item.datos,
            fotos: item.fotos.map((f) => f.foto_id), creado: item.creado, dispositivo: item.dispositivo } });
          if (!r.ok) throw fallo(r, 'El servidor no aceptó el registro.');
          await quitar('cola', item.origen_id);
          for (const f of item.fotos) await quitar('fotos', f.foto_id);
          enviados++;
        } catch (e) {
          item.estado = ['VALIDACION', 'PERMISO'].indexOf(e.codigo) !== -1 ? 'rechazado_google' : 'pendiente'; item.error = e.message;
          await poner('cola', item.origen_id, item);
          if (!navigator.onLine || e.codigo === 'SESION') break;
        }
      }
      if (enviados && st.sesion) { try { await cargarCatalogo(); await cargarHistorial(); } catch (e) { /* se actualiza después */ } }
    } finally {
      st.sinc = false;
      if (st.sesion) { await recargarLocal(); repintar(false); }
    }
  }
  /** Botón «Sincronizar»: sube lo pendiente y pide a Plan Infra (si está encendido) que aplique y publique. */
  async function sincronizarPlanInfra() {
    if (st.pidiendo || !st.sesion) return;
    st.pidiendo = true; $('b-actualizar').disabled = true;
    try {
      await sincronizar();
      if (!st.sesion) return;
      const r = await api('pedirSync', {});
      if (!r.ok) throw fallo(r, 'No se pudo pedir la sincronización.');
      const hasta = Date.now() + 3 * 60000;
      while (Date.now() < hasta && st.sesion) {
        pintarDatos('esperando a Plan Infra…');
        await new Promise((ok) => setTimeout(ok, 8000));
        if (!st.sesion) return;
        await cargarCatalogo();
        const s = st.cat.sync || {};
        if (s.atendido && s.atendido >= r.pedido) { await cargarHistorial(); repintar(false); pintarDatos('sincronizado ✔'); return; }
      }
      pintarDatos('Plan Infra no respondió: quedó pedido y se hará cuando esté encendido');
    } catch (e) { if (st.sesion) pintarDatos('no se pudo sincronizar: ' + e.message); } finally { st.pidiendo = false; $('b-actualizar').disabled = false; }
  }

  // ── Mis envíos ──
  function pintarEnvios() {
    const envios = misEnvios();
    $('m-contenido').innerHTML = '<div class="d-flex justify-content-between align-items-start mb-3 flex-wrap gap-2"><div><h1 class="page-title mb-0">Mis envíos</h1>' +
      '<p class="page-subtitle mb-0">Guardada en este PC → recibida por Google → aplicada en Plan Infra (ahí queda como auditoría)</p></div>' +
      (st.cola.length ? '<button type="button" class="btn btn-primary btn-sm" data-enviar-pendientes><i class="bi bi-send me-1"></i>Enviar pendientes</button>' : '') + '</div>' +
      '<div class="card"><div class="table-responsive"><table class="table align-middle mb-0"><thead><tr><th>Recepción</th><th>Enviada</th><th>Ubicación</th><th>Fecha inspección</th><th class="text-end">No conf.</th><th class="text-end">Fotos</th><th>Estado</th></tr></thead><tbody>' +
      (envios.length ? envios.map((x) => '<tr><td><span class="badge text-bg-light border font-monospace">' + esc(x.recepcion || '—') + '</span></td><td class="small">' + esc(x.enviado) + '</td>' +
        '<td class="small">' + esc((x.datos.ubicacion && x.datos.ubicacion.nombre) || x.datos.zona || '—') + '</td><td class="small">' + esc(fechaCorta(x.datos.fecha)) + '</td><td class="text-end small">' + contarNc(x.datos.items) + '</td><td class="text-end small">' + x.fotos.length + '</td>' +
        '<td>' + chip(x.estado) + (x.mensaje ? '<div class="small text-muted mt-1">' + esc(x.mensaje) + '</div>' : '') +
        (x.local && x.estado === 'rechazado_google' ? '<button type="button" class="btn btn-xs btn-outline-secondary mt-1" data-descartar-envio="' + esc(x.origen_id) + '">Descartar</button>' : '') + '</td></tr>').join('')
        : '<tr><td colspan="7" class="text-center text-muted py-4">Aún no envías inspecciones.</td></tr>') + '</tbody></table></div></div>';
  }
  function pintarCuenta() {
    if (st.sesion.pi) { $('m-contenido').innerHTML = '<h1 class="page-title mb-3">Tu clave</h1><p class="text-muted">Entraste con tu cuenta de Plan Infra: la clave se cambia en Plan Infra.</p>'; return; }
    $('m-contenido').innerHTML = '<h1 class="page-title mb-3">Cambiar clave</h1><div class="card" style="max-width:420px"><div class="card-body"><form id="f-cuenta">' +
      '<p class="small text-muted">Usuario <b>' + esc(st.sesion.usuario) + '</b>. La clave también sirve para la app del celular.</p>' +
      '<label class="form-label small fw-semibold" for="u-actual">Clave actual</label><input type="password" class="form-control form-control-sm mb-2" id="u-actual" autocomplete="current-password" required>' +
      '<label class="form-label small fw-semibold" for="u-nueva">Clave nueva (mínimo 6)</label><input type="password" class="form-control form-control-sm mb-3" id="u-nueva" autocomplete="new-password" minlength="6" required>' +
      '<button class="btn btn-primary btn-sm">Guardar</button></form></div></div>';
  }
  async function cambiarClave() {
    try {
      const r = await api('cambiarCodigo', { actual: $('u-actual').value, nuevo: $('u-nueva').value });
      if (r.ok) { $('u-actual').value = $('u-nueva').value = ''; avisar('success', 'Clave cambiada.'); } else avisar('danger', r.error);
    } catch (e) { avisar('danger', 'No se pudo cambiar. ' + e.message); }
  }

  // ── Eventos (delegados: el contenido se vuelve a pintar en cada vista) ──
  function alHacerClic(ev) {
    const t = ev.target.closest('[data-cerrar],[data-elegir],[data-ir],[data-limpiar],[data-crear],[data-cancelar-nueva],[data-mostrar-datos],[data-abrir-arbol],[data-agregar],[data-quitar-foto],[data-ver],[data-enviar],[data-guardar],[data-descartar-borrador],[data-enviar-pendientes],[data-descartar-envio]');
    if (!t) return;
    const d = t.dataset;
    if ('cerrar' in d) $('m-avisos').innerHTML = '';
    else if ('elegir' in d) {
      ev.preventDefault();                                         // el botón va dentro de <summary>: que no pliegue el árbol
      if (vista().v === 'nueva') {
        st.nueva.k = d.elegir;
        document.querySelectorAll('#n-arbol .ubi-node').forEach((n) => n.classList.toggle('elegido', n.dataset.k === d.elegir));
        vistaPrevia();
      } else if (st.borrador) {
        Object.assign(st.borrador, deUbicacion(d.elegir)); guardarBorrador();
        $('b-arbol').hidden = true; document.querySelector('[data-abrir-arbol]').textContent = st.borrador.ub_nombre || 'Sin definir — elegir en el árbol'; textoCabecera();
      }
    } else if ('ir' in d) ir(d.ir);
    else if ('limpiar' in d) { st.filtros = {}; pintarLista(); }
    else if ('crear' in d) crear(d.crear === '1');
    else if ('cancelarNueva' in d) { st.nueva = null; ir('#/lista'); }
    else if ('mostrarDatos' in d) $('b-datos').hidden = !$('b-datos').hidden;
    else if ('abrirArbol' in d) $('b-arbol').hidden = !$('b-arbol').hidden;
    else if ('agregar' in d) { st.fotoItem = Number(d.agregar); $('in-fotos').value = ''; $('in-fotos').click(); }
    else if ('quitarFoto' in d) {
      const [i, n] = d.quitarFoto.split(':').map(Number), f = st.borrador.items[i].f.splice(n, 1)[0];
      if (f) quitar('fotos', f.foto_id);
      guardarBorrador(); document.querySelector('[data-evi="' + i + '"]').innerHTML = celdaEvidencia(i);
    } else if ('ver' in d) traer('fotos', d.ver).then((f) => { $('visor-img').src = f ? 'data:image/jpeg;base64,' + f.datos : t.src; $('visor').hidden = false; });
    else if ('enviar' in d) enviarInspeccion();
    else if ('guardar' in d) { clearTimeout(reloj); poner('borradores', st.borrador.id, st.borrador).then(async () => { await recargarLocal(); st.aviso = ['success', 'Borrador guardado en este PC.']; ir('#/lista'); }); }
    else if ('descartarBorrador' in d) descartarBorrador(d.descartarBorrador);
    else if ('enviarPendientes' in d) sincronizar();
    else if ('descartarEnvio' in d) {
      if (!confirm('¿Descartar este envío? No llegó a Plan Infra y no se puede recuperar.')) return;
      const x = st.cola.find((c) => c.origen_id === d.descartarEnvio); if (!x) return;
      Promise.all(x.fotos.map((f) => quitar('fotos', f.foto_id)).concat(quitar('cola', x.origen_id))).then(async () => { await recargarLocal(); pintarEnvios(); });
    }
  }
  function alCambiar(ev) {
    const t = ev.target, d = t.dataset;
    if ('res' in d && st.borrador) {
      const i = Number(d.res), it = st.borrador.items[i];
      it.r = t.value; guardarBorrador();
      document.querySelector('[data-fila="' + i + '"]').classList.toggle('es-nc', it.r === 'no_conforme');
      const obs = document.querySelector('[data-obs="' + i + '"]');
      if (it.r !== 'no_conforme') obs.classList.remove('falta'); else if (!it.o) obs.focus();
      resumenChecklist();
    }
  }
  function alEscribir(ev) {
    const t = ev.target, d = t.dataset;
    if ('obs' in d && st.borrador) { st.borrador.items[Number(d.obs)].o = t.value; t.classList.remove('falta'); guardarBorrador(); resumenChecklist(); }
    else if ('campo' in d) {
      const destino = vista().v === 'nueva' ? st.nueva : st.borrador; if (!destino) return;
      destino[d.campo] = t.value;
      if (vista().v === 'nueva') vistaPrevia(); else { guardarBorrador(); textoCabecera(); }
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    $('f-login').addEventListener('submit', ingresar);
    $('f-definir').addEventListener('submit', definirClave);
    $('b-salir').addEventListener('click', salir);
    $('b-actualizar').addEventListener('click', sincronizarPlanInfra);
    $('m-avisos').addEventListener('click', alHacerClic);
    const c = $('m-contenido');
    c.addEventListener('click', alHacerClic);
    c.addEventListener('change', alCambiar);
    c.addEventListener('input', alEscribir);
    c.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (ev.target.id === 'f-filtros') { st.filtros = Object.fromEntries(new FormData(ev.target)); pintarResultados(); }
      else if (ev.target.id === 'f-cuenta') cambiarClave();
    });
    c.addEventListener('dragover', (ev) => { const caja = ev.target.closest('[data-evi]'); if (caja) { ev.preventDefault(); caja.classList.add('sobre'); } });
    c.addEventListener('dragleave', (ev) => { const caja = ev.target.closest('[data-evi]'); if (caja && !caja.contains(ev.relatedTarget)) caja.classList.remove('sobre'); });
    c.addEventListener('drop', (ev) => {
      const caja = ev.target.closest('[data-evi]'); if (!caja) return;
      ev.preventDefault(); caja.classList.remove('sobre');
      agregarFotos(Number(caja.dataset.evi), Array.from(ev.dataTransfer.files || []).filter((f) => f.type.indexOf('image/') === 0));
    });
    // Soltar una foto fuera de la casilla no debe abrirla y sacar al usuario de la página.
    ['dragover', 'drop'].forEach((n) => window.addEventListener(n, (ev) => ev.preventDefault()));
    $('in-fotos').addEventListener('change', (ev) => { const files = Array.from(ev.target.files || []); if (files.length && st.fotoItem !== null) agregarFotos(st.fotoItem, files); });
    const cerrarVisor = () => { $('visor').hidden = true; $('visor-img').src = ''; };
    $('visor-cerrar').addEventListener('click', cerrarVisor);
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') cerrarVisor(); });
    window.addEventListener('hashchange', () => { $('m-avisos').innerHTML = ''; window.scrollTo(0, 0); pintar(); });
    window.addEventListener('online', () => { pintarDatos(); sincronizar(); });
    window.addEventListener('offline', () => pintarDatos());
    window.addEventListener('pagehide', () => { if (st.borrador) poner('borradores', st.borrador.id, st.borrador); });
    setInterval(() => { if (navigator.onLine && st.cola.length) sincronizar(); }, 60000);

    st.sesion = leer(K.ses, null);
    if (!st.sesion) mostrarLogin('');
    else if (st.sesion.cambiar) mostrarDefinir();
    else await entrar();
  });
})();
