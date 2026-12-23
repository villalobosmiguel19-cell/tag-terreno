/**
 * TAG TERRENO · Servidor de intercambio (Google Apps Script) — proyecto GAS_TAG_Terreno
 *
 * App móvil por módulos. Módulo 1: Seguimiento de TAG (levantamientos de «Seguimiento Infraestructura»).
 * Intermediario entre la app (GitHub Pages) y Plan Infra; NO es una segunda base de Plan Infra:
 *  - Los TAG abiertos y las listas de opciones los PUBLICA Plan Infra (acción publicarTags).
 *  - Guarda lo que llega desde terreno (fotos, cambio a «En Proceso», cierres y TAG nuevos) hasta que
 *    Plan Infra lo aplica y confirma. Las fotos quedan en una carpeta de Drive del dueño del script.
 *  - Nunca toca SharePoint: Plan Infra lo lleva a su bandeja y de ahí al Excel de envío, como siempre.
 *
 * Mismo mecanismo que Control Suministros y Materiales SAP (otra hoja, otra clave, otro proyecto).
 * Puesta en marcha (una vez): ejecutar configurar() y luego generarClavePlanInfra() (copiar el valor a
 * TAG_GAS_CLAVE del .env de Plan Infra). Usuarios: se crean en Plan Infra (TAG Terreno › Usuarios de la app) con una
 * clave inicial de un solo uso; Plan Infra publica solo su huella. En el primer ingreso cada uno define su clave personal.
 */

const ARCHIVO = 'GAS_TAG_Terreno';
const CARPETA_FOTOS = 'TAG_TERRENO_FOTOS';
const H = { USU: 'Usuarios', TAGS: 'Tags', LIS: 'Listas', ARB: 'Arbol', MOV: 'Movimientos', FOT: 'Fotos', SYNC: 'Sincronizacion',
  ERR: 'Errores', AUD: 'Auditoria' };
const ENC_ARB = ['Clave', 'Padre', 'Nombre', 'Nivel', 'Fotos'];   // árbol de Ubicaciones de Plan Infra (el mismo de la lista de OT)
const ENC_USU = ['UID', 'Usuario', 'Nombre', 'Rol', 'Activo', 'Módulos', 'Clave inicial emitida'];
// Campos de un TAG (mismo nombre que en la bandeja de levantamientos de Plan Infra)
const CAMPOS_TAG = ['id', 'sp_id', 'tag', 'actividad', 'observacion', 'planta', 'zona', 'ubicacion', 'sub_ubicacion',
  'criticidad', 'clase', 'clase_m', 'status_sp', 'levantamiento', 'responsable', 'ot_sap', 'colaborador', 'ot', 'ruta',
  'folio', 'estado_ot', 'estado_cod', 'estado_color', 'pestana', 'flujo', 'orden', 'transiciones'];
const NUM_TAG = ['id', 'sp_id', 'ot', 'orden'];   // columnas numéricas (id negativo = OT sin levantamiento)
const ENC_TAGS = ['ID Plan Infra', 'ID SharePoint', 'Tag', 'Actividad', 'Observación', 'Planta', 'Zona', 'Ubicación',
  'Sub ubicación', 'Criticidad', 'Clase', 'Clase M', 'Status', 'Levantamiento', 'Responsable', 'OT SAP', 'Colaborador', 'OT Plan Infra',
  'Ruta ubicación', 'Folio OT', 'Estado OT', 'Código estado', 'Color estado', 'Pestaña', 'Flujo', 'Orden', 'Transiciones'];
const ENC_MOV = ['ID origen', 'Recepción', 'Recibido (servidor)', 'Fecha teléfono', 'Usuario', 'Nombre', 'Tipo',
  'ID Plan Infra', 'Tag', 'Actividad', 'Datos', 'Fotos', 'Estado', 'Mensaje Plan Infra', 'Aplicado en', 'Actualizado', 'Dispositivo'];
const ENC_FOT = ['ID foto', 'ID origen', 'Tag', 'Momento', 'Archivo Drive', 'Nombre', 'Bytes', 'Subida', 'Usuario', 'Miniatura'];
const M = {}; ENC_MOV.forEach(function (n, i) { M[n] = i; });   // índice (0-based) por encabezado
const TIPOS = ['foto', 'estado', 'cierre', 'nuevo', 'plan', 'estado_ot', 'tag_editar', 'inspeccion', 'ubic_nueva', 'ubic_editar', 'ubic_foto', 'ubic_foto_quitar'];
const H_FUB = 'FotosUbic';   // miniaturas de las fotos de cada ubicación (las publica Plan Infra cuando cambian)
const ENC_FUB = ['Clave', 'ID adjunto', 'Mini'];
const RE_UKEY = /^(plant|area|sector|subsector|location):\d+$/;
const RE_UNUEVO = /^nuevo:[A-Za-z0-9-]{16,64}$/;
const MAX_FOTOS_UBIC = 8;
const H_INFRA = 'Infra';   // JSON publicado por Plan Infra para el módulo Inspección de infraestructura (plantas, zonas, checklist)
const RESULTADOS_INSP = ['conforme', 'no_conforme', 'na'];
const MAX_FOTOS_INSP = 60, MAX_ITEMS_INSP = 40;
const H_PLAN = 'Planificacion';   // JSON de la planificación publicada por Plan Infra (en trozos de 40.000 caracteres)
const RE_RECURSO = /^(usuario|contratista):\d+$|^planner:(interno|externo):\d+$/;
const ESTADOS = { PEND: 'pendiente_aplicar', APL: 'aplicado', REC: 'rechazado' };
const MOMENTOS = ['antes', 'despues', 'otro'];
const LISTAS = ['planta', 'zona', 'criticidad', 'clase', 'clase_m', 'colaborador', 'ubicacion'];
const SESION_SEG = 21600;            // 6 h, se renueva con cada uso
const MAX_FALLOS = 8, VENTANA_FALLOS = 900, MIN_CODIGO = 6;
const MAX_FOTO_B64 = 4 * 1024 * 1024, MAX_MINI = 45000, MAX_FOTOS_MOV = 8;
const RE_ORIGEN = /^[A-Za-z0-9-]{16,64}$/;
const RE_TAG = /^\d{9}$/;
const FMT = 'dd-MM-yyyy HH:mm:ss';

// ───────────────────────── Puesta en marcha ─────────────────────────

function configurar() {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  const id = props.getProperty('SHEET_ID');
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) { ss = SpreadsheetApp.create(ARCHIVO); props.setProperty('SHEET_ID', ss.getId()); }
  const inicial = ss.getSheets()[0];
  asegurar_(ss, H.USU, ENC_USU);
  asegurar_(ss, H.TAGS, ENC_TAGS).getRange('A:C').setNumberFormat('@');
  asegurar_(ss, H.LIS, ['Lista', 'Valor']).getRange('A:B').setNumberFormat('@');
  asegurar_(ss, H.ARB, ENC_ARB).getRange('A:D').setNumberFormat('@');
  asegurar_(ss, H_FUB, ENC_FUB).getRange('A:B').setNumberFormat('@');
  const mov = asegurar_(ss, H.MOV, ENC_MOV);
  mov.getRange('A:B').setNumberFormat('@'); mov.getRange('I:I').setNumberFormat('@');
  asegurar_(ss, H.FOT, ENC_FOT).getRange('A:C').setNumberFormat('@');
  asegurar_(ss, H.SYNC, ['Fecha', 'Acción', 'Detalle']);
  asegurar_(ss, H.ERR, ['Fecha', 'Origen', 'Código', 'Mensaje', 'Detalle']);
  asegurar_(ss, H.AUD, ['Fecha', 'Usuario', 'Acción', 'Detalle']);
  if (Object.values(H).indexOf(inicial.getName()) === -1 && ss.getSheets().length > 1) ss.deleteSheet(inicial);
  let carpeta = null;
  const cid = props.getProperty('FOLDER_ID');
  if (cid) { try { carpeta = DriveApp.getFolderById(cid); } catch (e) { carpeta = null; } }
  if (!carpeta) { carpeta = DriveApp.createFolder(CARPETA_FOTOS); props.setProperty('FOLDER_ID', carpeta.getId()); }
  props.setProperty('HOJA_URL', ss.getUrl());
  Logger.log('Hoja lista: ' + ss.getUrl());
  Logger.log('Carpeta de fotos: ' + carpeta.getUrl());
  Logger.log('Siguiente: generarClavePlanInfra(). Los usuarios se crean en Plan Infra.');
}

