// gdb-server.js — protocollo remoto di GDB (il «GDB Hardware Debugging» di CubeIDE) sopra Motore (elf-debug.js).
// Scritto dalla documentazione di GDB, appendice «GDB Remote Serial Protocol». Non sa niente di reti: riceve byte e ne manda.
// Nell'app (app/) il guscio apre la porta su 127.0.0.1 e gira qui i byte; in Node lo prova strumenti/prova-gdb.mjs.
//   const g = new ServerGdb(motore, { invia: Uint8Array => …, resetta: async fermo => …, cambia: () => … (fermo o ripartito) });  g.dati(Uint8Array)  g.chiudi()
import { esa } from './elf-debug.js?v=20261222-0805';
const te = new TextEncoder(), td = new TextDecoder('latin1');
const daHex = x => Uint8Array.from(x.match(/../g) || [], v => parseInt(v, 16));
const le = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return esa(b); };
const numLe = x => { const b = new Uint8Array(4); b.set(daHex(x).subarray(0, 4)); return new DataView(b.buffer).getUint32(0, true); };
// registri nell'ordine di target.xml: numero di GDB → indice in Motore.registri() (0–15 R, 16 xPSR, 17 MSP, 18 PSP, 19 PRIMASK|BASEPRI|FAULTMASK|CONTROL, 20 FPSCR, 21… S0–S31)
const REG = [...Array(17).keys()].map(i => ({ n: 32, i })); for (let d = 0; d < 16; d++) REG.push({ n: 64, i: 21 + 2 * d }); REG.push({ n: 32, i: 20 }, { n: 32, i: 17 }, { n: 32, i: 18 }, { n: 8, i: 19, s: 24 }, { n: 8, i: 19, s: 16 }, { n: 8, i: 19, s: 8 }, { n: 8, i: 19, s: 0 });
const XML = `<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd"><target version="1.0"><architecture>arm</architecture><feature name="org.gnu.gdb.arm.m-profile">${[...Array(13).keys()].map(i => `<reg name="r${i}" bitsize="32" regnum="${i}"/>`).join('')}<reg name="sp" bitsize="32" type="data_ptr"/><reg name="lr" bitsize="32"/><reg name="pc" bitsize="32" type="code_ptr"/><reg name="xpsr" bitsize="32"/></feature><feature name="org.gnu.gdb.arm.vfp">${[...Array(16).keys()].map(i => `<reg name="d${i}" bitsize="64" type="ieee_double"/>`).join('')}<reg name="fpscr" bitsize="32"/></feature><feature name="org.gnu.gdb.arm.m-system"><reg name="msp" bitsize="32" type="data_ptr"/><reg name="psp" bitsize="32" type="data_ptr"/><reg name="primask" bitsize="8"/><reg name="basepri" bitsize="8"/><reg name="faultmask" bitsize="8"/><reg name="control" bitsize="8"/></feature></target>`;
const MAPPA = `<?xml version="1.0"?><!DOCTYPE memory-map PUBLIC "+//IDN gnu.org//DTD GDB Memory Map V1.0//EN" "http://sourceware.org/gdb/gdb-memory-map.dtd"><memory-map><memory type="flash" start="0x08000000" length="0x80000"><property name="blocksize">0x4000</property></memory><memory type="rom" start="0x0" length="0x80000"/><memory type="rom" start="0x1fff0000" length="0x10000"/><memory type="ram" start="0x20000000" length="0x18000"/><memory type="ram" start="0x22000000" length="0x2000000"/><memory type="ram" start="0x40000000" length="0x20000000"/><memory type="ram" start="0xe0000000" length="0x20000000"/></memory-map>`;

