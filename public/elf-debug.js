// elf-debug.js — debug della modalità «.elf», senza DOM (gira nella pagina, in Node e nel server GDB dell'app).
// Motore    comandi al simulatore (righe «A …» di sim/emu.c) e risposte («a …»): ferma, riprendi, passo, breakpoint,
//           watchpoint, registri, memoria.
// DebugElf  sopra Motore e dwarf.js: parla con debug.js lo stesso linguaggio della modalità .c (comandi B e Z, righe Y),
//           così breakpoint sulle righe, passo, stack e variabili sono gli stessi nelle due modalità.
import { Elf } from './dwarf.js?v=20261222-0805';
export { Elf };
const h = n => (n >>> 0).toString(16);
const byte = x => Uint8Array.from(x.match(/../g) || [], v => v === 'xx' ? 0 : parseInt(v, 16));
export const esa = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

export class Motore {
  constructor(manda) { this.manda = manda; this.attese = new Map(); this.k = 1; this.fermo = null; this.onFerma = () => {}; this.onVia = () => {}; }
  // una riga dal simulatore; true se era per noi
  riga(l) {
    if (!l.startsWith('a ')) return false;
    const p = l.split(' ');
    if (p[1] === 's') { this.fermo = { perche: p[2], pc: parseInt(p[3], 16), ind: parseInt(p[4], 16) }; this.onFerma(this.fermo); }
    else if (p[1] === 'c') { this.fermo = null; this.onVia(); }
    else if (p[1] === 'r') this._dai('r', Array.from({ length: 53 }, (_, i) => parseInt(p[2].substr(i * 8, 8), 16) >>> 0));
    else if (p[1] === 'm') this._dai('m' + parseInt(p[2], 16), p[4] || '');
    else if (p[1] === 'k') this._dai('k' + parseInt(p[2], 16), true);
    return true;
  }
  _dai(k, v) { const a = this.attese.get(k); if (a) { this.attese.delete(k); for (const f of a) f(v); } }
  _chiedi(k, l) { return new Promise(r => { const a = this.attese.get(k); if (a) { a.push(r); return; } this.attese.set(k, [r]); this.manda([l]); }); }
  registri() { return this._chiedi('r', 'A r'); }
  scriviRegistro(n, v) { this.manda([`A R ${h(n)} ${h(v)}`]); }
  // memoria: stringa esadecimale, «xx» dove non c'è niente
  async leggiHex(ind, n) { const p = []; for (let i = 0; i < n; i += 2000) { const k = this.k++ & 0xFFFFFF; p.push(this._chiedi('m' + k, `A m ${h(k)} ${h(ind + i)} ${h(Math.min(2000, n - i))}`)); } return (await Promise.all(p)).join(''); }
  async leggi(ind, n) { return byte(await this.leggiHex(ind, n)); }
  scrivi(ind, b) { const r = []; for (let i = 0; i < b.length; i += 1024) r.push(`A M ${h(ind + i)} ${esa(b.slice(i, i + 1024))}`); this.manda(r); }
  pronto() { const k = this.k++ & 0xFFFFFF; return this._chiedi('k' + k, 'A k ' + h(k)); }        // tutto ciò che ho mandato prima è stato eseguito
  ferma() { this.manda(['A h']); }
  continua() { this.manda(['A c']); }
  passo(da, a, sopra) { this.fermo = null; this.manda([`A s ${h(da)} ${h(a)} ${sopra ? 1 : 0}`]); }
  corriA(pc, sp) { this.fermo = null; this.manda([`A u ${h(pc)} ${h(sp)}`]); }
  bp(pc) { this.manda(['A b ' + h(pc)]); }
  togliBp(pc) { this.manda(['A B ' + (pc === undefined ? '*' : h(pc))]); }
  wp(ind, n, tipo) { this.manda([`A w ${h(ind)} ${h(n)} ${tipo}`]); }
  togliWp(ind) { this.manda(['A W ' + (ind === undefined ? '*' : h(ind))]); }
  reset(fermo) { this.manda(['A z ' + (fermo ? 1 : 0)]); }
}