/** Genera (o rota) la clave compartida con Plan Infra DENTRO de Google. Copiar el valor del registro de
 *  ejecución a TAG_GAS_CLAVE del .env de Plan Infra. */
function generarClavePlanInfra() {
  const c = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  PropertiesService.getScriptProperties().setProperty('PLANINFRA_CLAVE', c);
  Logger.log('TAG_GAS_CLAVE=' + c);
}

function asegurar_(ss, nombre, enc) {
  let sh = ss.getSheetByName(nombre);
  if (!sh) sh = ss.insertSheet(nombre);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, enc.length).setValues([enc]).setFontWeight('bold').setBackground('#0B2545').setFontColor('#FFFFFF');
    sh.setFrozenRows(1);
  }
  return sh;
}

// ───────────────────────── Entrada HTTP ─────────────────────────

function doGet(e) {
  const api = e && e.parameter && e.parameter.api;
  if (api === 'estado') return json_({ ok: true, servicio: 'TAG TERRENO', hora: ahora_(), publicado: prop_('PUBLICADO') || '' });
  return json_({ ok: false, error: 'Usa la aplicación móvil.' });
}

function doPost(e) {
  let p;
  try { p = JSON.parse((e && e.postData && e.postData.contents) || ''); }
  catch (x) { return json_({ ok: false, error: 'Solicitud inválida.', codigo: 'VALIDACION' }); }
  try {
    return json_(despachar_(p || {}));
  } catch (x) {
    if (x && x.codigo) return json_({ ok: false, error: x.message, codigo: x.codigo });
    console.error(x);
    registrarError_('servidor', 'SERVIDOR', String(x && x.message || x), String(p && p.accion || ''));
    return json_({ ok: false, error: 'Error interno del servidor.', codigo: 'SERVIDOR' });
  }
}

function despachar_(p) {
  switch (p.accion) {
    case 'login': return login_(p);
    case 'sal': return sal_(p);
    // Plan Infra (clave propia)
    case 'publicarTags': return publicarTags_(p);
    case 'publicarUsuarios': return publicarUsuarios_(p);
    case 'syncPedido': validarClavePlanInfra_(p.clave); return { ok: true, pedido: prop_('SYNC_PEDIDO') || '', atendido: prop_('SYNC_ATENDIDO') || '' };
    case 'syncAtendido':
      validarClavePlanInfra_(p.clave);
      PropertiesService.getScriptProperties().setProperty('SYNC_ATENDIDO', texto_(p.pedido, 25));
      return { ok: true };
    case 'pendientes': return pendientes_(p);
    case 'descargarFoto': validarClavePlanInfra_(p.clave); return { ok: true, foto: fotoCompleta_(p.foto_id) };
    case 'confirmar': return confirmar_(p);
  }
  const s = sesion_(p.token);
  if (s.cambiar && p.accion !== 'definirCodigo' && p.accion !== 'salir') throw falla_('Primero define tu código personal.', 'CAMBIAR_CODIGO');
  if (s.pi && PI_ACCIONES.indexOf(p.accion) === -1) throw falla_('Esa acción no está disponible con tu cuenta de Plan Infra.', 'PERMISO');
  switch (p.accion) {
    case 'definirCodigo': return definirCodigo_(s, p);
    case 'cambiarCodigo': return cambiarCodigo_(s, p);
    case 'catalogo': return { ok: true, catalogo: catalogo_(s) };
    case 'pedirSync': {     // cualquier usuario: Plan Infra lo atiende en su revisión rápida (cada 30 s)
      const ahora = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
      PropertiesService.getScriptProperties().setProperties({ SYNC_PEDIDO: ahora, SYNC_POR: texto_(s.nombre, 120) });
      return { ok: true, pedido: ahora };
    }
    case 'subirFoto': return subirFoto_(s, p);
    case 'registrar': return registrar_(s, p);
    case 'fotosTag': return { ok: true, fotos: fotosTag_(p.tag) };
    case 'fotosUbic': return { ok: true, fotos: fotosUbic_(p.k) };
    case 'verFoto': return { ok: true, foto: fotoCompleta_(p.foto_id) };
    case 'historial': return historial_(s);
    case 'salir':
      CacheService.getScriptCache().remove('s_' + p.token);
      return { ok: true };
  }
  throw falla_('Acción desconocida.');
}

// ───────────────────────── Usuarios y sesiones ─────────────────────────
// Los usuarios los crea y PUBLICA Plan Infra (igual que Materiales SAP): uid, usuario, nombre, rol, activo, módulos y la
// huella de la CLAVE INICIAL de un solo uso (sal + hash + fecha de emisión). La clave personal que define cada uno en su
// primer ingreso vive solo aquí (propiedad HASH_<uid> = emitido|sal:hash); una clave inicial nueva la anula.

function guardarUsuarios_(lista) {
  const limpio = lista.map(function (u) {
    return { uid: texto_(u.uid, 12), usuario: texto_(u.usuario, 40).toLowerCase(), nombre: texto_(u.nombre, 120),
      rol: u.rol === 'supervisor' ? 'supervisor' : 'tecnico', activo: u.activo === true,
      modulos: (Array.isArray(u.modulos) ? u.modulos : ['tag']).map(function (m) { return texto_(m, 20); }),
      sal: texto_(u.sal, 64), hash: texto_(u.hash, 64), emitido: texto_(u.emitido, 25) };
  }).filter(function (u) { return /^U\d+$/.test(u.uid) && u.usuario && u.sal && u.hash && u.emitido; });
  const txt = JSON.stringify(limpio);
  const props = PropertiesService.getScriptProperties();
  const n = Math.ceil(txt.length / 8000) || 1, anterior = Number(props.getProperty('USU_N') || 0);
  const nuevo = { USU_N: String(n) };
  for (let i = 0; i < n; i++) nuevo['USU_' + i] = txt.substr(i * 8000, 8000);
  props.setProperties(nuevo);
  for (let i = n; i < anterior; i++) props.deleteProperty('USU_' + i);
  CacheService.getScriptCache().remove('usuarios');
  // Copia legible en la hoja (sin huellas)
  const sh = hoja_(H.USU);
  sh.clearContents();
  sh.getRange(1, 1, 1, ENC_USU.length).setValues([ENC_USU]).setFontWeight('bold').setBackground('#0B2545').setFontColor('#FFFFFF');
  if (limpio.length) sh.getRange(2, 1, limpio.length, ENC_USU.length).setValues(limpio.map(function (u) {
    return [u.uid, u.usuario, txt_(u.nombre), u.rol, u.activo ? 'SI' : 'NO', u.modulos.join(','), u.emitido.replace('T', ' ')]; }));
  return limpio.length;
}

