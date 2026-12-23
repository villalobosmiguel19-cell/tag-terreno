/* Argon2id 1.3 (RFC 9106) y BLAKE2b en JavaScript puro.
 * Sirve para que la página de PC calcule la huella de la clave de Plan Infra en el propio equipo: la clave no sale de él.
 * Contrastado byte a byte con argon2-cffi, la librería con que Plan Infra guarda las claves. No cambiar sin volver a compararlo. */
(function (raiz) {
  'use strict';

  // ── BLAKE2b (palabras de 64 bits como pares [baja, alta] de 32) ──
  const IV = Int32Array.of(0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
    0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19);
  const SIGMA = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]];

  function sumar(v, a, lo, hi) {                                   // v[a] += (lo, hi) con acarreo
    const s = (v[a] >>> 0) + (lo >>> 0);
    v[a] = s;
    v[a + 1] = v[a + 1] + hi + (s > 0xffffffff ? 1 : 0);
  }
  function mezclar(v, a, b, c, d, m, x, y) {
    let l, h;
    sumar(v, a, v[b], v[b + 1]); sumar(v, a, m[x], m[x + 1]);
    l = v[d] ^ v[a]; h = v[d + 1] ^ v[a + 1]; v[d] = h; v[d + 1] = l;                                   // rotar 32
    sumar(v, c, v[d], v[d + 1]);
    l = v[b] ^ v[c]; h = v[b + 1] ^ v[c + 1]; v[b] = (l >>> 24) | (h << 8); v[b + 1] = (h >>> 24) | (l << 8);
    sumar(v, a, v[b], v[b + 1]); sumar(v, a, m[y], m[y + 1]);
    l = v[d] ^ v[a]; h = v[d + 1] ^ v[a + 1]; v[d] = (l >>> 16) | (h << 16); v[d + 1] = (h >>> 16) | (l << 16);
    sumar(v, c, v[d], v[d + 1]);
    l = v[b] ^ v[c]; h = v[b + 1] ^ v[c + 1]; v[b] = (l << 1) | (h >>> 31); v[b + 1] = (h << 1) | (l >>> 31);   // rotar 63
  }
  function blake2b(datos, largo) {
    const h = Int32Array.from(IV), v = new Int32Array(32), m = new Int32Array(32), bloque = new Uint8Array(128);
    h[0] ^= 0x01010000 ^ largo;
    let pos = 0;
    do {
      const n = Math.min(128, datos.length - pos);
      bloque.fill(0); bloque.set(datos.subarray(pos, pos + n)); pos += n;
      for (let i = 0; i < 32; i++) m[i] = bloque[4 * i] | (bloque[4 * i + 1] << 8) | (bloque[4 * i + 2] << 16) | (bloque[4 * i + 3] << 24);
      v.set(h); v.set(IV, 16);
      v[24] ^= pos;                                                // contador de bytes (menos de 4 GB)
      if (pos >= datos.length) { v[28] = ~v[28]; v[29] = ~v[29]; }
      for (let r = 0; r < 12; r++) {
        const s = SIGMA[r % 10];
        mezclar(v, 0, 8, 16, 24, m, 2 * s[0], 2 * s[1]); mezclar(v, 2, 10, 18, 26, m, 2 * s[2], 2 * s[3]);
        mezclar(v, 4, 12, 20, 28, m, 2 * s[4], 2 * s[5]); mezclar(v, 6, 14, 22, 30, m, 2 * s[6], 2 * s[7]);
        mezclar(v, 0, 10, 20, 30, m, 2 * s[8], 2 * s[9]); mezclar(v, 2, 12, 22, 24, m, 2 * s[10], 2 * s[11]);
        mezclar(v, 4, 14, 16, 26, m, 2 * s[12], 2 * s[13]); mezclar(v, 6, 8, 18, 28, m, 2 * s[14], 2 * s[15]);
      }
      for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
    } while (pos < datos.length);
    const out = new Uint8Array(largo);
    for (let i = 0; i < largo; i++) out[i] = h[i >> 2] >>> (8 * (i & 3));
    return out;
  }

  const le32 = (n) => Uint8Array.of(n, n >>> 8, n >>> 16, n >>> 24);
  function unir(partes) {
    const out = new Uint8Array(partes.reduce((t, p) => t + p.length, 0));
    let i = 0;
    for (const p of partes) { out.set(p, i); i += p.length; }
    return out;
  }
  function hashLargo(datos, largo) {                               // H' de Argon2
    const entrada = unir([le32(largo), datos]);
    if (largo <= 64) return blake2b(entrada, largo);
    const out = new Uint8Array(largo);
    let v = blake2b(entrada, 64), i = 0;
    for (; largo - i > 64; i += 32) { out.set(v.subarray(0, 32), i); if (largo - i - 32 > 64) v = blake2b(v, 64); }
    out.set(blake2b(v, largo - i), i);
    return out;
  }

  // ── Compresión de bloques de 1 KB ──
  function altoMul(a, b) {                                         // 32 bits altos de a×b sin signo
    const al = a & 0xffff, ah = a >>> 16, bl = b & 0xffff, bh = b >>> 16;
    const x = al * bh, y = ah * bl;
    const medio = ((al * bl) >>> 16) + (x & 0xffff) + (y & 0xffff);
    return (ah * bh + (x >>> 16) + (y >>> 16) + (medio >>> 16)) >>> 0;
  }
  function g(r, a, b) {                                            // r[a] = r[a] + r[b] + 2·baja(r[a])·baja(r[b])
    const al = r[a], bl = r[b];
    const pl = Math.imul(al, bl) >>> 0, ph = altoMul(al, bl);
    const s = (al >>> 0) + (bl >>> 0) + ((pl << 1) >>> 0);
    r[a] = s;
    r[a + 1] = r[a + 1] + r[b + 1] + ((ph << 1) | (pl >>> 31)) + ((s / 4294967296) | 0);
  }
  function gb(r, a, b, c, d) {
    let l, h;
    g(r, a, b); l = r[d] ^ r[a]; h = r[d + 1] ^ r[a + 1]; r[d] = h; r[d + 1] = l;
    g(r, c, d); l = r[b] ^ r[c]; h = r[b + 1] ^ r[c + 1]; r[b] = (l >>> 24) | (h << 8); r[b + 1] = (h >>> 24) | (l << 8);
    g(r, a, b); l = r[d] ^ r[a]; h = r[d + 1] ^ r[a + 1]; r[d] = (l >>> 16) | (h << 16); r[d + 1] = (h >>> 16) | (l << 16);
    g(r, c, d); l = r[b] ^ r[c]; h = r[b + 1] ^ r[c + 1]; r[b] = (l << 1) | (h >>> 31); r[b + 1] = (h << 1) | (l >>> 31);
  }
  function vuelta(r, v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15) {
    gb(r, v0, v4, v8, v12); gb(r, v1, v5, v9, v13); gb(r, v2, v6, v10, v14); gb(r, v3, v7, v11, v15);
    gb(r, v0, v5, v10, v15); gb(r, v1, v6, v11, v12); gb(r, v2, v7, v8, v13); gb(r, v3, v4, v9, v14);
  }
  const R = new Int32Array(256), T = new Int32Array(256);
  function comprimir(x, ix, y, iy, z, iz, acumular) {              // z = G(x, y)  (⊕ z anterior si acumular)
    for (let i = 0; i < 256; i++) { const v = x[ix + i] ^ y[iy + i]; R[i] = v; T[i] = acumular ? v ^ z[iz + i] : v; }
    for (let i = 0; i < 256; i += 32) vuelta(R, i, i + 2, i + 4, i + 6, i + 8, i + 10, i + 12, i + 14, i + 16, i + 18, i + 20, i + 22, i + 24, i + 26, i + 28, i + 30);
    for (let k = 0; k < 32; k += 4) vuelta(R, k, k + 2, k + 32, k + 34, k + 64, k + 66, k + 96, k + 98, k + 128, k + 130, k + 160, k + 162, k + 192, k + 194, k + 224, k + 226);
    for (let i = 0; i < 256; i++) z[iz + i] = T[i] ^ R[i];
  }

  // ── Argon2id ──
  /** clave y sal: Uint8Array. o = { m (KiB), t, p, largo }. Devuelve la huella (Uint8Array). */
  function argon2id(clave, sal, o) {
    const p = o.p, t = o.t, largo = o.largo || 32;
    const h0 = blake2b(unir([le32(p), le32(largo), le32(o.m), le32(t), le32(0x13), le32(2),
      le32(clave.length), clave, le32(sal.length), sal, le32(0), le32(0)]), 64);
    const bloques = 4 * p * Math.floor(Math.max(o.m, 8 * p) / (4 * p)), columnas = bloques / p, tramo = columnas / 4;
    const mem = new Int32Array(bloques * 256);
    const vista = new DataView(mem.buffer);
    for (let l = 0; l < p; l++) {
      for (let j = 0; j < 2; j++) {
        const b = hashLargo(unir([h0, le32(j), le32(l)]), 1024), base = (l * columnas + j) * 1024;
        for (let i = 0; i < 1024; i += 4) vista.setInt32(base + i, b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24), true);
      }
    }
    const cero = new Int32Array(256), entrada = new Int32Array(256), direcciones = new Int32Array(256);
    const siguientes = () => { entrada[12]++; comprimir(cero, 0, entrada, 0, direcciones, 0, false); comprimir(cero, 0, direcciones, 0, direcciones, 0, false); };

    for (let pasada = 0; pasada < t; pasada++) {
      for (let s = 0; s < 4; s++) {
        for (let l = 0; l < p; l++) {
          const independiente = pasada === 0 && s < 2;               // parte «i» de argon2id
          if (independiente) {
            entrada.fill(0);
            entrada[0] = pasada; entrada[2] = l; entrada[4] = s; entrada[6] = bloques; entrada[8] = t; entrada[10] = 2;
          }
          let desde = 0;
          if (pasada === 0 && s === 0) { desde = 2; if (independiente) siguientes(); }
          for (let i = desde; i < tramo; i++) {
            const col = s * tramo + i;
            const previo = (l * columnas + (col === 0 ? columnas - 1 : col - 1)) * 256;
            let j1, j2;
            if (independiente) {
              if (i % 128 === 0) siguientes();
              j1 = direcciones[2 * (i % 128)] >>> 0; j2 = direcciones[2 * (i % 128) + 1] >>> 0;
            } else { j1 = mem[previo] >>> 0; j2 = mem[previo + 1] >>> 0; }
            const carril = pasada === 0 && s === 0 ? l : j2 % p, mismo = carril === l;
            let area;
            if (pasada === 0) area = s === 0 ? i - 1 : (mismo ? s * tramo + i - 1 : s * tramo - (i === 0 ? 1 : 0));
            else area = mismo ? columnas - tramo + i - 1 : columnas - tramo - (i === 0 ? 1 : 0);
            const rel = area - 1 - altoMul(area, altoMul(j1, j1));
            const inicio = pasada !== 0 && s !== 3 ? (s + 1) * tramo : 0;
            const ref = (carril * columnas + ((inicio + rel) % columnas)) * 256;
            comprimir(mem, previo, mem, ref, mem, (l * columnas + col) * 256, pasada > 0);
          }
        }
      }
    }
    const final = new Int32Array(256);
    for (let l = 0; l < p; l++) {
      const ultimo = (l * columnas + columnas - 1) * 256;
      for (let i = 0; i < 256; i++) final[i] ^= mem[ultimo + i];
    }
    const bytes = new Uint8Array(1024);
    for (let i = 0; i < 1024; i++) bytes[i] = final[i >> 2] >>> (8 * (i & 3));
    return hashLargo(bytes, largo);
  }

  raiz.argon2id = argon2id;
})(typeof window !== 'undefined' ? window : this);
