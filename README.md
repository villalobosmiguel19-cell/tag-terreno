# TAG Terreno – app móvil (Plan Infra)

Aplicación web instalable (PWA) **por módulos** para trabajar en terreno. **Módulo 1: Seguimiento de TAG** —
ver los TAG abiertos, subir fotos, pasarlos a «En Proceso», cerrarlos con foto «después» y levantar TAG nuevos.

Misma estructura que **Control Suministros** y **Materiales SAP**: se publica en **GitHub Pages**; el servidor de
intercambio es un **Google Apps Script** propio (`servidor/Code.gs`, proyecto `GAS_TAG_Terreno`) con su hoja y su
carpeta de fotos en Drive. **Plan Infra** (PC del supervisor) es el sistema maestro.

```
Celular (esta PWA) ─HTTPS─► Apps Script + hoja + Drive ◄─HTTPS saliente─ Plan Infra (/tag-terreno) ─► bandeja de levantamientos ─► Excel a SharePoint
```

* **SharePoint no se toca.** Lo que llega desde terreno se revisa en Plan Infra › *TAG Terreno* y, al **aplicarlo**,
  pasa a la bandeja de levantamientos (Status, Cierre, Semana, Día, OT, fotos Antes/Después). De ahí sale en el
  Excel de envío de siempre.
* Sin señal todo queda en el teléfono (fotos en IndexedDB) y se envía solo al volver la conexión; los IDs de origen
  evitan duplicados.
* `config.js` solo lleva la URL pública `/exec`; no hay claves en este repositorio.
* TAG nuevos: número **MMDDA + correlativo desde 9999 hacia abajo**, saltando los ya usados (lista de Plan Infra +
  los asignados en Google). El teléfono muestra el propuesto; Google confirma el definitivo al recibirlo.

## Archivos
| Archivo | Uso |
|---|---|
| `index.html`, `app.js`, `styles.css` | La aplicación |
| `config.js` | URL del Apps Script desplegado (`API_URL`) |
| `manifest.json`, `sw.js`, `icons/` | Instalación como app y funcionamiento sin conexión |
| `servidor/Code.gs`, `servidor/appsscript.json` | Servidor de Google Apps Script |
| `herramientas/generar_iconos.py` | Regenera los íconos «TG» (Pillow) |

## Puesta en marcha
1. **Apps Script** (cuenta de Google del supervisor, la misma de las otras apps): nuevo proyecto `GAS_TAG_Terreno` →
   pegar `Code.gs` y `appsscript.json` → ejecutar `configurar()` (pide permiso de Hojas y Drive; crea la hoja
   `GAS_TAG_Terreno` y la carpeta `TAG_TERRENO_FOTOS`) → ejecutar `generarClavePlanInfra()` y copiar el valor del registro.
2. **Usuarios (igual que Materiales SAP):** se crean en Plan Infra › *TAG Terreno* › **Usuarios de la app** (permiso
   `admin.usuarios`). Al crear uno se muestra UNA vez su **clave inicial** de un solo uso (####-####) para entregarla en
   persona; Plan Infra publica a Google solo su huella. En el primer ingreso cada uno define su clave personal (solo
   Google la conoce). «Nueva clave inicial» anula la anterior; «Desactivar» corta su sesión. Nada se toca en Apps Script.
   La pestaña `Usuarios` de la hoja es una copia de solo lectura.
3. **Implementar › Aplicación web** (ejecutar como: yo; acceso: cualquier usuario) → copiar la URL `/exec` a `config.js`.
4. **GitHub Pages:** repositorio público con esta carpeta (sin `servidor/` si se prefiere) → rama `main`, carpeta raíz.
5. **Plan Infra** — en `.env`:
   ```
   TAG_GAS_URL=<url /exec>
   TAG_GAS_CLAVE=<valor de generarClavePlanInfra()>
   TAG_GAS_HOJA_URL=<enlace a la hoja, opcional>
   TAG_MOVIL_AUTO=1        # opcional: sincroniza solo cada 5 min (sin esto, botón «Sincronizar ahora»)
   ```
   Reiniciar `iniciar.bat` → menú **TAG Terreno (app móvil)** → *Sincronizar ahora* (publica los TAG abiertos).

## Agregar un módulo nuevo
* App: un bloque `<div class="menu" data-modulo="<clave>">` en la vista Inicio + sus vistas; el bloque se muestra solo
  a quien tenga esa clave en sus módulos (campo `modulos` del usuario en Plan Infra, `usuarios.MODULOS`).
* Servidor: nuevas acciones en `despachar_` y sus pestañas en `configurar()` (las existentes no se tocan).
* Subir `VERSION` en `sw.js` y en `app.js` (p. ej. `tt-v2`) para que los teléfonos tomen la versión nueva.

## Reversión en Plan Infra
`Plan_Infra_1.2/rollback/tag-terreno-20261130-before/README.txt` (sin tablas ni migraciones).