function publicarUsuarios_(p) {
  validarClavePlanInfra_(p.clave);
  if (!Array.isArray(p.usuarios)) throw falla_('Datos incompletos.');
  const n = guardarUsuarios_(p.usuarios);
  hoja_(H.SYNC).appendRow([new Date(), 'publicarUsuarios', n + ' usuarios']);
  return { ok: true, usuarios: n };
}

/** Usuarios publicados, por nombre de usuario. */
function usuarios_() {
  const cache = CacheService.getScriptCache();
  let txt = cache.get('usuarios');
  if (!txt) {
    const props = PropertiesService.getScriptProperties();
    const n = Number(props.getProperty('USU_N') || 0);
    txt = '';
    for (let i = 0; i < n; i++) txt += props.getProperty('USU_' + i) || '';
    txt = txt || '[]';
    if (txt.length < 95000) cache.put('usuarios', txt, 600);
  }
  const m = {};
  JSON.parse(txt).forEach(function (u) { m[u.usuario] = u; });
  return m;
}

function porUid_(uid) {
  const m = usuarios_();
  for (const k in m) if (m[k].uid === uid) return m[k];
  return null;
}

// ───────────────────────── Cuentas de Plan Infra (solo la página de PC) ─────────────────────────
// Plan Infra publica, de quienes pueden crear auditorías, la sal y los parámetros argon2 de su clave y el SHA-256 de la
// huella. El navegador del PC calcula la huella (la clave no sale del equipo) y aquí solo se compara su SHA-256.
const PI_ACCIONES = ['catalogo', 'pedirSync', 'subirFoto', 'registrar', 'historial', 'salir'];

function guardarCuentasPi_(lista) {
  const limpio = lista.map(function (u) {
    return { uid: texto_(u.uid, 12), usuario: texto_(u.usuario, 50).toLowerCase(), nombre: texto_(u.nombre, 120),
      m: Number(u.m) || 0, t: Number(u.t) || 0, p: Number(u.p) || 0, sal: texto_(u.sal, 64), largo: Number(u.largo) || 32, verif: texto_(u.verif, 64) };
  }).filter(function (u) { return /^P\d+$/.test(u.uid) && u.usuario && u.sal && u.m && u.t && u.p && /^[a-f0-9]{64}$/.test(u.verif); }).slice(0, 30);
  PropertiesService.getScriptProperties().setProperty('PI_CUENTAS', JSON.stringify(limpio));
}

function cuentaPi_(campo, valor) {
  return JSON.parse(prop_('PI_CUENTAS') || '[]').filter(function (u) { return u[campo] === valor; })[0] || null;
}

/** Cómo calcular la huella. A un usuario que no existe se le responde igual que a uno de Plan Infra (sal inventada). */
function sal_(p) {
  const u = String(p.usuario || '').trim().toLowerCase();
  const c = cuentaPi_('usuario', u);
  if (c) return { ok: true, tipo: 'pi', m: c.m, t: c.t, p: c.p, sal: c.sal, largo: c.largo };
  if (usuarios_()[u]) return { ok: true, tipo: 'app' };
  const falsa = Utilities.base64Encode(Utilities.computeHmacSha256Signature(u, prop_('PLANINFRA_CLAVE') || '-').slice(0, 16)).replace(/=+$/, '');
  return { ok: true, tipo: 'pi', m: 65536, t: 3, p: 4, sal: falsa, largo: 32 };
}

function verificaPi_(cuenta, prueba) {
  if (!cuenta || !/^[A-Za-z0-9+\/]{16,200}={0,2}$/.test(prueba)) return false;
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.base64Decode(prueba));
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('') === cuenta.verif;
}

/** Clave personal vigente: solo vale si se definió con la clave inicial ACTUAL. */
function personal_(usr) {
  const v = PropertiesService.getScriptProperties().getProperty('HASH_' + usr.uid);
  if (!v) return null;
  const partes = v.split('|');
  if (partes[0] !== usr.emitido) return null;
  const sh = partes[1].split(':');
  return { sal: sh[0], hash: sh[1] };
}

function login_(p) {
  const u = String(p.usuario || '').trim().toLowerCase();
  const codigo = String(p.codigo || '');
  const cache = CacheService.getScriptCache();
  const claveFallos = 'f_' + u;
  const fallos = Number(cache.get(claveFallos) || 0);
  if (fallos >= MAX_FALLOS) throw falla_('Demasiados intentos fallidos. Espera 15 minutos.', 'BLOQUEO');
  const prueba = String(p.prueba || '');                     // página de PC con cuenta de Plan Infra
  const cuenta = prueba ? cuentaPi_('usuario', u) : null;
  const usr = prueba ? null : usuarios_()[u];
  let ok = false, cambiar = false;
  if (prueba) ok = verificaPi_(cuenta, prueba);
  else if (usr && usr.activo && codigo) {
    const personal = personal_(usr);
    if (personal) ok = hash_(codigo, personal.sal) === personal.hash;
    else { ok = hash_(codigo, usr.sal) === usr.hash; cambiar = ok; }
  }
  if (!ok) {
    cache.put(claveFallos, String(fallos + 1), VENTANA_FALLOS);
    auditar_(u || '?', 'Ingreso rechazado', '');
    throw falla_('Usuario o clave incorrecta.', 'CREDENCIALES');
  }
  cache.remove(claveFallos);
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const quien = cuenta ? { uid: cuenta.uid, nombre: cuenta.nombre, rol: 'tecnico', modulos: ['infra'] } : usr;
  const s = { uid: quien.uid, u: u, nombre: quien.nombre, rol: quien.rol, cambiar: cambiar, disp: texto_(p.dispositivo, 40) };
  if (cuenta) s.pi = cuenta.verif.slice(0, 16);              // la sesión cae si cambia su clave en Plan Infra
  cache.put('s_' + token, JSON.stringify(s), SESION_SEG);
  auditar_(u, cambiar ? 'Ingreso con clave inicial' : 'Inicio de sesión', (cuenta ? 'Cuenta de Plan Infra · ' : '') + 'Dispositivo ' + s.disp);
  return { ok: true, token: token, usuario: u, nombre: quien.nombre, rol: quien.rol, modulos: quien.modulos, cambiar: cambiar, pi: !!cuenta };
}

function sesion_(token) {
  if (!token || !/^[a-f0-9]{64}$/.test(String(token))) throw falla_('Sesión no válida. Ingresa de nuevo.', 'SESION');
  const cache = CacheService.getScriptCache();
  const v = cache.get('s_' + token);
  if (!v) throw falla_('Tu sesión venció. Ingresa de nuevo.', 'SESION');
  const s = JSON.parse(v);
  if (s.pi) {
    const c = cuentaPi_('uid', s.uid);
    if (!c || c.verif.slice(0, 16) !== s.pi) { cache.remove('s_' + token); throw falla_('Tu acceso cambió en Plan Infra. Ingresa de nuevo.', 'SESION'); }
    s.u = c.usuario; s.nombre = c.nombre; s.rol = 'tecnico'; s.modulos = ['infra'];
    cache.put('s_' + token, JSON.stringify({ uid: s.uid, u: s.u, nombre: s.nombre, rol: s.rol, cambiar: false, disp: s.disp, pi: s.pi }), SESION_SEG);
    s.token = token;
    return s;
  }
  const usr = s.uid ? porUid_(s.uid) : null;
  if (!usr || !usr.activo) { cache.remove('s_' + token); throw falla_('Tu acceso a la app fue desactivado en Plan Infra.', 'SESION'); }
  if (!s.cambiar && !personal_(usr)) { cache.remove('s_' + token); throw falla_('Tu clave cambió. Ingresa de nuevo.', 'SESION'); }
  s.u = usr.usuario; s.nombre = usr.nombre; s.rol = usr.rol; s.modulos = usr.modulos; s.token = token;
  cache.put('s_' + token, JSON.stringify({ uid: s.uid, u: s.u, nombre: s.nombre, rol: s.rol, cambiar: s.cambiar, disp: s.disp }), SESION_SEG);
  return s;
}

