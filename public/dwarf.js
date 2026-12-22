// dwarf.js — cosa c'è scritto dentro un file .elf oltre al codice: simboli, righe C, funzioni, variabili, tipi e come
// risalire lo stack (formato ELF32 e DWARF 4 e 5, quello del GCC di STM32CubeIDE con -g). Niente DOM: gira anche in Node.
//   const e = new Elf(buf);  e.simbolo('uwTick')  e.funzione(pc)  e.riga(pc) → { file, riga, da, a }  e.indirizzi(file, riga)
//   e.locali(pc)  e.globali()  e.posizione(var, ctx)  e.risali(regs, leggi)
const td = new TextDecoder();
class Let {                                                  // lettore di byte
  constructor(b, p = 0, fine = b.length) { this.b = b; this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); this.p = p; this.fine = fine; }
  u8() { return this.b[this.p++]; }
  i8() { return this.v.getInt8(this.p++); }
  u16() { const x = this.v.getUint16(this.p, true); this.p += 2; return x; }
  u32() { const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  u64() { const a = this.u32(), b = this.u32(); return a + b * 4294967296; }
  un(n) { let x = 0; for (let i = 0; i < n; i++) x += this.b[this.p++] * 2 ** (8 * i); return x; }
  uleb() { let r = 0, s = 1, x; do { x = this.b[this.p++]; r += (x & 127) * s; s *= 128; } while (x & 128); return r; }
  sleb() { let r = 0, s = 1, x; do { x = this.b[this.p++]; r += (x & 127) * s; s *= 128; } while (x & 128); return x & 64 ? r - s : r; }
  str() { let q = this.p; while (this.b[q]) q++; const s = td.decode(this.b.subarray(this.p, q)); this.p = q + 1; return s; }
}
const strA = (b, o) => { if (!b || o >= b.length) return ''; let q = o; while (b[q]) q++; return td.decode(b.subarray(o, q)); };
const FINE = 0xFFFFFFFF;
export const norm = p => { const o = []; for (const x of p.replace(/\\/g, '/').split('/')) { if (x === '..' && o.length && o.at(-1) !== '..') o.pop(); else if (x !== '.' && (x || !o.length)) o.push(x); } return o.join('/'); };