export class ServerGdb {
  constructor(motore, { invia, resetta, cambia = () => {} }) {
    Object.assign(this, { m: motore, invia, resetta, cambia }); this.buf = []; this.ack = true; this.fila = Promise.resolve(); this.bp = new Map(); this.wp = new Map(); this.corre = false; this.morto = false;
    this.prima = [motore.onFerma, motore.onVia];
    motore.onVia = () => {};
    motore.onFerma = f => { const a = this.aspetta; if (a) { this.aspetta = null; a(f); } if (this.corre) { this.corre = false; this._manda(this._motivo(f)); } this.cambia(); };
  }
  // ---- byte in arrivo
  dati(b) {
    for (const x of b) {
      if (this.stato === undefined) { if (x === 0x24) { this.stato = 0; this.buf = []; } else if (x === 3) this._interrompi(); else if (x === 0x2d && this.ultimo) this.invia(this.ultimo); }
      else if (this.stato === 0) { if (x === 0x23) this.stato = 1; else this.buf.push(x); }
      else if (this.stato === 1) { this.c1 = x; this.stato = 2; }
      else { this.stato = undefined; const ck = parseInt(String.fromCharCode(this.c1, x), 16), s = this.buf.reduce((a, y) => a + y & 255, 0), p = Uint8Array.from(this.buf); if (this.ack) this.invia(te.encode(ck === s ? '+' : '-')); if (ck === s) this.fila = this.fila.then(() => this._pacchetto(p)).catch(e => { console.error('gdb', e); this._manda('E01'); }); }
    }
  }
  _manda(t) {
    if (this.morto) return; const g = []; let s = 0;
    for (const c of typeof t === 'string' ? te.encode(t) : t) { if (c === 0x23 || c === 0x24 || c === 0x7d || c === 0x2a) g.push(0x7d, c ^ 0x20); else g.push(c); }
    for (const c of g) s = s + c & 255; this.ultimo = Uint8Array.from([0x24, ...g, 0x23, ...te.encode(s.toString(16).padStart(2, '0'))]); this.invia(this.ultimo);
  }
  _motivo(f) {
    if (!f) return 'S05';
    if (f.perche === 'pausa') return 'T02thread:1;';
    if (f.perche === 'bp') return `T05${this.bp.get(f.pc) === 1 ? 'hwbreak' : 'swbreak'}:;thread:1;`;
    if (f.perche === 'wp') { const w = [...this.wp.values()].find(w => f.ind >= w.ind && f.ind < w.ind + w.n); return `T05${{ 1: 'watch', 2: 'rwatch', 3: 'awatch' }[w ? w.tipo : 1]}:${f.ind.toString(16)};thread:1;`; }
    return 'T05thread:1;';
  }
  _attendiFerma() { return new Promise(r => { this.aspetta = r; }); }
  _interrompi() { this.m.ferma(); }
  async _fermo() { if (this.m.fermo) return; const a = this._attendiFerma(); this.m.ferma(); await a; }
  _via(f) { this.corre = true; f(); this.cambia(); }
  async _regs() { return this.r ||= await this.m.registri(); }
  _dammi(g, k) { const r = REG[k]; if (!r) return ''; if (r.n === 64) return le(g[r.i]) + le(g[r.i + 1]); if (r.n === 8) return (g[r.i] >>> r.s & 255).toString(16).padStart(2, '0'); return le(g[r.i]); }
  async _metti(k, x) {
    const r = REG[k]; if (!r) return; const g = await this._regs();
    if (r.n === 64) { this.m.scriviRegistro(r.i, numLe(x)); this.m.scriviRegistro(r.i + 1, numLe(x.slice(8))); } else if (r.n === 8) this.m.scriviRegistro(r.i, (g[r.i] & ~(255 << r.s) | parseInt(x.slice(0, 2), 16) << r.s) >>> 0); else this.m.scriviRegistro(r.i, numLe(x));
    this.r = null;
  }
  async _pacchetto(b) {
    const s = td.decode(b), c = s[0]; let m;
    if (!/^[mgpqQHTv]/.test(c) || /^vCont;/.test(s)) this.r = null;
    switch (c) {
      case '?': await this._fermo(); return this._manda(this._motivo(this.m.fermo));
      case 'H': case 'T': return this._manda('OK');
      case 'g': { const g = await this._regs(); return this._manda(REG.map((_, k) => this._dammi(g, k)).join('')); }
      case 'G': { let o = 1; for (let k = 0; k < REG.length && o < s.length; k++) { const n = REG[k].n / 4; await this._metti(k, s.substr(o, n)); o += n; } return this._manda('OK'); }
      case 'p': { const g = await this._regs(), x = this._dammi(g, parseInt(s.slice(1), 16)); return this._manda(x || 'E01'); }
      case 'P': { const [k, x] = s.slice(1).split('='); await this._metti(parseInt(k, 16), x); return this._manda('OK'); }
      case 'm': { const [a, n] = s.slice(1).split(',').map(x => parseInt(x, 16)); const h = await this.m.leggiHex(a, Math.min(n, 0x4000)), k = h.indexOf('x'); return this._manda(k === 0 ? 'E14' : k > 0 ? h.slice(0, k & ~1) : h); }
      case 'M': if ((m = /^M([0-9a-f]+),([0-9a-f]+):(.*)$/i.exec(s))) { this.m.scrivi(parseInt(m[1], 16), daHex(m[3])); return this._manda('OK'); } break;
      case 'X': { const k = s.indexOf(':'), [a, n] = s.slice(1, k).split(',').map(x => parseInt(x, 16)); if (n) this.m.scrivi(a, this._bin(b.subarray(k + 1))); return this._manda('OK'); }
      case 'c': case 'C': return this._via(() => this.m.continua());
      case 's': case 'S': return this._via(() => this.m.passo(0, 0, false));
      case 'Z': case 'z': {
        const [t, a, n] = s.slice(1).split(/[,;]/).map(x => parseInt(x, 16)), metti = c === 'Z';
        if (t < 2) { if (metti) { this.bp.set(a, t); this.m.bp(a); } else { this.bp.delete(a); this.m.togliBp(a); } } else if (t < 5) { const tipo = t === 2 ? 1 : t === 3 ? 2 : 3; if (metti) { if (this.wp.size >= 4) return this._manda('E28'); this.wp.set(a + ':' + t, { ind: a, n, tipo }); this.m.wp(a, n, tipo); } else { this.wp.delete(a + ':' + t); this.m.togliWp(a); } } else return this._manda('');
        await this.m.pronto(); return this._manda('OK');
      }
      case 'D': this._manda('OK'); this._sgancia(); return;
      case 'k': this._sgancia(); return;
      case 'R': await this._reset(false); return;
      case 'q': case 'Q': return this._domanda(s);
      case 'v':
        if (s === 'vCont?') return this._manda('vCont;c;C;s;S;r');
        if (s.startsWith('vCont;')) {
          const az = s.slice(6).split(';')[0]; if (az[0] === 'c' || az[0] === 'C') return this._via(() => this.m.continua());
          if (az[0] === 's' || az[0] === 'S') return this._via(() => this.m.passo(0, 0, false));
          if (az[0] === 'r') { const [a, z] = az.slice(1).split(':')[0].split(',').map(x => parseInt(x, 16)); return this._via(() => this.m.passo(a, z, false)); } return this._manda('');
        }
        if ((m = /^vFlashErase:([0-9a-f]+),([0-9a-f]+)$/i.exec(s))) { const a = parseInt(m[1], 16), n = parseInt(m[2], 16), v = new Uint8Array(1024).fill(255); if (a < 0x08000000 || a + n > 0x08080000) return this._manda('E.memtype'); for (let i = 0; i < n; i += 1024) this.m.scrivi(a + i, v.subarray(0, Math.min(1024, n - i))); await this.m.pronto(); this.flash = true; return this._manda('OK'); }
        if (s.startsWith('vFlashWrite:')) { const k = s.indexOf(':', 12), a = parseInt(s.slice(12, k), 16); if (a < 0x08000000 || a >= 0x08080000) return this._manda('E.memtype'); this.m.scrivi(a, this._bin(b.subarray(k + 1))); await this.m.pronto(); return this._manda('OK'); }
        if (s === 'vFlashDone') { await this._reset(true); return this._manda('OK'); }     // programma nuovo: si riparte dalla sua tabella dei vettori
        return this._manda('');
    }
    this._manda('');
  }
  _bin(b) { const o = []; for (let i = 0; i < b.length; i++) o.push(b[i] === 0x7d ? b[++i] ^ 0x20 : b[i]); return Uint8Array.from(o); }
  async _reset(fermo) { this.r = null; const a = fermo ? this._attendiFerma() : null; await this.resetta(fermo); if (a) await a; }
  async _domanda(s) {
    if (s.startsWith('qSupported')) return this._manda('PacketSize=4000;QStartNoAckMode+;qXfer:features:read+;qXfer:memory-map:read+;vContSupported+;swbreak+;hwbreak+');
    if (s === 'QStartNoAckMode') { this._manda('OK'); this.ack = false; return; }
    let m; if ((m = /^qXfer:(features|memory-map):read:([^:]*):([0-9a-f]+),([0-9a-f]+)$/i.exec(s))) { const x = m[1] === 'features' ? (m[2] === 'target.xml' ? XML : null) : MAPPA; if (!x) return this._manda('E00'); const o = parseInt(m[3], 16), n = parseInt(m[4], 16); return this._manda((o + n >= x.length ? 'l' : 'm') + x.slice(o, o + n)); }
    if (s === 'qAttached') return this._manda('1'); if (s === 'qC') return this._manda('QC1'); if (s === 'qfThreadInfo') return this._manda('m1'); if (s === 'qsThreadInfo') return this._manda('l'); if (s.startsWith('qThreadExtraInfo')) return this._manda(esa(te.encode('Cortex-M4 (Scheda Virtuale)'))); if (s.startsWith('qSymbol')) return this._manda('OK');
    if (s.startsWith('qRcmd,')) {
      const l = new TextDecoder().decode(daHex(s.slice(6))).trim(), dico = t => this._manda('O' + esa(te.encode(t + '\n')));
      if (/^reset(\s+(halt|init))?$/.test(l)) { const f = l !== 'reset'; if (f) await this._reset(true); else { await this._reset(true); } dico('Scheda Virtuale: reset, processore fermo'); return this._manda('OK'); }
      if (l === 'halt') { await this._fermo(); return this._manda('OK'); }
      if (l === 'help') { dico('Scheda Virtuale (emulatore del Cortex-M4). Comandi: reset, reset halt, halt'); return this._manda('OK'); }
      dico(`comando «${l}» non previsto dalla Scheda Virtuale: lo ignoro`); return this._manda('OK');
    }
    this._manda('');
  }
  _sgancia() { for (const a of this.bp.keys()) this.m.togliBp(a); for (const w of this.wp.values()) this.m.togliWp(w.ind); this.bp.clear(); this.wp.clear(); this.corre = false; this.aspetta = null; if (this.m.fermo) this.m.continua(); }
  // il collegamento si è chiuso: il programma continua
  chiudi() { if (this.morto) return; this._sgancia(); this.morto = true; [this.m.onFerma, this.m.onVia] = this.prima; }
}