function hash_(codigo, sal) {
  let d = sal + '|' + codigo, b = null;
  for (let i = 0; i < 300; i++) {
    b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, d, Utilities.Charset.UTF_8);
    d = Utilities.base64Encode(b) + sal;
  }
  return Utilities.base64Encode(b);
}

function guardarPersonal_(usr, codigo) {
  const sal = Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('HASH_' + usr.uid, usr.emitido + '|' + sal + ':' + hash_(codigo, sal));
}

function validarCodigoNuevo_(c) {
  c = String(c || '');
  if (c.length < MIN_CODIGO || c.length > 64) throw falla_('La clave debe tener entre ' + MIN_CODIGO + ' y 64 caracteres.');
}

function definirCodigo_(s, p) {
  if (!s.cambiar) throw falla_('Tu clave ya está definida. Usa «Cambiar clave».');
  const usr = porUid_(s.uid);
  validarCodigoNuevo_(p.nuevo);
  if (hash_(String(p.nuevo), usr.sal) === usr.hash) throw falla_('Elige una clave distinta de la inicial.');
  guardarPersonal_(usr, String(p.nuevo));
  s.cambiar = false;
  CacheService.getScriptCache().put('s_' + s.token, JSON.stringify({ uid: s.uid, u: s.u, nombre: s.nombre, rol: s.rol, cambiar: false, disp: s.disp }), SESION_SEG);
  auditar_(s.u, 'Clave personal definida', '');
  return { ok: true };
}

function cambiarCodigo_(s, p) {
  const usr = porUid_(s.uid);
  const personal = personal_(usr);
  if (!personal || hash_(String(p.actual || ''), personal.sal) !== personal.hash) throw falla_('La clave actual no es correcta.');
  validarCodigoNuevo_(p.nuevo);
  guardarPersonal_(usr, String(p.nuevo));
  auditar_(s.u, 'Cambio de clave', '');
  return { ok: true };
}

// ───────────────────────── TAG publicados por Plan Infra ─────────────────────────

function validarClavePlanInfra_(recibida) {
  const clave = prop_('PLANINFRA_CLAVE');
  const cache = CacheService.getScriptCache();
  const fallos = Number(cache.get('f_planinfra') || 0);
  if (fallos >= MAX_FALLOS) throw falla_('Demasiados intentos fallidos. Espera 15 minutos.', 'BLOQUEO');
  if (!clave || clave.length < 24 || String(recibida || '') !== clave) {
    cache.put('f_planinfra', String(fallos + 1), VENTANA_FALLOS);
    throw falla_('Clave de Plan Infra inválida.', 'CREDENCIALES');
  }
}

function publicarTags_(p) {
  validarClavePlanInfra_(p.clave);
  if (!Array.isArray(p.tags) || typeof p.listas !== 'object' || !p.listas) throw falla_('Datos incompletos.');
  const filas = p.tags.map(function (t) {
    return CAMPOS_TAG.map(function (k) {
      if (NUM_TAG.indexOf(k) !== -1) return t[k] ? String(Number(t[k])) : '';
      if (k === 'transiciones') return txt_(String(t[k] || '[]').slice(0, 4000));
      return txt_(texto_(t[k], k === 'observacion' ? 600 : 255));
    });
  });
  const lis = [];
  LISTAS.forEach(function (k) { (p.listas[k] || []).forEach(function (v) { const x = texto_(v, 120); if (x) lis.push([k, txt_(x)]); }); });
  (p.tags_usados || []).forEach(function (v) { const x = String(v || '').trim(); if (RE_TAG.test(x)) lis.push(['tag_usado', x]); });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw falla_('Servidor ocupado. Reintenta.', 'OCUPADO');
  try {
    hoja_(H.TAGS).getRange(1, 1, 1, ENC_TAGS.length).setValues([ENC_TAGS]).setFontWeight('bold').setBackground('#0B2545').setFontColor('#FFFFFF');
    reemplazar_(hoja_(H.TAGS), ENC_TAGS.length, filas);
    reemplazar_(hoja_(H.LIS), 2, lis);
    if (p.planificacion && typeof p.planificacion === 'object') guardarPlanificacion_(p.planificacion);
    if (p.infra && typeof p.infra === 'object') guardarJson_(H_INFRA, p.infra);
    if (Array.isArray(p.arbol)) {
      const ss = SpreadsheetApp.openById(prop_('SHEET_ID'));
      const arb = asegurar_(ss, H.ARB, ENC_ARB);
      arb.getRange('A:D').setNumberFormat('@');
      arb.getRange(1, 1, 1, ENC_ARB.length).setValues([ENC_ARB]);
      reemplazar_(arb, ENC_ARB.length, p.arbol.map(function (n) {
        return [texto_(n.k, 30), texto_(n.p, 30), txt_(texto_(n.n, 120)), texto_(n.l, 12), Number(n.f) || 0]; }));
    }
    if (Array.isArray(p.fotos_ubic)) {
      const ss2 = SpreadsheetApp.openById(prop_('SHEET_ID'));
      const fu = asegurar_(ss2, H_FUB, ENC_FUB); fu.getRange('A:B').setNumberFormat('@');
      reemplazar_(fu, ENC_FUB.length, p.fotos_ubic.filter(function (f) { return RE_UKEY.test(String(f.k)) && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(String(f.mini || '')) && String(f.mini).length < 45000; })
        .map(function (f) { return [String(f.k), String(Number(f.id) || ''), String(f.mini)]; }));
    }
    PropertiesService.getScriptProperties().setProperty('PUBLICADO', texto_(p.publicado, 25));
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  CacheService.getScriptCache().remove("catalogo");
  if (Array.isArray(p.usuarios)) guardarUsuarios_(p.usuarios);
  if (Array.isArray(p.usuarios_pi)) guardarCuentasPi_(p.usuarios_pi);
  hoja_(H.SYNC).appendRow([new Date(), 'publicarTags', filas.length + ' TAG · ' + lis.length + ' opciones · ' + texto_(p.publicado, 25)]);
  return { ok: true, tags: filas.length };
}

function reemplazar_(sh, ancho, filas) {
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(ancho, sh.getLastColumn())).clearContent();
  if (filas.length) sh.getRange(2, 1, filas.length, ancho).setValues(filas);
}

function tagsPublicados_() {
  const v = hoja_(H.TAGS).getDataRange().getValues();
  const out = [];
  for (let i = 1; i < v.length; i++) {
    if (!v[i][2] && !v[i][0]) continue;
    const t = {};
    CAMPOS_TAG.forEach(function (k, j) { t[k] = NUM_TAG.indexOf(k) !== -1 ? (Number(v[i][j]) || null) : String(v[i][j] == null ? '' : v[i][j]); });
    if (t.levantamiento && v[i][13] instanceof Date) t.levantamiento = Utilities.formatDate(v[i][13], Session.getScriptTimeZone(), 'yyyy-MM-dd');
    out.push(t);
  }
  return out;
}