export class Elf {
  constructor(buf) {
    const b = this.b = new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength), d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.sez = {};
    const so = d.getUint32(32, true), n = d.getUint16(48, true), si = d.getUint16(50, true), S = [];
    for (let i = 0; i < n && so + 40 * i + 40 <= b.length; i++) { const p = so + 40 * i, u = k => d.getUint32(p + 4 * k, true); S.push({ nome: u(0), tipo: u(1), flag: u(2), ind: u(3), off: u(4), dim: u(5), link: u(6) }); }
    const dati = s => s && s.tipo !== 8 ? b.subarray(s.off, s.off + s.dim) : null, nomi = dati(S[si]);
    for (const s of S) { s.n = strA(nomi, s.nome); if (!(s.flag & 0x800)) this.sez[s.n] = dati(s); }
    this.simboli = []; this.perNome = new Map(); this.mappa = [];           // mappa: simboli $t/$d (codice o dati)
    const st = S.find(s => s.tipo === 2);
    if (st) {
      const t = dati(st), v = new DataView(t.buffer, t.byteOffset, t.byteLength), str = dati(S[st.link]);
      for (let p = 0; p < t.length; p += 16) {
        const nome = strA(str, v.getUint32(p, true)), ind = v.getUint32(p + 4, true), dim = v.getUint32(p + 8, true), tipo = v.getUint8(p + 12) & 15, sez = v.getUint16(p + 14, true);
        if (!sez) continue;
        if (nome[0] === '$') { this.mappa.push([ind, nome[1]]); continue; }
        if (!nome || tipo > 2) continue;
        const s = { nome, ind: tipo === 2 ? ind & ~1 : ind, dim, tipo }; s.ind >>>= 0;
        this.simboli.push(s); if (!this.perNome.has(nome)) this.perNome.set(nome, s);
      }
    }
    this.funz = this.simboli.filter(s => s.tipo === 2).sort((x, y) => x.ind - y.ind || y.dim - x.dim);
    this.dati = this.simboli.filter(s => s.tipo === 1).sort((x, y) => x.ind - y.ind);
    this.mappa.sort((x, y) => x[0] - y[0]);
    this.cu = []; this.righe = [];
    try { this._unita(); } catch (e) { this.errore = e.message; }
    try { this._cfi(); } catch (e) { this.fde = []; this.errore = e.message; }
  }
  simbolo(n) { const s = this.perNome.get(n); return s ? s.ind : 0; }
  // funzione (dai simboli) che contiene pc
  funzione(pc) {
    const f = this.funz; let a = 0, z = f.length;
    while (a < z) { const m = (a + z) >> 1; if (f[m].ind <= pc) a = m + 1; else z = m; }
    let s = f[a - 1]; if (!s) return null;
    while (a > 1 && f[a - 2].ind === s.ind) s = f[--a - 1];
    return pc < s.ind + (s.dim || 2) ? s : null;
  }
  // ---- .debug_info: solo le radici; il resto di una CU si legge quando serve
  _unita() {
    const info = this.sez['.debug_info']; if (!info) return;
    const L = new Let(info); this.abb = new Map();
    while (L.p < info.length) {
      const off = L.p, len = L.u32(), fine = L.p + len, ver = L.u16(); if (len === 0) break;
      let tipo = 1, asz, abo; if (ver >= 5) { tipo = L.u8(); asz = L.u8(); abo = L.u32(); } else { abo = L.u32(); asz = L.u8(); }
      if (tipo === 1 && ver >= 2 && ver <= 5) {
        const c = { off, fine, ver, asz, abo, dies: null, die0: L.p, strB: 8, addrB: 8, locB: 0, rngB: 0 };
        const r = this._die(c, new Let(info, L.p, fine)); if (r) {
          c.nome = r.a[3] || ''; c.dir = r.a[27] || ''; c.low = r.a[17] || 0; c.stmt = r.a[16]; c.ling = r.a[19];
          c.pezzi = this._pezzi(c, r); c.percorso = norm(/^([a-z]:)?[\\/]/i.test(c.nome) ? c.nome : c.dir + '/' + c.nome); this.cu.push(c);
          if (c.stmt !== undefined) this._linee(c);
        }
      }
      L.p = fine;
    }
    this.righe.sort((x, y) => x.a - y.a || (x.fine ? -1 : y.fine ? 1 : 0));
  }
  _abbrev(o) {
    let m = this.abb.get(o); if (m) return m;
    m = new Map(); const L = new Let(this.sez['.debug_abbrev'], o); let c;
    while ((c = L.uleb())) { const tag = L.uleb(), figli = L.u8(), at = []; for (;;) { const a = L.uleb(), f = L.uleb(); const v = f === 0x21 ? L.sleb() : 0; if (!a && !f) break; at.push([a, f, v]); } m.set(c, { tag, figli, at }); }
    this.abb.set(o, m); return m;
  }
  _forma(c, L, f, v) {
    switch (f) {
      case 0x01: return L.u32(); case 0x0b: return L.u8(); case 0x05: return L.u16(); case 0x06: return L.u32(); case 0x07: return L.u64();
      case 0x0d: return L.sleb(); case 0x0f: return L.uleb(); case 0x21: return v;
      case 0x08: return L.str(); case 0x0e: return strA(this.sez['.debug_str'], L.u32()); case 0x1f: return strA(this.sez['.debug_line_str'], L.u32());
      case 0x0c: return L.u8() !== 0; case 0x19: return true; case 0x17: return L.u32();
      case 0x11: return c.off + L.u8(); case 0x12: return c.off + L.u16(); case 0x13: return c.off + L.u32(); case 0x15: return c.off + L.uleb(); case 0x10: return L.u32(); case 0x20: L.u64(); return 0;
      case 0x18: case 0x09: { const n = L.uleb(), x = L.b.subarray(L.p, L.p + n); L.p += n; return x; }
      case 0x0a: { const n = L.u8(), x = L.b.subarray(L.p, L.p + n); L.p += n; return x; } case 0x03: { const n = L.u16(), x = L.b.subarray(L.p, L.p + n); L.p += n; return x; } case 0x04: { const n = L.u32(), x = L.b.subarray(L.p, L.p + n); L.p += n; return x; }
      case 0x1e: L.p += 16; return 0; case 0x22: case 0x23: return { idx: L.uleb() };
      case 0x1a: case 0x1b: L.uleb(); return ''; case 0x25: L.u8(); return ''; case 0x26: L.u16(); return '';
      case 0x16: return this._forma(c, L, L.uleb(), v);
    }
    throw new Error('dati di debug con una forma che non conosco (0x' + f.toString(16) + ')');
  }
  _die(c, L) {
    const off = L.p, k = L.uleb(); if (!k) return null;
    const ab = this._abbrev(c.abo).get(k); if (!ab) throw new Error('dati di debug rovinati');
    const a = {}, d = { off, tag: ab.tag, a, figli: ab.figli ? [] : null, cu: c };
    for (const [n, f, v] of ab.at) { const x = this._forma(c, L, f, v); a[n] = x; if (n === 18) d.hi = f === 0x01; if (n === 2) d.loc = f; }
    return d;
  }
  _leggi(c) {
    if (c.dies) return c.dies;
    c.dies = new Map(); const L = new Let(this.sez['.debug_info'], c.die0, c.fine), pila = []; c.radice = null;
    while (L.p < c.fine) {
      const d = this._die(c, L);
      if (!d) { pila.pop(); if (!pila.length) break; continue; }
      c.dies.set(d.off, d); if (pila.length) { d.su = pila.at(-1); d.su.figli.push(d); } else c.radice = d;
      if (d.figli) pila.push(d); else if (!pila.length) break;
    }
    return c.dies;
  }
  die(off) { const c = this.cu.find(c => off > c.off && off < c.fine); return c ? this._leggi(c).get(off) : null; }
  attr(d, n) { for (let i = 0; d && i < 4; i++) { if (d.a[n] !== undefined) return d.a[n]; const r = d.a[0x31] ?? d.a[0x47]; d = r === undefined ? null : this.die(r); } return undefined; }
  // intervalli di indirizzi di un DIE
  _pezzi(c, d) {
    const lo = d.a[17], hi = d.a[18], r = d.a[0x55];
    if (lo !== undefined && hi !== undefined) return [[lo, d.hi ? hi : lo + hi]];
    if (r === undefined) return [];
    const out = [];
    if (c.ver >= 5) {
      const b = this.sez['.debug_rnglists']; if (!b) return []; let o = r;
      if (typeof r === 'object') { const x = new Let(b, 12 + 4 * r.idx); o = 12 + x.u32(); }
      const L = new Let(b, o); let base = c.low || 0;
      for (;;) { const k = L.u8(); if (k === 0 || k === undefined) break; if (k === 4) { const x = L.uleb(), y = L.uleb(); out.push([base + x, base + y]); } else if (k === 5) base = L.u32(); else if (k === 6) { const x = L.u32(), y = L.u32(); out.push([x, y]); } else if (k === 7) { const x = L.u32(); out.push([x, x + L.uleb()]); } else break; }
    } else { const b = this.sez['.debug_ranges']; if (!b) return []; const L = new Let(b, r); let base = c.low || 0; for (;;) { const x = L.u32(), y = L.u32(); if (!x && !y) break; if (x === FINE) base = y; else out.push([base + x, base + y]); } }
    return out.filter(x => x[0] < x[1]);
  }
  // ---- .debug_line → righe [{ a: indirizzo, f: percorso, l: riga, s: inizio di istruzione C, fine }]
  _linee(c) {
    const b = this.sez['.debug_line']; if (!b || c.stmt >= b.length) return;
    const L = new Let(b, c.stmt), len = L.u32(), fine = L.p + len, ver = L.u16(); if (ver >= 5) L.p += 2;
    const hl = L.u32(), prog = L.p + hl, minI = L.u8(); if (ver >= 4) L.u8(); const defS = L.u8(), lb = L.i8(), lr = L.u8(), ob = L.u8(), ol = [0]; for (let i = 1; i < ob; i++) ol.push(L.u8());
    const dirs = [], file = [];
    const ass = (dir, n) => norm(/^([a-z]:)?[\\/]/i.test(n) ? n : (/^([a-z]:)?[\\/]/i.test(dir || '') ? dir : c.dir + '/' + (dir || '')) + '/' + n);
    if (ver >= 5) {
      const tab = () => { const fm = [], nf = L.u8(); for (let i = 0; i < nf; i++) fm.push([L.uleb(), L.uleb()]); const n = L.uleb(), out = []; for (let i = 0; i < n; i++) { const e = {}; for (const [k, f] of fm) e[k] = this._forma(c, L, f, 0); out.push(e); } return out; };
      for (const e of tab()) dirs.push(e[1]); for (const e of tab()) file.push(ass(dirs[e[2] || 0], e[1]));
    } else { dirs.push(c.dir); while (b[L.p]) dirs.push(L.str()); L.p++; file.push(c.percorso); while (b[L.p]) { const n = L.str(), d = L.uleb(); L.uleb(); L.uleb(); file.push(ass(dirs[d], n)); } }
    L.p = prog; let a, f, l, s, seq;
    const zero = () => { a = 0; f = 1; l = 1; s = !!defS; seq = []; }, riga = fin => { const u = seq.at(-1); if (u && u.a === a && !fin) seq.pop(); seq.push({ a, f: file[f] || '', l, s: s || !!(u && u.a === a && u.s && u.l === l), fine: fin }); };
    const chiudi = () => { if (seq.length > 1 && seq[0].a >= 0x08000000 | seq[0].a >= 0x20000000) this.righe.push(...seq); };       // le funzioni tolte dal linker restano a 0
    zero();
    while (L.p < fine) {
      const o = L.u8();
      if (o >= ob) { const x = o - ob; a += Math.floor(x / lr) * minI; l += lb + x % lr; riga(false); }
      else if (o === 0) { const n = L.uleb(), q = L.p + n, e = L.u8(); if (e === 1) { riga(true); chiudi(); zero(); } else if (e === 2) a = L.u32(); L.p = q; }
      else if (o === 1) riga(false); else if (o === 2) a += L.uleb() * minI; else if (o === 3) l += L.sleb(); else if (o === 4) f = L.uleb(); else if (o === 6) s = !s; else if (o === 8) a += Math.floor((255 - ob) / lr) * minI; else if (o === 9) a += L.u16(); else for (let i = 0; i < ol[o]; i++) L.uleb();
    }
  }
  _idx(pc) { const r = this.righe; let a = 0, z = r.length; while (a < z) { const m = (a + z) >> 1; if (r[m].a <= pc) a = m + 1; else z = m; } return a - 1; }
  // riga C di un indirizzo; da/a = istruzioni macchina di quella riga attorno a pc
  riga(pc) {
    const r = this.righe; let i = this._idx(pc); if (i < 0 || r[i].fine) return null;
    let j = i, k = i; const ug = x => !x.fine && x.l === r[i].l && x.f === r[i].f;
    if (!r[i].l) { while (j > 0 && !r[j].l && !r[j - 1].fine) j--; return r[j].l ? { file: r[j].f, riga: r[j].l, da: pc, a: pc + 2, inizio: false } : null; }
    while (j > 0 && ug(r[j - 1])) j--; while (k + 1 < r.length && ug(r[k + 1])) k++;
    return { file: r[i].f, riga: r[i].l, da: r[j].a, a: k + 1 < r.length ? r[k + 1].a : r[k].a + 2, inizio: r[j].a === pc };
  }
  // primo indirizzo dopo il prologo di una funzione (dove si ferma un breakpoint messo sulla funzione)
  dopoPrologo(f) { let i = this._idx(f.ind); const r = this.righe; if (i < 0 || r[i].a !== f.ind) return f.ind; for (i++; i < r.length && !r[i].fine && r[i].a < f.ind + f.dim; i++) if (r[i].s && r[i].l) return r[i].a; return f.ind; }
  // dove mettere un breakpoint per una riga: un indirizzo per ogni funzione che la contiene
  indirizzi(file, riga) {
    const out = new Map(), r = this.righe;
    for (let i = 0; i < r.length; i++) { const x = r[i]; if (x.l !== riga || x.f !== file || x.fine || !x.s) continue; const f = this.funzione(x.a), k = f ? f.ind : 0; if (!out.has(k)) out.set(k, f && x.a === f.ind ? this.dopoPrologo(f) : x.a); }
    return [...out.values()];
  }
  righeDi(file) { const s = new Set(); for (const x of this.righe) if (x.f === file && x.s && !x.fine && x.l) s.add(x.l); return [...s].sort((a, b) => a - b); }
  file() { return this._file ||= [...new Set(this.righe.map(x => x.f))].filter(Boolean); }

  // ---- funzioni e variabili
  cuDi(pc) { return this.cu.find(c => c.pezzi.some(p => pc >= p[0] && pc < p[1])); }
  sotto(pc) {                                                     // DIE della funzione che contiene pc
    const c = this.cuDi(pc); if (!c) return null; this._leggi(c);
    return c.radice.figli.find(d => d.tag === 0x2e && this._pezzi(c, d).some(p => pc >= p[0] && pc < p[1])) || null;
  }
  locali(pc) {
    const f = this.sotto(pc); if (!f) return []; const out = [];
    const giro = d => { for (const x of d.figli || []) { if (x.tag === 0x05 || x.tag === 0x34) { const n = this.attr(x, 3); if (n && !x.a[0x3c]) out.push({ nome: n, die: x, f, par: x.tag === 5, riga: this.attr(x, 0x3b) || 0 }); } else if ((x.tag === 0x0b || x.tag === 0x1d) && this._pezzi(x.cu, x).some(p => pc >= p[0] && pc < p[1])) giro(x); } };
    giro(f); return out;
  }
  globali(vuole = () => true) {
    const out = [], visti = new Set();
    for (const c of this.cu) { if (!vuole(c)) continue; this._leggi(c);
      for (const d of c.radice.figli) if (d.tag === 0x34 && d.a[2] instanceof Uint8Array && d.a[2][0] === 3) { const n = this.attr(d, 3), ind = new Let(d.a[2], 1).u32(); if (n && ind >= 0x08000000 && !visti.has(n + ind)) { visti.add(n + ind); out.push({ nome: n, die: d, ind, cu: c }); } } }
    return out;
  }
  // dove sta una variabile: { ind } in memoria, { reg } in un registro, { val } calcolata, o null (tolta dall'ottimizzatore)
  posizione(v, ctx) {
    const d = v.die; let e = this.attr(d, 2); const k = this.attr(d, 0x1c);
    if (e === undefined) return k !== undefined ? { val: k } : null;
    if (!(e instanceof Uint8Array)) e = this._lista(d.cu, e, ctx.pc);
    return e && e.length ? this._espr(e, ctx, v.f) : null;
  }
  _lista(c, o, pc) {
    if (c.ver >= 5) {
      const b = this.sez['.debug_loclists']; if (!b) return null; if (typeof o === 'object') { const x = new Let(b, 12 + 4 * o.idx); o = 12 + x.u32(); }
      const L = new Let(b, o); let base = c.low || 0;
      for (;;) { const k = L.u8(); let x, y; if (k === 0 || k === undefined) return null; if (k === 4) { x = base + L.uleb(); y = base + L.uleb(); } else if (k === 5) { x = y = FINE; } else if (k === 6) { base = L.u32(); continue; } else if (k === 7) { x = L.u32(); y = L.u32(); } else if (k === 8) { x = L.u32(); y = x + L.uleb(); } else if (k === 9) { L.uleb(); L.uleb(); continue; } else return null;
        const n = L.uleb(), e = b.subarray(L.p, L.p + n); L.p += n; if (pc >= x && pc < y) return e; }
    }
    const b = this.sez['.debug_loc']; if (!b) return null; const L = new Let(b, o); let base = c.low || 0;
    for (;;) { const x = L.u32(), y = L.u32(); if (!x && !y) return null; if (x === FINE) { base = y; continue; } const n = L.u16(), e = b.subarray(L.p, L.p + n); L.p += n; if (pc >= base + x && pc < base + y) return e; }
  }
  _espr(e, ctx, f) {
    const L = new Let(e), P = []; let reg = -1, val = false;
    while (L.p < e.length) {
      const o = L.u8();
      if (o === 0x03) P.push(L.u32()); else if (o >= 0x30 && o <= 0x4f) P.push(o - 0x30); else if (o === 0x08) P.push(L.u8()); else if (o === 0x09) P.push(L.i8()); else if (o === 0x0a) P.push(L.u16()); else if (o === 0x0b) P.push(L.u16() << 16 >> 16); else if (o === 0x0c) P.push(L.u32()); else if (o === 0x0d) P.push(L.u32() | 0); else if (o === 0x10) P.push(L.uleb()); else if (o === 0x11) P.push(L.sleb());
      else if (o >= 0x50 && o <= 0x6f) reg = o - 0x50; else if (o === 0x90) reg = L.uleb();
      else if (o >= 0x70 && o <= 0x8f) { const r = o - 0x70, k = L.sleb(); if (ctx.r[r] === undefined) return null; P.push(ctx.r[r] + k >>> 0); }
      else if (o === 0x91) { const k = L.sleb(), fb = f && f.a[0x40]; if (!(fb instanceof Uint8Array)) return null; const b = fb[0] === 0x9c ? { ind: ctx.cfa } : this._espr(fb, ctx, null), x = b && (b.ind ?? ctx.r[b.reg]); if (x === undefined) return null; P.push(x + k >>> 0); }
      else if (o === 0x9c) P.push(ctx.cfa); else if (o === 0x23) P.push(P.pop() + L.uleb() >>> 0); else if (o === 0x22) P.push(P.pop() + P.pop() >>> 0); else if (o === 0x1c) { const y = P.pop(); P.push(P.pop() - y >>> 0); } else if (o === 0x1e) P.push(Math.imul(P.pop(), P.pop()) >>> 0); else if (o === 0x1a) P.push((P.pop() & P.pop()) >>> 0); else if (o === 0x24) { const y = P.pop(); P.push(P.pop() << y >>> 0); } else if (o === 0x25) { const y = P.pop(); P.push(P.pop() >>> y); } else if (o === 0x1f) P.push(-P.pop() >>> 0); else if (o === 0x20) P.push(~P.pop() >>> 0);
      else if (o === 0x9f) val = true; else return null;                                              // pezzi, entry_value…: non ricostruibile
    }
    if (reg >= 0) return { reg };
    return P.length ? val ? { val: P.at(-1) } : { ind: P.at(-1) >>> 0 } : null;
  }
  // ---- tipi: { t: lettera di debug.js, dim, elem, tn, campi, enum }
  tipo(d0) {
    const r = d0 && this.attr(d0, 0x49); if (r === undefined) return { t: 'u', dim: 0, elem: 0, tn: '' };
    this._tipi ||= new Map(); let x = this._tipi.get(r); if (!x) { x = this._tipo(r, ''); this._tipi.set(r, x); } return x;
  }
  _tipo(off, nome) {
    const d = this.die(off); if (!d) return { t: 'u', dim: 0, elem: 0, tn: '' };
    const n = d.a[3] || '', dim = d.a[11] || 0;
    switch (d.tag) {
      case 0x16: { const g = d.a[0x49]; return g === undefined ? { t: 'u', dim: 0, elem: 0, tn: '' } : { ...this._tipo(g, nome || n), alias: n }; }
      case 0x26: case 0x35: case 0x37: case 0x47: { const g = d.a[0x49]; return g === undefined ? { t: 'u', dim: 0, elem: 0, tn: '' } : this._tipo(g, nome); }
      case 0x24: { const e = d.a[0x3e]; return { t: e === 4 ? (dim === 4 ? 'f' : 'd') : e === 2 ? 'b' : n === 'char' ? 'c' : e === 5 || e === 6 ? 'i' : 'u', dim, elem: 0, tn: '', base: n }; }
      case 0x0f: { let g = d.a[0x49], q = g === undefined ? null : this.die(g), al = ''; while (q && [0x16, 0x26, 0x35].includes(q.tag)) { if (q.tag === 0x16 && !al) al = q.a[3]; q = q.a[0x49] === undefined ? null : this.die(q.a[0x49]); } return { t: 'p', dim: 4, elem: 0, tn: q && (q.tag === 0x13 || q.tag === 0x17) ? this._nomeS(q, al) : '', punta: g }; }
      case 0x13: case 0x17: return { t: 's', dim, elem: 0, tn: this._nomeS(d, nome) };
      case 0x04: { const tn = (n || nome || 'enum_' + off.toString(16)).replace(/\s/g, '_'), v = {}; let neg = false; for (const x of d.figli || []) if (x.tag === 0x28) { let k = x.a[0x1c]; if (k > 0x7fffffff && dim === 4) k |= 0; if (k < 0) neg = true; v[k] = x.a[3]; } (this.enumi ||= new Map()).set(tn, v); return { t: neg ? 'i' : 'u', dim, elem: 0, tn }; }
      case 0x01: { const e = this._tipo(d.a[0x49], ''); let k = 1; for (const x of d.figli || []) if (x.tag === 0x21) k *= x.a[0x37] !== undefined ? x.a[0x37] : x.a[0x2f] !== undefined ? x.a[0x2f] + 1 : 0; return { t: e.t, dim: e.dim * k, elem: e.elem || e.dim, tn: e.tn, base: e.base }; }
      case 0x15: return { t: 'u', dim: 0, elem: 0, tn: '' };
    }
    return { t: 'u', dim, elem: 0, tn: '' };
  }
  _nomeS(d, alias) { this.strutture ||= new Map(); const n = (alias || d.a[3] || 'struct_' + d.off.toString(16)).replace(/\s/g, '_'); const g = this.strutture.get(n); if (!g || (!g.figli && d.figli)) this.strutture.set(n, d); return n; }
  // registra una struttura cercandola per nome (GPIO_TypeDef, TIM_TypeDef… delle periferiche)
  struttura(n) { if (this.strutture && this.strutture.has(n)) return true; for (const c of this.cu) { this._leggi(c); for (const d of c.radice.figli) if ((d.tag === 0x16 || d.tag === 0x13) && d.a[3] === n && this.tipo(d.tag === 0x16 ? d : { a: { 0x49: d.off } }).t === 's') return this.strutture.has(n) || (this._nomeS(this.die(d.a[0x49]), n), true); } return false; }
  campi(tn) {
    const d = this.strutture && this.strutture.get(tn); if (!d || !d.figli) return []; const out = [];
    const giro = (d, base) => { for (const m of d.figli) { if (m.tag !== 0x0d) continue; const o = base + (typeof m.a[0x38] === 'number' ? m.a[0x38] : 0), n = m.a[3]; if (m.a[0x0d] !== undefined) continue; if (!n) { const s = this.die(m.a[0x49]); if (s && s.figli) giro(s, o); continue; } out.push({ nome: n, off: o, ...this.tipo(m) }); } };
    giro(d, 0); return out;
  }
  // ---- .debug_frame: come risalire da una funzione a chi l'ha chiamata
  _cfi() {
    this.fde = []; const b = this.sez['.debug_frame']; if (!b) return; const cie = new Map(), L = new Let(b);
    while (L.p < b.length) {
      const o = L.p, len = L.u32(), fine = L.p + len; if (!len) break; const id = L.u32();
      if (id === FINE) { const v = L.u8(), aug = L.str(); if (v >= 4) L.p += 2; const ca = L.uleb(), da = L.sleb(), ra = v === 1 ? L.u8() : L.uleb(); if (aug === '') cie.set(o, { ca, da, ra, ini: b.subarray(L.p, fine) }); }
      else { const c = cie.get(id), a = L.u32(), n = L.u32(); if (c && a) this.fde.push({ a, n, c, p: b.subarray(L.p, fine) }); }
      L.p = fine;
    }
    this.fde.sort((x, y) => x.a - y.a);
  }
  // regs: array r0..r15 (r[15] = pc); leggi(ind) → parola a 32 bit. Ritorna { cfa, r: registri del chiamante } o null
  risali(r, leggi, prima = false) {
    const pc = prima ? r[15] : r[15] - 1, f = this.fde; let a = 0, z = f.length;
    while (a < z) { const m = (a + z) >> 1; if (f[m].a <= pc) a = m + 1; else z = m; }
    const F = f[a - 1];
    if (!F || pc >= F.a + F.n) return prima && r[14] !== undefined ? { cfa: r[13], r: Object.assign([...r], { 15: (r[14] & ~1) >>> 0 }), lr: r[14] } : null;   // assembly senza dati: LR è ancora buono solo in cima
    let S = { reg: 13, off: 0, m: new Map() }, ini = null; const pila = [];
    const corri = (p, cerca) => { const L = new Let(p); let loc = F.a;
      while (L.p < p.length) { const o = L.u8(), t = o >> 6, k = o & 63;
        if (t === 1) { loc += k * F.c.ca; if (cerca && loc > pc) return; } else if (t === 2) S.m.set(k, L.uleb() * F.c.da); else if (t === 3) { if (ini.m.has(k)) S.m.set(k, ini.m.get(k)); else S.m.delete(k); }
        else if (o === 0) ; else if (o === 0x02) { loc += L.u8() * F.c.ca; if (cerca && loc > pc) return; } else if (o === 0x03) { loc += L.u16() * F.c.ca; if (cerca && loc > pc) return; } else if (o === 0x04) { loc += L.u32() * F.c.ca; if (cerca && loc > pc) return; } else if (o === 0x01) { loc = L.u32(); if (cerca && loc > pc) return; }
        else if (o === 0x05) { const x = L.uleb(); S.m.set(x, L.uleb() * F.c.da); } else if (o === 0x11) { const x = L.uleb(); S.m.set(x, L.sleb() * F.c.da); } else if (o === 0x06) { const x = L.uleb(); if (ini.m.has(x)) S.m.set(x, ini.m.get(x)); else S.m.delete(x); } else if (o === 0x07 || o === 0x08) S.m.delete(L.uleb()); else if (o === 0x09) { S.m.set(L.uleb(), { r: L.uleb() }); }
        else if (o === 0x0a) pila.push({ reg: S.reg, off: S.off, m: new Map(S.m) }); else if (o === 0x0b) S = pila.pop() || S; else if (o === 0x0c) { S.reg = L.uleb(); S.off = L.uleb(); } else if (o === 0x0d) S.reg = L.uleb(); else if (o === 0x0e) S.off = L.uleb(); else if (o === 0x12) { S.reg = L.uleb(); S.off = L.sleb() * F.c.da; } else if (o === 0x13) S.off = L.sleb() * F.c.da; else return; } };
    corri(F.c.ini, false); ini = { m: new Map(S.m) }; corri(F.p, true);
    if (r[S.reg] === undefined) return null;
    const cfa = r[S.reg] + S.off >>> 0, su = [...r]; for (let i = 0; i < 4; i++) su[i] = undefined; su[12] = undefined;
    for (const [k, o] of S.m) if (k < 16) su[k] = typeof o === 'object' ? r[o.r] : leggi(cfa + o >>> 0);
    const lr = S.m.has(14) ? su[14] : prima ? r[14] : undefined; su[13] = cfa; if (lr === undefined) return { cfa, r: null, lr };
    su[15] = (lr & ~1) >>> 0; su[14] = undefined; return { cfa, r: su, lr };
  }
}