// periferiche da osservare come variabili (GPIOA->ODR…), come nella modalità .c
const PERIF = [['GPIOA', 0x40020000, 'GPIO_TypeDef'], ['GPIOB', 0x40020400, 'GPIO_TypeDef'], ['GPIOC', 0x40020800, 'GPIO_TypeDef'], ['TIM1', 0x40010000, 'TIM_TypeDef'], ['TIM2', 0x40000000, 'TIM_TypeDef'], ['TIM3', 0x40000400, 'TIM_TypeDef'], ['TIM4', 0x40000800, 'TIM_TypeDef'], ['TIM5', 0x40000C00, 'TIM_TypeDef'], ['USART1', 0x40011000, 'USART_TypeDef'], ['USART2', 0x40004400, 'USART_TypeDef'], ['ADC1', 0x40012000, 'ADC_TypeDef'], ['I2C1', 0x40005400, 'I2C_TypeDef'], ['SPI1', 0x40013000, 'SPI_TypeDef'], ['RCC', 0x40023800, 'RCC_TypeDef'], ['EXTI', 0x40013C00, 'EXTI_TypeDef'], ['SysTick', 0xE000E010, 'SysTick_Type']];

export class DebugElf {
  // rels: percorsi dei sorgenti del progetto («Core/Src/main.c»); fuori: riceve le righe «Y …» per debug.js
  constructor(elf, motore, rels, fuori) {
    Object.assign(this, { elf, m: motore, fuori });
    this.file = []; this.relDi = new Map();
    for (const f of elf.file()) { const r = this._rel(f, rels); if (r) { this.relDi.set(f, this.file.length); this.file.push({ rel: r, nome: f, righe: elf.righeDi(f) }); } }
    this.temp = [];                       // breakpoint della pagina: { pc, id, volte, fatte }
    this.bpMessi = []; this.primo = true; this.tipiDati = new Set(); this.giro = 0;
    motore.onFerma = f => this._ferma(f).catch(e => { this.fuori([`Y stop 0 pausa 0`, 'Y fine']); console.error(e); });
    motore.onVia = () => this._via();
  }
  _rel(f, rels) { let b = ''; for (const r of rels) if ((f === r || f.endsWith('/' + r)) && r.length > b.length) b = r; return b; }
  mappa() { return { file: this.file.map(f => ({ rel: f.rel, righe: f.righe, funzioni: [], globali: [] })) }; }
  // avvio: breakpoint sulla prima riga di main
  inizia() { this.m.manda(['A x 0']); const f = this.elf.perNome.get('main'); this.pcMain = f ? this.elf.dopoPrologo(f) : 0; if (this.pcMain) this.m.bp(this.pcMain); else this.m.ferma(); this._metti(); }
  riparti() { this.primo = true; this._metti(); }                  // reset dal debug: ci si ferma di nuovo in main
  id(pc) { const r = this.elf.riga(pc); if (!r) return 0; const i = this.relDi.get(r.file); return i === undefined ? 0 : (i + 1) * 100000 + r.riga; }
  // comandi di debug.js: true se gestiti
  comando(l) {
    if (l[0] === 'B') {
      const vecchi = this.temp; this.temp = [];
      for (const x of l.slice(1).trim().split(/\s+/).filter(Boolean)) { const [id, v] = x.split('*').map(Number), f = this.file[Math.floor(id / 100000) - 1]; if (!f) continue; for (const pc of this.elf.indirizzi(f.nome, id % 100000)) { const g = vecchi.find(y => y.pc === pc && y.volte === (v || 1)); this.temp.push(g || { pc, volte: v || 1, fatte: 0 }); } }
      this._metti(); return true;
    }
    if (l[0] !== 'Z') return false;
    const c = l[2];
    if (c === 'p') { this.m.ferma(); return true; }
    if (c === 'w') { const [, , ind, x] = l.split(' '); this.m.scrivi(+ind, byte(x)); if (this.m.fermo) this._racconta(this.m.fermo); return true; }
    if (!this.m.fermo && !this.stato) return true;
    this._comando(c).catch(e => console.error(e)); return true;
  }
  _metti() {
    const vuoi = new Set(this.temp.map(t => t.pc)); if (this.primo && this.pcMain) vuoi.add(this.pcMain);
    for (const p of this.bpMessi) if (!vuoi.has(p)) this.m.togliBp(p);
    for (const p of vuoi) this.m.bp(p); this.bpMessi = [...vuoi];
  }
  async _comando(c) {
    const st = this.stato; this.caccia = null;
    if (!st || c === 'c') { this.m.continua(); return; }
    if (c === 'i') { this._via(); this.m.passo(0, 0, false); return; }        // una istruzione macchina
    const su = st.frames[1];
    if (c === 'o') { if (!su || st.frames[0].exc) { this.m.continua(); return; } this._via(); this.m.corriA(su.pc, st.frames[0].cfa); return; }
    // n / s: tutte le istruzioni di questa riga
    const r = this.elf.riga(st.pc); this.caccia = { entra: c === 's', f: this.elf.funzione(st.pc), cfa: st.frames[0].cfa, giri: 0 };
    this._via(); if (r) this.m.passo(r.da, r.a, c === 'n'); else this._esci(st.r, su, st.frames[0].cfa);
  }
  _esci(r, su, cfa) { if (su) this.m.corriA(su.pc, cfa); else this.m.passo(r[15], r[15] + 2, true); }
  _via() { if (this.stato !== null) { this.stato = null; this.fuori(['Y via']); } }
  async _ferma(f) {
    this.primo = this.primo && f.pc !== this.pcMain; if (!this.primo && this.pcMain && !this.temp.some(t => t.pc === this.pcMain) && this.bpMessi.includes(this.pcMain)) this._metti();
    if (f.perche === 'bp') { const t = this.temp.find(t => t.pc === f.pc); if (t && ++t.fatte < t.volte) { this.m.continua(); return; } this.caccia = null; }
    else if (f.perche === 'passo' && this.caccia) {
      const c = this.caccia, r = this.elf.riga(f.pc), fn = this.elf.funzione(f.pc);
      if (c.giri++ < 200) {
        const mio = r && this.relDi.has(r.file);
        if (fn && f.pc === fn.ind) {                              // entrato in una funzione
          if (c.entra && mio) { const d = this.elf.dopoPrologo(fn); if (d !== f.pc) { this.m.corriA(d, 0); return; } }
          else { const g = await this.m.registri(); this.m.corriA((g[14] & ~1) >>> 0, g[13]); return; }
        } else if (!mio && fn !== c.f) { const g = await this.m.registri(), s = await this._stack(g); if (s.length > 1 && !s[0].exc) { this.m.corriA(s[1].pc, s[0].cfa); return; } }
        else if (r && !r.inizio) { this.m.passo(r.da, r.a, !c.entra); return; }     // a metà di una riga (si è tornati da una funzione): si finisce la riga
      }
    }
    this.caccia = null;
    await this._racconta(f);
  }
  async _stack(r) {
    const base = r[13] & ~3, n = Math.min(4000, Math.max(0, 0x20020000 - base)), mem = n > 0 && base >= 0x20000000 ? await this.m.leggi(base, n) : new Uint8Array(0), v = new DataView(mem.buffer);
    const leggi = a => a >= base && a + 4 <= base + mem.length ? v.getUint32(a - base, true) : undefined, out = [];
    let g = r.slice(0, 16), prima = true;
    for (let k = 0; k < 32 && g; k++) {
      const pc = g[15], s = this.elf.funzione(prima ? pc : pc - 1), u = this.elf.risali(g, leggi, prima), fr = { pc, r: g, prima, nome: s ? s.nome : '0x' + h(pc), cfa: u ? u.cfa : g[13], id: this.id(prima ? pc : pc - 1) }; out.push(fr);
      if (!u || (s && (s.nome === 'main' || s.nome === 'Reset_Handler'))) break;
      if (u.lr !== undefined && u.lr >= 0xFFFFFFE0) {                                     // chiamata da un interrupt: il resto l'ha salvato la CPU
        fr.exc = true; const sp = u.cfa, ps = u.lr & 4 ? r[18] : sp, fp = !(u.lr & 16), x = i => leggi(ps + 4 * i); if (x(6) === undefined) break;
        g = [...(u.r || g)]; for (let i = 0; i < 4; i++) g[i] = x(i); g[12] = x(4); g[14] = x(5); g[15] = (x(6) & ~1) >>> 0; g[13] = ps + (fp ? 104 : 32) + (x(7) & 0x200 ? 4 : 0); prima = true; continue;
      }
      g = u.r; prima = false; if (!g || !g[15] || !this.elf.funzione(g[15] - 1)) break;
    }
    return out;
  }
  async _racconta(f) {
    const giro = ++this.giro, r = await this.m.registri(), st = await this._stack(r); if (giro !== this.giro) return;
    this.regs = r; const out = [], vuoi = [];
    const nomeOk = x => x.replace(/\s/g, '_');
    const aggiungi = (dove, fi, v, ctx) => { const t = this.elf.tipo(v.die), p = v.ind !== undefined ? { ind: v.ind } : this.elf.posizione(v, ctx); if (!t.dim || !p) return; vuoi.push({ dove, fi, nome: nomeOk(v.nome), t, p, ctx }); };
    st.forEach((s, i) => { if (!s.id || i > 11) return; const pc = s.prima ? s.pc : s.pc - 1, ctx = { pc, cfa: s.cfa, r: s.r }, riga = s.id % 100000; for (const v of this.elf.locali(pc)) if (v.par || v.riga < riga) aggiungi('l', st.length - 1 - i, v, ctx); });
    this.glob ||= this.elf.globali(c => this.relDi.has(c.percorso) && !/\/(syscalls|sysmem|system_stm32f4xx)\.c$/.test(c.percorso));
    for (const g of this.glob) aggiungi('g', 0, g, null);
    this.perif ||= PERIF.filter(p => this.elf.struttura(p[2])).map(([nome, ind, tn]) => { const c = this.elf.campi(tn), u = c.at(-1); return { nome, ind, tn, dim: Math.min(u.off + u.dim, 256) }; });
    const leggi = (ind, n) => this.m.leggiHex(ind, Math.min(n, 256));
    // un puntatore a una struttura della RAM che non è una variabile (es. &htim3 passato a una funzione della HAL) si vede lo stesso: la legge la pagina tra le globali
    const val = await Promise.all([...vuoi.map(v => { if (v.p.ind !== undefined) return leggi(v.p.ind, v.t.dim); let x = v.p.val; if (v.p.reg !== undefined) x = v.p.reg < 16 ? v.ctx.r[v.p.reg] : v.p.reg >= 64 && v.p.reg < 96 && v.ctx.r === st[0].r ? r[21 + v.p.reg - 64] : undefined; if (x === undefined) return null; const b = new Uint8Array(8); new DataView(b.buffer).setInt32(0, x, true); if (typeof x === 'number' && x < 0) b.fill(255, 4); return esa(b.subarray(0, Math.min(8, v.t.dim))); }), ...this.perif.map(p => leggi(p.ind, p.dim))]);
    if (giro !== this.giro) return;
    const tipi = new Set(); const usa = tn => { if (!tn || tipi.has(tn) || this.tipiDati.has(tn)) return; tipi.add(tn); if (this.elf.strutture && this.elf.strutture.has(tn)) for (const c of this.elf.campi(tn)) usa(c.tn); };
    for (const v of vuoi) usa(v.t.tn); for (const p of this.perif) usa(p.tn);
    for (const tn of tipi) { this.tipiDati.add(tn); if (this.elf.strutture && this.elf.strutture.has(tn)) for (const c of this.elf.campi(tn)) out.push(`Y t ${tn} ${nomeOk(c.nome)} ${c.off} ${c.dim} ${c.t} ${c.elem} ${c.tn || '-'}`); const e = this.elf.enumi && this.elf.enumi.get(tn); if (e) for (const [k, n] of Object.entries(e)) out.push(`Y n ${tn} ${n} ${k}`); }
    const N = st.length; this.stato = { pc: r[15], r, frames: st, fermo: f };
    out.push(`Y stop ${st[0].id} ${f.perche} ${N}`); st.forEach((s, i) => out.push(`Y f ${N - 1 - i} ${nomeOk(s.nome)} ${s.id}`));
    vuoi.forEach((v, i) => { if (val[i] && !val[i].includes('x')) out.push(`Y v ${v.dove} ${v.fi} ${v.nome} ${v.t.t} ${v.t.elem} ${v.t.dim} ${v.p.ind || 0} ${v.t.tn || '-'} ${val[i]}`); });
    this.perif.forEach((p, i) => out.push(`Y v r 0 ${p.nome} s 0 ${p.dim} ${p.ind} ${p.tn} ${val[vuoi.length + i].replace(/x/g, '0')}`));
    out.push('Y fine'); this.fuori(out);
  }
}
// @0800abcd@ nei messaggi del simulatore → «HAL_Delay(), stm32f4xx_hal.c:410»
export function traduci(testo, elf) { return testo.replace(/@([0-9a-f]{8})@/g, (_, x) => { const pc = parseInt(x, 16), f = elf && elf.funzione(pc), r = elf && elf.riga(pc); return f || r ? [f && f.nome + '()', r && r.file.split('/').pop() + ':' + r.riga].filter(Boolean).join(', ') : '0x' + x; }); }