function listas_() {
  const v = hoja_(H.LIS).getDataRange().getValues();
  const out = { usados: [] };
  LISTAS.forEach(function (k) { out[k] = []; });
  for (let i = 1; i < v.length; i++) {
    const k = String(v[i][0]), x = String(v[i][1]);
    if (k === 'tag_usado') out.usados.push(x);
    else if (out[k] && out[k].indexOf(x) === -1) out[k].push(x);
  }
  return out;
}

/** Lo que la app necesita para trabajar (también sin señal): TAG abiertos + movimientos aún no aplicados. */
function catalogo_(s) {
  const tags = tagsPublicados_();
  const lis = listas_();
  const mov = hoja_(H.MOV).getDataRange().getValues();
  const pend = {}, nuevos = [], planesPend = [], ubicPend = [], inspPend = [];
  for (let i = 1; i < mov.length; i++) {
    const f = mov[i];
    if (String(f[M['Estado']]) !== ESTADOS.PEND) continue;
    const tag = String(f[M['Tag']]);
    if (RE_TAG.test(tag)) lis.usados.push(tag);
    const tipo = String(f[M['Tipo']]);
    if (tipo.indexOf('ubic_') === 0) { ubicPend.push(movimiento_(f)); continue; }
    if (tipo === 'inspeccion' && String(f[M['Estado']]) === ESTADOS.PEND) { const mi = movimiento_(f); inspPend.push({ tipo: 'inspeccion', datos: { ub_k: (mi.datos || {}).ub_k || '', mes: (mi.datos || {}).mes || '' } }); }
    if (tipo === 'nuevo') { nuevos.push(movimiento_(f)); continue; }
    if (tipo === 'plan') { planesPend.push(movimiento_(f)); continue; }
    if (tipo === 'cierre' || tipo === 'estado' || tipo === 'estado_ot') {
      let dd = {}; try { dd = JSON.parse(String(f[M['Datos']] || '{}')); } catch (e) { dd = {}; }
      pend[tag] = { tipo: tipo, nombre: String(f[M['Nombre']]), fecha: legible_(f[M['Recibido (servidor)']]), a_nombre: dd.a_nombre || '' };
    }
  }
  const fotos = conteoFotos_();
  tags.forEach(function (t) { t.fotos = fotos[t.tag] || 0; if (pend[t.tag]) t.movil = pend[t.tag]; });
  const sup = s.rol === 'supervisor';
  return { publicado: prop_('PUBLICADO') || '', tags: tags, listas: lis, nuevos: nuevos, arbol: arbol_(),
    planificacion: sup ? planificacion_() : null, infra: leerJson_(H_INFRA), modulos: s.modulos || ['tag'], planes_pendientes: sup ? planesPend : [], ubic_pendientes: ubicPend, insp_pendientes: inspPend,
    sync: { pedido: prop_('SYNC_PEDIDO') || '', atendido: prop_('SYNC_ATENDIDO') || '', por: prop_('SYNC_POR') || '' },
    campos_pc: true,   // este servidor guarda «responsable» y «observaciones generales» de la página de PC
    hoja: s.rol === 'supervisor' ? (prop_('HOJA_URL') || '') : '', usuario: s.u, nombre: s.nombre, rol: s.rol };
}

function guardarPlanificacion_(plan) { guardarJson_(H_PLAN, plan); }

function guardarJson_(hojaNombre, plan) {
  const ss = SpreadsheetApp.openById(prop_('SHEET_ID'));
  const sh = asegurar_(ss, hojaNombre, ['Parte', 'JSON']);
  sh.getRange('B:B').setNumberFormat('@');
  const txt = JSON.stringify(plan), filas = [];
  for (let i = 0; i < txt.length; i += 40000) filas.push([filas.length + 1, txt.substr(i, 40000)]);
  reemplazar_(sh, 2, filas);
}

function planificacion_() { return leerJson_(H_PLAN); }

function leerJson_(hojaNombre) {
  const sh = SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName(hojaNombre);
  if (!sh || sh.getLastRow() < 2) return null;
  const txt = sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]); }).join('');
  try { return JSON.parse(txt); } catch (e) { return null; }
}

function arbol_() {
  const sh = SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName(H.ARB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, Math.min(ENC_ARB.length, sh.getLastColumn())).getValues()
    .filter(function (r) { return r[0]; })
    .map(function (r) { return { k: String(r[0]), p: String(r[1]), n: String(r[2]), l: String(r[3]), f: Number(r[4]) || 0 }; });
}

function conteoFotos_() {
  const v = hoja_(H.FOT).getRange('C:C').getValues();
  const m = {};
  for (let i = 1; i < v.length; i++) { const t = String(v[i][0]); if (t) m[t] = (m[t] || 0) + 1; }
  return m;
}

// ───────────────────────── Fotos ─────────────────────────

function subirFoto_(s, p) {
  const id = String(p.foto_id || ''), origen = String(p.origen_id || '');
  if (!RE_ORIGEN.test(id) || !RE_ORIGEN.test(origen)) throw falla_('Identificador de la foto inválido.');
  const momento = MOMENTOS.indexOf(p.momento) !== -1 ? p.momento : 'otro';
  const datos = String(p.datos || ''), mini = String(p.mini || '');
  if (!datos || datos.length > MAX_FOTO_B64) throw falla_('La foto es demasiado grande (máx. 3 MB).');
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(mini) || mini.length > MAX_MINI) throw falla_('Miniatura inválida.');
  if (!/^[A-Za-z0-9+\/=]+$/.test(datos)) throw falla_('Formato de foto inválido.');
  const tag = String(p.tag || '').trim();
  const claveOk = RE_TAG.test(tag) || RE_UKEY.test(tag) || RE_UNUEVO.test(tag);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw falla_('Servidor ocupado. Se reintentará.', 'OCUPADO');
  try {
    const sh = hoja_(H.FOT);
    const enc = sh.getRange('A:A').createTextFinder(id).matchEntireCell(true).findNext();
    if (enc) return { ok: true, duplicado: true, foto_id: id };
    const bytes = Utilities.base64Decode(datos);
    const nombre = (RE_TAG.test(tag) ? tag : claveOk ? tag.replace(/[^A-Za-z0-9-]+/g, '_').slice(0, 30) : 'NUEVO') + '_' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmmss') +
      '_[' + (momento === 'antes' ? 'Antes' : momento === 'despues' ? 'Despues' : 'Otro') + ']_' + id.slice(0, 8) + '.jpg';
    const archivo = DriveApp.getFolderById(prop_('FOLDER_ID')).createFile(Utilities.newBlob(bytes, 'image/jpeg', nombre));
    sh.appendRow([id, origen, claveOk ? tag : '', momento, archivo.getId(), nombre, bytes.length, new Date(), s.u, mini]);
    SpreadsheetApp.flush();
    return { ok: true, duplicado: false, foto_id: id };
  } finally { lock.releaseLock(); }
}

function filaFoto_(id) {
  const sh = hoja_(H.FOT);
  const enc = sh.getRange('A:A').createTextFinder(String(id || '')).matchEntireCell(true).findNext();
  if (!enc || !RE_ORIGEN.test(String(id))) return null;
  return { fila: enc.getRow(), v: sh.getRange(enc.getRow(), 1, 1, ENC_FOT.length).getValues()[0] };
}

function fotosTag_(tag) {
  tag = String(tag || '');
  if (!RE_TAG.test(tag)) throw falla_('TAG inválido.');
  const v = hoja_(H.FOT).getDataRange().getValues();
  const out = [];
  for (let i = v.length - 1; i >= 1 && out.length < 30; i--) {
    if (String(v[i][2]) !== tag) continue;
    out.push({ foto_id: String(v[i][0]), momento: String(v[i][3]), subida: legible_(v[i][7]), usuario: String(v[i][8]), mini: String(v[i][9]) });
  }
  return out;
}

/** Fotos de una ubicación: las de Plan Infra (miniaturas publicadas) y las subidas desde la app que aún no se aplican. */
function fotosUbic_(k) {
  k = String(k || '');
  if (!RE_UKEY.test(k) && !RE_UNUEVO.test(k)) throw falla_('Ubicación inválida.');
  const out = [];
  const fu = SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName(H_FUB);
  if (fu && fu.getLastRow() > 1) {
    fu.getRange(2, 1, fu.getLastRow() - 1, 3).getValues().forEach(function (r) {
      if (String(r[0]) === k) out.push({ adj: Number(r[1]) || 0, mini: String(r[2]), estado: 'plan_infra' });
    });
  }
  const mov = hoja_(H.MOV).getDataRange().getValues(), ids = {};
  for (let i = 1; i < mov.length; i++) {
    const f = mov[i];
    if (String(f[M['Estado']]) !== ESTADOS.PEND || String(f[M['Tipo']]) !== 'ubic_foto') continue;
    String(f[M['Fotos']] || '').split(',').forEach(function (x) { if (x) ids[x] = true; });
  }
  const v = hoja_(H.FOT).getDataRange().getValues();
  for (let i = v.length - 1; i >= 1; i--) {
    if (String(v[i][2]) === k && ids[String(v[i][0])]) out.push({ foto_id: String(v[i][0]), mini: String(v[i][9]), estado: 'por_aplicar', usuario: String(v[i][8]) });
  }
  return out;
}

function fotoCompleta_(id) {
  const f = filaFoto_(id);
  if (!f) throw falla_('La foto no existe.');
  const blob = DriveApp.getFileById(String(f.v[4])).getBlob();
  return { foto_id: String(f.v[0]), nombre: String(f.v[5]), momento: String(f.v[3]), tag: String(f.v[2]),
    datos: Utilities.base64Encode(blob.getBytes()) };
}

// ───────────────────────── Movimientos desde terreno ─────────────────────────

function registrar_(s, p) {
  const r = p.movimiento || {};
  const origen = String(r.origen_id || '');
  if (!RE_ORIGEN.test(origen)) throw falla_('Identificador del registro inválido.');
  const tipo = String(r.tipo || '');
  if (TIPOS.indexOf(tipo) === -1) throw falla_('Tipo de registro desconocido.');
  if (s.pi && tipo !== 'inspeccion') throw falla_('Con tu cuenta de Plan Infra solo se cargan inspecciones desde la página de PC.', 'PERMISO');
  const fotos = (Array.isArray(r.fotos) ? r.fotos : []).map(String);
  const maxFotos = tipo === 'inspeccion' ? MAX_FOTOS_INSP : MAX_FOTOS_MOV;
  const esUbic = tipo.indexOf('ubic_') === 0;
  if (fotos.length > maxFotos) throw falla_('Máximo ' + maxFotos + ' fotos por registro.');
  fotos.forEach(function (id) { if (!filaFoto_(id)) throw falla_('Falta subir una foto. Se reintentará.', 'FOTO_PENDIENTE'); });
  const d = r.datos || {};
  let tag = String(r.tag || '').trim(), datos = {}, idPI = Number(r.id) || '', actividad = '';
  const fechaTel = fechaIso_(r.creado) || new Date();

  if (tipo !== 'nuevo' && tipo !== 'inspeccion' && !esUbic) {
    const t = tagsPublicados_().filter(function (x) { return x.tag === tag && (!idPI || x.id === idPI); })[0];
    if (!t) throw falla_('El TAG ' + tag + ' ya no está abierto en Plan Infra. Actualiza los datos.');
    idPI = t.id; actividad = t.actividad;
    if (tipo === 'plan' && !t.ot) throw falla_('El TAG ' + tag + ' no tiene OT en Plan Infra: hay que crearla primero.');
  }
  if (tipo === 'foto') {
    if (!fotos.length) throw falla_('Agrega al menos una foto.');
    datos = { momento: MOMENTOS.indexOf(d.momento) !== -1 ? d.momento : 'antes' };
  } else if (tipo === 'estado') {
    if (d.status !== 'En Proceso') throw falla_('Estado no permitido.');
    datos = { status: 'En Proceso', comentario: texto_(d.comentario, 300) };
  } else if (tipo === 'cierre') {
    if (!fotos.length) throw falla_('El cierre requiere al menos una foto del trabajo terminado.');
    const comentario = texto_(d.comentario, 600);
    if (!comentario) throw falla_('Escribe el comentario de cierre.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.fecha || ''))) throw falla_('Fecha de cierre inválida.');
    datos = { fecha: String(d.fecha), comentario: comentario, colaborador: texto_(d.colaborador, 20),
      ot_sap: String(d.ot_sap || '').replace(/\D/g, '').slice(0, 12) };
  } else if (tipo === 'estado_ot') {
    if (s.rol !== 'supervisor') throw falla_('Solo un supervisor puede cambiar el estado de una OT.', 'PERMISO');
    const t = tagsPublicados_().filter(function (x) { return x.tag === tag && x.id === idPI; })[0];
    if (!t || !t.ot) throw falla_('Este TAG no tiene OT en Plan Infra.');
    let trans = []; try { trans = JSON.parse(t.transiciones || '[]'); } catch (e) { trans = []; }
    const destino = trans.filter(function (x) { return x.c === String(d.a || ''); })[0];
    if (!destino) throw falla_('Ese cambio de estado no está permitido para la OT (actualiza los datos).');
    const comentario = texto_(d.comentario, 500);
    if (destino.com && !comentario) throw falla_('Este cambio de estado requiere un comentario.');
    datos = { ot: t.ot, de: t.estado_cod, de_nombre: t.estado_ot, a: destino.c, a_nombre: destino.n, comentario: comentario };
  } else if (tipo === 'tag_editar') {
    if (s.rol !== 'supervisor') throw falla_('Solo un supervisor puede modificar un TAG.', 'PERMISO');
    if (!(idPI > 0)) throw falla_('Este registro no tiene levantamiento en Plan Infra: no se puede modificar desde la app.');
    const LARGO = { actividad: 120, planta: 60, zona: 60, ubicacion: 120, sub_ubicacion: 120, criticidad: 30, clase: 60, clase_m: 60, colaborador: 20, observacion: 255 };
    const cambios = {}, antes = {};
    Object.keys(LARGO).forEach(function (k) {
      if (d.cambios && Object.prototype.hasOwnProperty.call(d.cambios, k)) {
        cambios[k] = texto_(d.cambios[k], LARGO[k]);
        antes[k] = texto_((d.antes || {})[k], LARGO[k]);
      }
    });
    if (d.cambios && Array.isArray(d.cambios.ubicacion_ruta)) {   // ubicación elegida en el árbol de Plan Infra (claves nivel:id)
      const ruta = d.cambios.ubicacion_ruta.map(String);
      if (!ruta.length || ruta.length > 6 || !ruta.every(function (k) { return RE_UKEY.test(k); }) || ruta[0].indexOf('plant:') !== 0) throw falla_('Ubicación del árbol inválida.');
      cambios.ubicacion_ruta = ruta;
      antes.ubicacion_ruta = (Array.isArray((d.antes || {}).ubicacion_ruta) ? d.antes.ubicacion_ruta : []).map(String).slice(0, 6);
    }
    if (!Object.keys(cambios).length) throw falla_('No hay cambios que guardar.');
    if ('actividad' in cambios && !cambios.actividad) throw falla_('La actividad es obligatoria.');
    datos = { cambios: cambios, antes: antes };
  } else if (tipo === 'plan') {
    if (s.rol !== 'supervisor') throw falla_('Solo un supervisor puede programar.', 'PERMISO');
    const bloques = (Array.isArray(d.bloques) ? d.bloques : []).map(function (b) {
      const f = String(b.fecha || ''), de = String(b.desde || ''), ha = String(b.hasta || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{2}:\d{2}$/.test(de) || !/^\d{2}:\d{2}$/.test(ha)) throw falla_('Día u horario no válido.');
      if (ha <= de) throw falla_('La hora de término debe ser posterior al inicio (' + f + ').');
      return { fecha: f, desde: de, hasta: ha };
    });
    if (!bloques.length || bloques.length > 10) throw falla_('Agrega entre 1 y 10 días.');
    const equipo = (Array.isArray(d.equipo) ? d.equipo : []).map(String).filter(function (k) { return RE_RECURSO.test(k); }).slice(0, 15);
    datos = { bloques: bloques, responsable: texto_(d.responsable, 120), equipo: equipo,
      equipo_nombres: (Array.isArray(d.equipo_nombres) ? d.equipo_nombres : []).map(function (n) { return texto_(n, 120); }).slice(0, 15) };
  } else if (esUbic) {
    if ((s.modulos || ['tag']).indexOf('ubic') === -1) throw falla_('Tu usuario no tiene el módulo de Ubicaciones.', 'PERMISO');
    const claveOk = function (x) { return RE_UKEY.test(String(x || '')) || RE_UNUEVO.test(String(x || '')); };
    tag = '';
    if (tipo === 'ubic_foto') {
      if (!claveOk(d.k)) throw falla_('Ubicación inválida.');
      if (!fotos.length || fotos.length > MAX_FOTOS_UBIC) throw falla_('Agrega entre 1 y ' + MAX_FOTOS_UBIC + ' fotos.');
      datos = { k: String(d.k), nombre: texto_(d.nombre, 120) };
    } else {
      if (s.rol !== 'supervisor') throw falla_('Solo un supervisor puede crear o modificar ubicaciones.', 'PERMISO');
      if (tipo === 'ubic_nueva') {
        if (!claveOk(d.padre) || /^location:/.test(String(d.padre))) throw falla_('Ubicación de origen inválida.');
        const nombre = texto_(d.nombre, 120);
        if (!nombre) throw falla_('El nombre es obligatorio.');
        datos = { padre: String(d.padre), nombre: nombre, descripcion: texto_(d.descripcion, 300) };
      } else if (tipo === 'ubic_editar') {
        const nombre = texto_(d.nombre, 120);
        if (!claveOk(d.k) || /^plant:/.test(String(d.k))) throw falla_('Ubicación inválida.');
        if (!nombre) throw falla_('El nombre es obligatorio.');
        datos = { k: String(d.k), nombre: nombre, descripcion: texto_(d.descripcion, 300) };
      } else {    // ubic_foto_quitar
        if (!claveOk(d.k) || !(Number(d.adj) > 0)) throw falla_('Foto inválida.');
        datos = { k: String(d.k), adj: Number(d.adj) };
      }
    }
    actividad = 'Ubicación · ' + (datos.nombre || datos.k || datos.padre || '');
  } else if (tipo === 'inspeccion') {
    if ((s.modulos || ['tag']).indexOf('infra') === -1) throw falla_('Tu usuario no tiene el módulo de Inspección de infraestructura.', 'PERMISO');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.fecha || ''))) throw falla_('Fecha de inspección inválida.');
    const items = (Array.isArray(d.items) ? d.items : []).slice(0, MAX_ITEMS_INSP).map(function (i) {
      const res = String(i.r || ''), obs = texto_(i.o, 600);
      if (RESULTADOS_INSP.indexOf(res) === -1) throw falla_('Resultado de ítem inválido.');
      if (res === 'no_conforme' && !obs) throw falla_('«' + texto_(i.c, 60) + ' · ' + texto_(i.e, 60) + '»: la observación es obligatoria si es No conforme.');
      const f = (Array.isArray(i.f) ? i.f : []).map(String).filter(function (x) { return fotos.indexOf(x) !== -1; }).slice(0, 8);
      return { c: texto_(i.c, 60), e: texto_(i.e, 60), r: res, o: obs, f: f };
    });
    if (!items.length) throw falla_('La inspección no trae ítems.');
    datos = { planta_id: /^\d+$/.test(String(d.planta_id || '')) ? Number(d.planta_id) : '', planta: texto_(d.planta, 120), zona: texto_(d.zona, 120),
      ubicacion: ubicacionInsp_(d.ubicacion), ub_k: /^(plant|area|sector|subsector|location):\d+$/.test(String(d.ub_k || '')) ? String(d.ub_k) : '', mes: /^\d{4}-\d{2}$/.test(String(d.mes || '')) ? String(d.mes) : '', fecha: String(d.fecha), hora: /^\d{2}:\d{2}$/.test(String(d.hora || '')) ? String(d.hora) : '', items: items };
    if (d.pc === true) datos.pc = true;                                  // solo los envía la página de PC
    if (d.responsable) datos.responsable = texto_(d.responsable, 120);
    if (d.resumen) datos.resumen = texto_(d.resumen, 500);
    tag = '';
    actividad = 'Inspección de infraestructura · ' + (datos.zona || datos.planta || '');
  } else {    // nuevo
    const lev = /^\d{4}-\d{2}-\d{2}$/.test(String(d.levantamiento || '')) ? String(d.levantamiento) : Utilities.formatDate(fechaTel, Session.getScriptTimeZone(), 'yyyy-MM-dd');
    datos = { levantamiento: lev };
    ['actividad', 'observacion', 'planta', 'zona', 'ubicacion', 'sub_ubicacion', 'criticidad', 'clase', 'clase_m', 'colaborador']
      .forEach(function (k) { datos[k] = texto_(d[k], k === 'observacion' ? 255 : 120); });
    if (!datos.actividad) throw falla_('La actividad es obligatoria.');
    if (!datos.planta || !datos.zona || !datos.criticidad) throw falla_('Completa planta, zona y criticidad.');
    actividad = datos.actividad;
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw falla_('Servidor ocupado. Se reintentará.', 'OCUPADO');
  try {
    const sh = hoja_(H.MOV);
    const enc = sh.getRange('A:A').createTextFinder(origen).matchEntireCell(true).findNext();
    if (enc) {
      const f = sh.getRange(enc.getRow(), 1, 1, ENC_MOV.length).getValues()[0];
      return { ok: true, duplicado: true, origen_id: origen, recepcion: String(f[M['Recepción']]), tag: String(f[M['Tag']]), recibido: legible_(f[M['Recibido (servidor)']]) };
    }
    if (tipo === 'nuevo') tag = tagLibre_(datos.levantamiento, tag);
    const props = PropertiesService.getScriptProperties();
    const anio = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy');
    const n = Number(props.getProperty('REC_' + anio) || 0) + 1;
    props.setProperty('REC_' + anio, String(n));
    const recepcion = 'TT-' + anio + '-' + ('000000' + n).slice(-6);
    const ahora = new Date();
    sh.appendRow([origen, recepcion, ahora, fechaTel, s.u, txt_(s.nombre), tipo, idPI, tag, txt_(actividad),
      txt_(JSON.stringify(datos)), fotos.join(','), ESTADOS.PEND, '', '', ahora, txt_(texto_(r.dispositivo || s.disp, 40))]);
    if (fotos.length) {             // las fotos quedan asociadas al TAG (en un nuevo, al número asignado)
      const fs = hoja_(H.FOT);
      fotos.forEach(function (id) { const f = filaFoto_(id); if (f) fs.getRange(f.fila, 3).setValue(tipo === 'ubic_foto' ? datos.k : tag); });
    }
    SpreadsheetApp.flush();
    auditar_(s.u, 'Registro ' + tipo, recepcion + ' · TAG ' + tag);
    return { ok: true, duplicado: false, origen_id: origen, recepcion: recepcion, tag: tag, recibido: fmt_(ahora) };
  } finally { lock.releaseLock(); }
}

/** Ubicación elegida en el árbol de Plan Infra: claves «nivel:id» (planta › área › …) y su nombre legible. */
function ubicacionInsp_(u) {
  u = u || {};
  const ruta = (Array.isArray(u.ruta) ? u.ruta : []).map(String).filter(function (k) { return /^[a-z]+:\d+$/.test(k); }).slice(0, 8);
  return { ruta: ruta, nombre: texto_(u.nombre, 300) };
}

/** Número de TAG para un levantamiento nuevo: MMDDA + correlativo desde 9999 hacia abajo, saltando los usados
 *  (lista de Plan Infra + TAG ya asignados aquí). Respeta el propuesto por el teléfono si sigue libre. */
function tagLibre_(levIso, propuesto) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(levIso);
  const prefijo = m[2] + m[3] + m[1].slice(-1);
  const usados = {};
  listas_().usados.forEach(function (t) { usados[t] = true; });
  tagsPublicados_().forEach(function (t) { usados[t.tag] = true; });
  hoja_(H.MOV).getRange('I:I').getValues().forEach(function (x) { usados[String(x[0])] = true; });
  if (RE_TAG.test(propuesto) && propuesto.indexOf(prefijo) === 0 && !usados[propuesto]) return propuesto;
  for (let c = 9999; c >= 1; c--) {
    const t = prefijo + ('0000' + c).slice(-4);
    if (!usados[t]) return t;
  }
  throw falla_('No quedan correlativos libres para ese día.');
}

function movimiento_(f) {
  let datos = {};
  try { datos = JSON.parse(String(f[M['Datos']] || '{}')); } catch (e) { datos = {}; }
  return { origen_id: String(f[M['ID origen']]), recepcion: String(f[M['Recepción']]), recibido: legible_(f[M['Recibido (servidor)']]),
    recibido_iso: iso_(f[M['Recibido (servidor)']]), creado: iso_(f[M['Fecha teléfono']]), usuario: String(f[M['Usuario']]),
    nombre: String(f[M['Nombre']]), tipo: String(f[M['Tipo']]), id: Number(f[M['ID Plan Infra']]) || null,
    tag: String(f[M['Tag']]), actividad: String(f[M['Actividad']]), datos: datos,
    fotos: String(f[M['Fotos']] || '').split(',').filter(String), estado: String(f[M['Estado']]),
    mensaje: String(f[M['Mensaje Plan Infra']]), aplicado: legible_(f[M['Aplicado en']]), dispositivo: String(f[M['Dispositivo']]) };
}

function historial_(s) {
  const v = hoja_(H.MOV).getDataRange().getValues();
  const out = [];
  for (let i = v.length - 1; i >= 1 && out.length < 100; i--) {
    if (String(v[i][M['Usuario']]) === s.u) out.push(movimiento_(v[i]));
  }
  return { ok: true, movimientos: out };
}

// ───────────────────────── Plan Infra: pendientes y confirmación ─────────────────────────

function pendientes_(p) {
  validarClavePlanInfra_(p.clave);
  const max = Math.min(Math.max(Number(p.max) || 100, 1), 300);
  const v = hoja_(H.MOV).getDataRange().getValues();
  const out = [];
  for (let i = 1; i < v.length && out.length < max; i++) {
    if (String(v[i][M['Estado']]) === ESTADOS.PEND) out.push(movimiento_(v[i]));
  }
  return { ok: true, movimientos: out };
}

function confirmar_(p) {
  validarClavePlanInfra_(p.clave);
  const res = Array.isArray(p.resultados) ? p.resultados : [];
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw falla_('Servidor ocupado. Reintenta.', 'OCUPADO');
  let n = 0;
  try {
    const sh = hoja_(H.MOV);
    const ids = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(function (x) { return String(x[0]); });
    const ahora = new Date();
    res.forEach(function (r) {
      const estado = [ESTADOS.APL, ESTADOS.REC].indexOf(r.estado) !== -1 ? r.estado : null;
      const i = ids.indexOf(String(r.origen_id || ''));
      if (!estado || i < 1) return;
      const fila = sh.getRange(i + 1, 1, 1, ENC_MOV.length).getValues()[0];
      if (fila[M['Estado']] === ESTADOS.APL) return;            // uno aplicado no retrocede
      fila[M['Estado']] = estado;
      fila[M['Mensaje Plan Infra']] = txt_(texto_(r.mensaje || '', 300));
      if (estado === ESTADOS.APL) fila[M['Aplicado en']] = ahora;
      fila[M['Actualizado']] = ahora;
      sh.getRange(i + 1, 1, 1, ENC_MOV.length).setValues([fila]);
      n++;
    });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  hoja_(H.SYNC).appendRow([new Date(), 'confirmar', n + ' de ' + res.length + ' actualizados']);
  return { ok: true, actualizados: n };
}

// ───────────────────────── Utilidades ─────────────────────────

function auditar_(u, accion, detalle) { hoja_(H.AUD).appendRow([new Date(), txt_(u), accion, txt_(detalle || '')]); }
function registrarError_(origen, codigo, msg, detalle) { try { hoja_(H.ERR).appendRow([new Date(), origen, codigo, txt_(msg), txt_(detalle)]); } catch (e) { console.error(e); } }
function txt_(v) { v = String(v == null ? '' : v); return /^[=+\-@]/.test(v) ? "'" + v : v; }   // evita fórmulas
function texto_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function hoja_(nombre) {
  const id = prop_('SHEET_ID');
  if (!id) throw falla_('Servidor sin configurar: ejecuta configurar().', 'SERVIDOR');
  const sh = SpreadsheetApp.openById(id).getSheetByName(nombre);
  if (!sh) throw falla_('Falta la hoja ' + nombre + ': ejecuta configurar().', 'SERVIDOR');
  return sh;
}
function fechaIso_(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(v || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)) : null;
}
function iso_(d) { return d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss") : ''; }
function legible_(v) { return v instanceof Date ? fmt_(v) : String(v || ''); }
function fmt_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), FMT); }
function ahora_() { return fmt_(new Date()); }
function falla_(msg, codigo) { const e = new Error(msg); e.codigo = codigo || 'VALIDACION'; return e; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
