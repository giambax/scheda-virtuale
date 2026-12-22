// schema-modello.js — lo schema come disegno modificabile: nodi, fili e percorsi. Non tocca la pagina (lo usano schema.js e
// strumenti/prova-schema-modello.mjs in Node).
// Il circuito elettrico resta uno solo, quello della breadboard (netlist e solutore di circuito.js). Lo schema ne è l'altra faccia:
//   bb.schema = { <componente>: [x, y, rot], U1: [x, y, 0] }                    posizioni dei simboli
//   bb.sch = { n: { <nodo>: [x, y, segnale?] }, f: [{ id, a, b, p?, col? }] }     nodi (o simboli GND/5V/3V3) e fili
//     a, b = capi del filo: "<componente>:<piedino>", "@U:PA5" (pin della scheda), "@N:<nodo>"; p = percorso piegato a mano
// allinea(bb)    = lo schema che corrisponde alla breadboard (tiene i fili disegnati che valgono ancora, aggiunge quelli che mancano)
// riconcilia(bb) = i fili della breadboard che corrispondono allo schema (tiene quelli che valgono, toglie e aggiunge il resto)
import * as K from './circuito.js?v=20261222-0805';

// ---- il blocco U1: tutti i pin, porte A e B a sinistra, C e D a destra (un passo ogni 2 unità)
const porta = (p, no = []) => Array.from({ length: 16 }, (_, i) => `P${p}${i}`).filter(k => !no.includes(k));
export const U1_SX = ['3V3', 'GND', ...porta('A'), ...porta('B', ['PB11'])], U1_DX = ['5V', 'GND2', ...porta('C'), 'PD2', 'PH0', 'PH1'];
export const U1_W = 24;
export const segnaleU1 = f => f === 'GND2' ? 'GND' : f;
export const U1_PINS = [...U1_SX.map((f, i) => [f, -U1_W / 2 - 1, i * 2 + 1]), ...U1_DX.map((f, i) => [f, U1_W / 2 + 1, i * 2 + 1])];
export const U1_H = U1_SX.length * 2;
export const ALIM = ['GND', '5V', '3V3'];
export const ruota = (x, y, r) => [[x, y], [-y, x], [-x, -y], [y, -x]][r & 3];

// ---- piedini del simbolo: [funzione, dx, dy] a rotazione 0. forma(c) → { pins, corpo: [x0, y0, x1, y1] }
const blocco = (w, sx, dx) => ({ pins: [...sx.map((f, i) => [f, -w / 2 - 1, i * 2 + 1]), ...dx.map((f, i) => [f, w / 2 + 1, i * 2 + 1])], corpo: [-w / 2, -1, w / 2, Math.max(sx.length, dx.length) * 2], sx, dx, blocco: true });
export function forma(c) {
  const due = (a, b, h = 1) => ({ pins: [[a, -3, 0], [b, 3, 0]], corpo: [-2, -h, 2, h] });
  switch (c.type) {
    case 'res': return due('1', '2'); case 'jumper': return due('1', '2', 0); case 'cap': return due('1', '2'); case 'led': return due('A', 'K', 2); case 'diode': return due('A', 'K');
    case 'button': return due('1', '2'); case 'buzzer': return due('+', '-', 1); case 'motor': return due('1', '2', 2);
    case 'pot': return { pins: [['1', -3, 0], ['3', 3, 0], ['W', 0, -3]], corpo: [-2, -2, 2, 1] };
    case 'npn': case 'pnp': return { pins: [['B', -3, 0], ['C', 1, -3], ['E', 1, 3]], corpo: [-2, -2, 2, 2] };
    case 'gen': case 'psu': return { pins: [[c.type === 'gen' ? '+' : '+', 0, -3], [c.type === 'gen' ? 'COM' : '-', 0, 3]], corpo: [-2, -2, 2, 2] };
    case 'dmm': return { pins: [['V', -4, 0], ['COM', 4, 0], ['A', 0, 4]], corpo: [-3, -3, 3, 3] };
    case 'scope': return blocco(8, ['A', 'B', 'GND'], []);
    case 'servo': return blocco(6, ['GND', '+', 'S'], []);
    case 'encoder': return blocco(10, ['CLK', 'DT', 'SW', '+', 'GND'], []);
    case 'lcdpar': return blocco(26, ['RS', 'RW', 'E', 'D4', 'D5', 'D6', 'D7'], ['VDD', 'VSS', 'V0', 'A', 'K']);
    case 'lcd16x2': return blocco(26, ['SDA', 'SCL', '', ''].slice(0, 2), ['VCC', 'GND']);
    case 'oled': return blocco(18, ['SDA', 'SCL'], ['VCC', 'GND']);
    case 'oledspi': return blocco(18, ['D0', 'D1', 'CS', 'DC', 'RES'], ['VCC', 'GND']);
    case 'lm75': case 'mpu6050': case 'eeprom': case 'eeprom256': return blocco(10, ['SDA', 'SCL'], ['VCC', 'GND']);
    case 'hcsr04': return blocco(10, ['Trig', 'Echo'], ['VCC', 'GND']);
    case 'seg7': return blocco(10, K.SEGS, ['com']); case 'seg7x3': return blocco(16, K.SEGS, ['d1', 'd2', 'd3']);
  }
  return { pins: [], corpo: [-1, -1, 1, 1] };
}
// i display bassi hanno bisogno di più altezza dei loro piedini
const ALTEZZA = { lcd16x2: 10, oled: 12, oledspi: 12 };
export function formaPiena(c) { const f = forma(c), h = ALTEZZA[c.type]; if (h) f.corpo[3] = Math.max(h, f.corpo[3]); return f; }

// ---- terminali: riferimento → { x, y, dx, dy (verso d'uscita), sig (alimentazione) }
export function terminali(bb, pos) {
  const t = new Map(), u = pos.U1 || [0, 0, 0];
  for (const [f, dx, dy] of U1_PINS) { const s = segnaleU1(f); t.set('@U:' + f, { rif: '@U:' + f, x: u[0] + dx, y: u[1] + dy, dx: Math.sign(dx), dy: 0, id: 'U1', f, sig: ALIM.includes(s) ? s : null }); }
  for (const c of bb.comps) {
    if (K.tavola(c)) continue; const p = pos[c.id]; if (!p) continue; const { pins, corpo } = formaPiena(c);
    for (const [f, dx, dy] of pins) {
      if (c.type === 'dmm' && f === 'A' && c.opt.modo !== 'A') continue;
      const [x, y] = ruota(dx, dy, p[2]), v = dx < corpo[0] ? [-1, 0] : dx > corpo[2] ? [1, 0] : dy < corpo[1] ? [0, -1] : [0, 1], [vx, vy] = ruota(v[0], v[1], p[2]);
      t.set(c.id + ':' + f, { rif: c.id + ':' + f, x: p[0] + x, y: p[1] + y, dx: vx, dy: vy, id: c.id, f, c });
    }
  }
  return t;
}
// ingombro di un simbolo (corpo ruotato, in unità)
export function ingombro(c, p) { const q = c === 'U1' ? [-U1_W / 2, -1, U1_W / 2, U1_H] : formaPiena(c).corpo, a = ruota(q[0], q[1], p[2]), b = ruota(q[2], q[3], p[2]); return [p[0] + Math.min(a[0], b[0]), p[1] + Math.min(a[1], b[1]), p[0] + Math.max(a[0], b[0]), p[1] + Math.max(a[1], b[1])]; }

// ---- insiemi uniti (union-find)
class Insiemi {
  constructor() { this.p = new Map(); }
  trova(k) { if (!this.p.has(k)) { this.p.set(k, k); return k; } let r = k; while (this.p.get(r) !== r) r = this.p.get(r); while (this.p.get(k) !== r) { const n = this.p.get(k); this.p.set(k, r); k = n; } return r; }
  unisci(a, b) { const x = this.trova(a), y = this.trova(b); if (x !== y) this.p.set(y, x); return x; }
}
// gruppi dello schema: per ogni riferimento la sua radice
export function gruppiSchema(bb, sch, term) {
  const u = new Insiemi(); for (const s of ALIM) u.trova('~' + s);
  for (const [r, t] of term) if (t.sig) u.unisci('~' + t.sig, r); else u.trova(r);
  for (const [id, n] of Object.entries(sch.n)) if (n[2]) u.unisci('~' + n[2], '@N:' + id); else u.trova('@N:' + id);
  for (const c of bb.comps) if (c.type === 'jumper') u.unisci(c.id + ':1', c.id + ':2');
  for (const f of sch.f) u.unisci(f.a, f.b); return u;
}
// nodo della breadboard di ogni terminale
const chiaveXY = (x, y) => { const f = K.FORI.get(K.chiave(x, y)); return f ? f.net : 'p:' + K.chiave(x, y); };
export function piedinoXY(t) { return K.piediniXY(t.c).find(p => p.n === t.f || K.funzionePiedino(t.c, p.n) === t.f); }
const chiaveTerm = t => { if (t.id === 'U1') return segnaleU1(t.f); const p = piedinoXY(t); return p ? chiaveXY(p.x, p.y) : 'x:' + t.rif; };
function gruppiBB(bb, conFili = true) {
  K.impostaTavole(bb.comps); const u = new Insiemi(); for (const c of bb.comps) if (c.type === 'jumper') { const [a, b] = K.piediniXY(c); u.unisci(chiaveXY(a.x, a.y), chiaveXY(b.x, b.y)); }
  if (conFili) for (const w of bb.wires) { const a = w.p[0], b = w.p[w.p.length - 1]; u.unisci(chiaveXY(...a), chiaveXY(...b)); } return u;
}
// schema e breadboard dicono la stessa cosa? (stessa divisione dei terminali in nodi)
export function inPari(bb, sch, term) {
  const s = gruppiSchema(bb, sch, term), b = gruppiBB(bb), di = new Map(), ds = new Map();
  for (const [r, t] of term) { const x = s.trova(r), y = b.trova(chiaveTerm(t)); if (di.has(x) && di.get(x) !== y || ds.has(y) && ds.get(y) !== x) return false; di.set(x, y); ds.set(y, x); } return true;
}

// ---- breadboard → schema
export const vuoto = () => ({ n: {}, f: [] });
export const copia = s => ({ n: Object.fromEntries(Object.entries(s.n).map(([k, v]) => [k, [...v]])), f: s.f.map(f => ({ ...f, ...(f.p ? { p: f.p.map(q => [...q]) } : {}) })) });
const primoLibero = (pref, usati) => { let i = 1; while (usati.has(pref + i)) i++; usati.add(pref + i); return pref + i; };
// via i fili senza un capo e i nodi rimasti in fondo a un filo solo; i simboli di massa e alimentazione restano
export function ripulisci(sch, term) {
  const c = r => r.startsWith('@N:') ? !!sch.n[r.slice(3)] : term.has(r);
  for (;;) {
    sch.f = sch.f.filter(f => f.a !== f.b && c(f.a) && c(f.b)); const g = {}; for (const f of sch.f) for (const r of [f.a, f.b]) if (r.startsWith('@N:')) g[r.slice(3)] = (g[r.slice(3)] || 0) + 1;
    const via = Object.keys(sch.n).filter(k => !sch.n[k][2] && (g[k] || 0) < 2); if (!via.length) return sch; for (const k of via) delete sch.n[k];
  }
}
export function allinea(bb, pos, vecchio) {
  const sch = vecchio ? copia(vecchio) : vuoto(), term = terminali(bb, pos), b = gruppiBB(bb), u = new Insiemi(), di = new Map();   // di: radice dello schema → nodo della breadboard
  ripulisci(sch, term);
  const nodo = r => { if (r.startsWith('@N:')) { const n = sch.n[r.slice(3)]; return n[2] ? b.trova(n[2]) : null; } return b.trova(chiaveTerm(term.get(r))); };
  const eti = r => { const k = u.trova(r); if (!di.has(k)) di.set(k, nodo(r)); return k; };
  const unisci = (x, y) => { const p = eti(x), q = eti(y); if (p === q) return true; const a = di.get(p), c = di.get(q); if (a !== null && c !== null && a !== c) return false; di.set(u.unisci(p, q), a !== null ? a : c); return true; };
  for (const c of bb.comps) if (c.type === 'jumper' && term.has(c.id + ':1')) unisci(c.id + ':1', c.id + ':2');
  sch.f = sch.f.filter(f => unisci(f.a, f.b)); ripulisci(sch, term);
  // quello che sulla breadboard è unito e nello schema no
  const per = new Map(); for (const [r, t] of term) { const n = b.trova(chiaveTerm(t)); (per.get(n) || per.set(n, []).get(n)).push(t); }
  const usatiF = new Set(sch.f.map(f => f.id)), usatiN = new Set(Object.keys(sch.n)); const aggiungi = (a, c) => { sch.f.push({ id: primoLibero('w', usatiF), a, b: c }); unisci(a, c); };
  const posto = postiSimboli(bb, pos, sch, term, [...per].filter(([n]) => ALIM.some(s => b.trova(s) === n)).flatMap(([, ts]) => ts.filter(t => !t.sig)));
  for (const [n, ts] of per) {
    const comp = ts.filter(t => t.id !== 'U1'); if (!comp.length && ts.length < 2) continue; const a = ALIM.filter(s => b.trova(s) === n);
    if (a.length) {
      for (const s of a.slice(1)) if (u.trova('@U:' + s) !== u.trova('@U:' + a[0])) { eti('@U:' + s); eti('@U:' + a[0]); if (u.trova('@U:' + s) !== u.trova('@U:' + a[0])) aggiungi('@U:' + a[0], '@U:' + s); }   // corto tra alimentazioni: si vede
      const suAlim = r => sch.f.length && [...Object.entries(sch.n)].some(([k, q]) => q[2] && u.trova('@N:' + k) === r) || a.some(s => u.trova('@U:' + s) === r || (s === 'GND' && u.trova('@U:GND2') === r));
      for (const t of ts) { if (t.sig) continue; if (suAlim(eti(t.rif))) continue; const [x, y] = posto(t, a[0]), id = primoLibero('n', usatiN); sch.n[id] = [x, y, a[0]];  aggiungi(t.rif, '@N:' + id); }
      continue;
    }
    // gli altri nodi: sempre il collegamento più corto tra due gruppi ancora separati
    if (ts.length < 2) continue;
    for (;;) {
      let m = null; for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) if (eti(ts[i].rif) !== eti(ts[j].rif)) { const d = Math.abs(ts[i].x - ts[j].x) + Math.abs(ts[i].y - ts[j].y); if (!m || d < m.d) m = { d, a: ts[i].rif, b: ts[j].rif }; }
      if (!m) break; aggiungi(m.a, m.b);
    }
  }
  return sch;
}

// posto per i simboli di massa e di alimentazione: posto(t, segnale) → [x, y]. inAttesa = piedini che ne avranno uno
// (davanti a loro la strada resta libera, se si può)
export function postiSimboli(bb, pos, sch, term, inAttesa = []) {
  // posto per un simbolo di massa (disegnato in giù) o alimentazione (in su): davanti al piedino, fuori dai simboli e senza coprire gli altri piedini
  const occ = new Set(), cella = (x, y) => occ.add(x + ',' + y), sim = (x, y, s) => [[0, 0], ...[-1, 0, 1].flatMap(dx => [1, 2, 3].map(dy => [dx, s === 'GND' ? dy : -dy]))].map(([dx, dy]) => (x + dx) + ',' + (y + dy));
  for (const q of [ingombro('U1', pos.U1 || [0, 0, 0]), ...bb.comps.filter(c => !K.tavola(c) && pos[c.id]).map(c => ingombro(c, pos[c.id]))]) for (let x = q[0]; x <= q[2]; x++) for (let y = q[1] - 1; y <= q[3] + 1; y++) cella(x, y);
  for (const t of term.values()) { cella(t.x, t.y); cella(t.x + t.dx, t.y + t.dy); } for (const n of Object.values(sch.n)) if (n[2]) for (const k of sim(n[0], n[1], n[2])) occ.add(k); else cella(n[0], n[1]);
  // la strada davanti agli altri piedini che aspettano un simbolo resta libera, se si può
  const attesa = new Map(); for (const t of inAttesa) attesa.set(t.rif, [1, 2, 3, 4, 5, 6].map(i => (t.x + t.dx * i) + ',' + (t.y + t.dy * i)));
  const posto = (t, s) => { attesa.delete(t.rif); const strade = new Set([...attesa.values()].flat()); const p = cercaPosto(t, s, strade) || cercaPosto(t, s, new Set()) || [t.x + t.dx * 2, t.y + t.dy * 2 + (t.dx ? (s === 'GND' ? 1 : -1) : 0)]; for (const q of sim(p[0], p[1], s)) occ.add(q); return p; };
  const cercaPosto = (t, s, strade) => {
    const v = (bb.schema || {})[`g:${t.id}:${t.f}`]; if (v) return [v[0], v[1]]; const giu = s === 'GND' ? 1 : -1;
    for (const fine of [6, 26]) for (const lati of [t.dx ? [0] : [0], t.dx ? [giu, 2 * giu, 3 * giu, -4 * giu, -5 * giu, -6 * giu, -7 * giu, -8 * giu, -9 * giu] : [1, -1, 2, -2, 3, -3, 4, -4]]) for (let d = 1; d < fine; d++) for (const k of lati) {
      const x = t.x + (t.dx ? t.dx * d : k), y = t.y + (t.dx ? k : t.dy * d); if ((t.dx ? 0 : t.dy) === -giu && k === 0) continue; const via = []; for (let i = 2; i <= d; i++) via.push(t.dx ? (t.x + t.dx * i) + ',' + t.y : t.x + ',' + (t.y + t.dy * i)); for (let i = 0; i < Math.abs(k); i++) via.push(t.dx ? x + ',' + (t.y + Math.sign(k) * i) : (t.x + Math.sign(k) * i) + ',' + y);
      const mio = q => q === t.x + ',' + t.y || q === (t.x + t.dx) + ',' + (t.y + t.dy); if ([...via, ...sim(x, y, s)].some(q => (occ.has(q) || strade.has(q)) && !mio(q))) continue; for (const q of via) occ.add(q); return [x, y];
    }
    return null;
  };
  return posto;
}

// ---- schema → breadboard. libero(tipo) dà un posto libero sul banco. Ritorna null se è andata, o il motivo.
export function riconcilia(bb, pos, sch, libero, nuovoId) {
  const term = terminali(bb, pos), s = gruppiSchema(bb, sch, term); K.impostaTavole(bb.comps);
  const capi = w => [w.p[0], w.p[w.p.length - 1]].map(q => chiaveXY(...q)), penzola = () => { const g = new Map(), occ = new Set([...term.values()].map(chiaveTerm)); for (const w of bb.wires) for (const k of capi(w)) g.set(k, (g.get(k) || 0) + 1); return w => capi(w).some(k => g.get(k) < 2 && !occ.has(k) && !ALIM.includes(k)); };
  const prima = new Set(bb.wires.filter(penzola()).map(w => w.id));
  const eti = new Map(), u = new Insiemi();              // eti: radice della breadboard → gruppo dello schema
  const segna = (k, g) => { const r = u.trova(k); if (eti.has(r) && eti.get(r) !== g) return false; eti.set(r, g); return true; };
  for (const [r, t] of term) if (t.id === 'U1') segna(chiaveTerm(t), s.trova(r));
  for (const c of bb.comps) {
    if (K.tavola(c)) continue; const ts = [...term.values()].filter(t => t.id === c.id); const prova = () => { const v = new Map(); for (const t of ts) { const k = u.trova(chiaveTerm(t)), g = s.trova(t.rif); if (eti.has(k) && eti.get(k) !== g || v.has(k) && v.get(k) !== g) return false; v.set(k, g); } return true; };
    if (!prova()) { const [x, y] = libero(c.type); c.x = x; c.y = y; c.rot = 0; if (!prova()) return 'Non trovo un posto libero sul banco per ' + (c.label || 'un componente') + '.'; }     // due nodi diversi sulla stessa fila di fori: il componente si sposta
    for (const t of ts) segna(chiaveTerm(t), s.trova(t.rif)); if (c.type === 'jumper') { const [a, b] = K.piediniXY(c), g = s.trova(c.id + ':1'); u.unisci(chiaveXY(a.x, a.y), chiaveXY(b.x, b.y)); eti.set(u.trova(chiaveXY(a.x, a.y)), g); }
  }
  bb.wires = bb.wires.filter(w => { const [a, b] = capi(w).map(k => u.trova(k)); if (a === b) return true; const x = eti.get(a), y = eti.get(b); if (x !== undefined && y !== undefined && x !== y) return false; const r = u.unisci(a, b); if (x !== undefined || y !== undefined) eti.set(r, x !== undefined ? x : y); return true; });
  // collegamenti che mancano: ogni gruppo dello schema deve essere un nodo solo
  const gr = new Map(); for (const [r, t] of term) { const g = s.trova(r); (gr.get(g) || gr.set(g, []).get(g)).push(t); }
  const usati = new Set([...bb.comps.flatMap(c => K.piediniXY(c).map(p => K.chiave(p.x, p.y))), ...bb.wires.flatMap(w => [w.p[0], w.p[w.p.length - 1]].map(q => K.chiave(...q)))]);
  const punto = t => { const k = chiaveTerm(t); if (k.startsWith('p:')) { const p = piedinoXY(t); return [p.x, p.y]; } const p = t.id === 'U1' ? null : piedinoXY(t), l = [...K.FORI.values()].filter(h => h.net === k && (t.id !== 'U1' || /^CN/.test(h.id)) && !usati.has(K.chiave(h.x, h.y))); l.sort((a, b) => p ? Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y) : /^CN(7|10)-/.test(b.id) - /^CN(7|10)-/.test(a.id)); const h = l[0] || [...K.FORI.values()].find(h => h.net === k); return p && !l.length ? [p.x, p.y] : h ? [h.x, h.y] : null; };
  for (const ts of gr.values()) {
    if (ts.length < 2) continue; const vero = ts.find(t => t.sig) || ts.find(t => t.id === 'U1') || ts[0];
    for (const t of ts) {
      if (t === vero || u.trova(chiaveTerm(t)) === u.trova(chiaveTerm(vero))) continue; const a = punto(vero), b = punto(t); if (!a || !b) return 'Non trovo dove collegare ' + t.rif + ' sulla breadboard.';
      if (bb.wires.length >= K.MAX_FILI) return `Troppi fili: il circuito può averne al massimo ${K.MAX_FILI}.`;
      const alim = ts.map(x => x.sig).find(Boolean); let h = 0; for (const ch of vero.rif) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const col = alim === 'GND' ? K.COLORI_FILO[1] : alim ? K.COLORI_FILO[0] : [2, 3, 4, 5, 6, 8, 9].map(i => K.COLORI_FILO[i])[h % 7]; const daN = a[0] <= K.NUCLEO.w;
      bb.wires.push({ id: nuovoId('w'), p: a[0] === b[0] || a[1] === b[1] ? [a, b] : [a, daN ? [b[0], a[1]] : [a[0], b[1]], b], col }); for (const q of [a, b]) usati.add(K.chiave(...q)); u.unisci(chiaveTerm(vero), chiaveTerm(t));
    }
  }
  // i fili rimasti attaccati da una parte sola per colpa di questa modifica si tolgono
  for (;;) { const p = penzola(), n = bb.wires.length; bb.wires = bb.wires.filter(w => prima.has(w.id) || !p(w)); if (bb.wires.length === n) break; }
  return null;
}

// ---- disposizione automatica: i componenti dal lato dei pin a cui sono collegati, per distanza dalla scheda
export function disponi(bb, fisse = {}) {
  const pos = { U1: fisse.U1 || [0, 0, 0] }, u1 = pos.U1, comps = bb.comps.filter(c => !K.tavola(c)); const b = gruppiBB(bb), alim = new Set(ALIM.map(s => b.trova(s)));
  const nodi = c => formaPiena(c).pins.map(([f]) => { const p = piedinoXY({ c, f }); return [f, p ? b.trova(chiaveXY(p.x, p.y)) : null]; }).filter(([, n]) => n !== null && !alim.has(n));
  const yN = new Map(), lato = new Map(); for (const [f, dx, dy] of U1_PINS) { const n = b.trova(segnaleU1(f)); if (!alim.has(n)) { yN.set(n, [u1[1] + dy]); lato.set(n, Math.sign(dx)); } }
  let resto = [...comps]; const y = { '-1': u1[1], 1: u1[1] }, x = { '-1': u1[0] - U1_W / 2 - 10, 1: u1[0] + U1_W / 2 + 10 };
  const corpi = [ingombro('U1', u1)], libero = q => !corpi.some(k => q[0] < k[2] + 5 && q[2] > k[0] - 5 && q[1] < k[3] + 4 && q[3] > k[1] - 4);
  const metti = (c, p) => { pos[c.id] = p; corpi.push(ingombro(c, p)); const f = formaPiena(c); for (const [nome, n] of nodi(c)) { const q = f.pins.find(z => z[0] === nome), [, dy] = ruota(q[1], q[2], p[2]); (yN.get(n) || yN.set(n, []).get(n)).push(p[1] + dy); if (!lato.has(n)) lato.set(n, Math.sign(p[0] - u1[0]) || 1); } resto = resto.filter(z => z !== c); };
  for (const c of comps) if (fisse[c.id]) metti(c, fisse[c.id]);
  for (let liv = 0; resto.length && liv < 14; liv++) {
    let qui = resto.filter(c => nodi(c).some(([, n]) => lato.has(n))); if (!qui.length) qui = resto; const col = { '-1': [], 1: [] };
    for (const c of qui) { let v = 0; for (const [, n] of nodi(c)) v += lato.get(n) || 0; const ys = nodi(c).flatMap(([, n]) => yN.get(n) || []); col[v < 0 ? -1 : 1].push({ c, y: ys.length ? ys.reduce((a, z) => a + z, 0) / ys.length : u1[1] + 8 }); }
    for (const s of [-1, 1]) {
      let largo = 0, yy = -1e9; const nn = new Set(col[s].flatMap(({ c }) => nodi(c).map(([, n]) => n))).size; x[s] += s * Math.min(24, nn * 2); col[s].sort((a, z) => a.y - z.y);
      for (const { c, y: ym } of col[s]) {
        const f = formaPiena(c), cor = f.corpo; let r = 0; if (f.blocco) { let v = 0; for (const [nome] of nodi(c)) v += Math.sign(f.pins.find(z => z[0] === nome)[1]); r = v * s > 0 ? 2 : 0; } else if (f.pins.length === 2 && c.type !== 'gen' && c.type !== 'psu') { const v = nodi(c).find(([, n]) => lato.has(n)); if (v) { const q = f.pins.find(z => z[0] === v[0]); r = Math.sign(q[1]) === s ? 2 : 0; } }
        const w = cor[2] - cor[0], cx = Math.round(x[s] + s * (w / 2)); const ys = f.pins.map(q => ruota(q[1], q[2], r)[1]), q0 = ingombro(c, [0, 0, r]), su = Math.min(q0[1], ...ys), giu = Math.max(q0[3], ...ys); let cy = Math.round(ym - (f.blocco ? (q0[1] + q0[3]) / 2 : 0)); cy = Math.max(cy, Math.round(yy - su)); while (!libero(ingombro(c, [cx, cy, r]))) cy++;
        metti(c, [cx, cy, r]); yy = cy + giu + (giu > q0[3] ? 9 : 5); largo = Math.max(largo, w);
      }
      x[s] += s * (largo + 10);
    }
  }
  return pos;
}

// ---- percorsi a 90°: A* sulla griglia. Non passa sopra i simboli né sui piedini degli altri, evita di correre sopra altri fili.
export function pulisciPunti(p) { const s = p.filter((q, i) => i === 0 || q[0] !== p[i - 1][0] || q[1] !== p[i - 1][1]); return s.filter((q, i) => i === 0 || i === s.length - 1 || !((s[i - 1][0] === q[0] && q[0] === s[i + 1][0]) || (s[i - 1][1] === q[1] && q[1] === s[i + 1][1]))); }
const D4 = [[1, 0], [0, 1], [-1, 0], [0, -1]];
export class Strade {
  constructor() { this.muri = new Set(); this.caro = new Map(); this.punti = new Map(); this.fili = new Map(); }        // celle: "x,y" → …
  corpo(q, etichette = true) { for (let x = q[0]; x <= q[2]; x++) for (let y = q[1]; y <= q[3]; y++) this.muri.add(x + ',' + y); if (etichette) for (let x = q[0]; x <= q[2]; x++) for (const y of [q[1] - 1, q[1] - 2, q[3] + 1]) this.caro.set(x + ',' + y, 4); }
  punto(x, y, g) { this.punti.set(x + ',' + y, g); }
  filo(p, g) { for (let i = 1; i < p.length; i++) { const [a, b] = [p[i - 1], p[i]], h = a[1] === b[1] ? 1 : 2, n = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])), sx = Math.sign(b[0] - a[0]), sy = Math.sign(b[1] - a[1]); for (let j = 0; j <= n; j++) { const k = (a[0] + sx * j) + ',' + (a[1] + sy * j), v = this.fili.get(k) || []; v.push({ h: j === 0 || j === n ? 3 : h, g }); this.fili.set(k, v); } } }
  // il percorso tocca un simbolo o un piedino di altri?
  libero(p, g) { for (let i = 1; i < p.length; i++) { const [a, b] = [p[i - 1], p[i]], n = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])), sx = Math.sign(b[0] - a[0]), sy = Math.sign(b[1] - a[1]); for (let j = 0; j <= n; j++) { const k = (a[0] + sx * j) + ',' + (a[1] + sy * j); if (this.muri.has(k)) return false; const q = this.punti.get(k); if (q !== undefined && q !== g) return false; for (const f of this.fili.get(k) || []) if (f.g !== g && (f.h === 3 || j === 0 || j === n || f.h === (sx ? 1 : 2))) return false; } } return true; }
  cerca(a, b, g, M = 16) {
    const x0 = Math.min(a.x, b.x) - M, x1 = Math.max(a.x, b.x) + M, y0 = Math.min(a.y, b.y) - M, y1 = Math.max(a.y, b.y) + M, W = x1 - x0 + 1, H = y1 - y0 + 1, N = W * H * 4, best = new Float64Array(N).fill(Infinity), da = new Int32Array(N).fill(-1), fatto = new Uint8Array(N);
    const heap = []; const su = (c, s) => { let i = heap.length; heap.push([c, s]); while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, giu = () => { const r = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const j of [2 * i + 1, 2 * i + 2]) if (j < heap.length && heap[j][0] < heap[m][0]) m = j; if (m === i) break;[heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return r; };
    const st = (x, y, d) => ((y - y0) * W + x - x0) * 4 + d, stima = (x, y) => Math.abs(x - b.x) + Math.abs(y - b.y);
    for (let d = 0; d < 4; d++) if (!(a.dx || a.dy) || (D4[d][0] === a.dx && D4[d][1] === a.dy)) { const s = st(a.x, a.y, d); best[s] = 0; su(stima(a.x, a.y), s); }
    while (heap.length) {
      const [, s] = giu(); if (fatto[s]) continue; fatto[s] = 1; const d = s & 3, c = s >> 2, x = c % W + x0, y = (c / W | 0) + y0;
      if (x === b.x && y === b.y) { const p = []; let k = s; while (k >= 0) { const q = k >> 2; p.push([q % W + x0, (q / W | 0) + y0]); k = da[k]; } return pulisciPunti(p.reverse()); }
      for (let e = 0; e < 4; e++) {
        if (((e + 2) & 3) === d) continue; if (e !== d && x === a.x && y === a.y && (a.dx || a.dy)) continue; const nx = x + D4[e][0], ny = y + D4[e][1]; if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue; const k = nx + ',' + ny, arrivo = nx === b.x && ny === b.y;
        if (!arrivo && this.muri.has(k)) continue; if (arrivo && (b.dx || b.dy) && (D4[e][0] !== -b.dx || D4[e][1] !== -b.dy)) continue; const q = this.punti.get(k); if (q !== undefined && !arrivo && q !== g) continue;
        let co = 1 + (e !== d ? 3 : 0) + (this.caro.get(k) || 0) + (q !== undefined && !arrivo ? 6 : 0); for (const f of this.fili.get(k) || []) co += f.g === g ? (f.h === 3 ? 2 : 0.5) : f.h === 3 ? 80 : (f.h === 1) === (e % 2 === 0) ? 60 : 2; if (e !== d) for (const f of this.fili.get(x + ',' + y) || []) if (f.g !== g) co += 80;
        const t = st(nx, ny, e), v = best[s] + co; if (v < best[t] - 1e-9) { best[t] = v; da[t] = s; su(v + stima(nx, ny), t); }
      }
    }
    return null;
  }
  // se non c'è strada (chiuso tra due simboli): un angolo solo
  trova(a, b, g) { return this.cerca(a, b, g) || this.cerca(a, b, g, 80) || pulisciPunti([[a.x, a.y], ...(a.dx || !a.dy ? [[b.x, a.y]] : [[a.x, b.y]]), [b.x, b.y]]); }
}
// percorso piegato a mano che segue i suoi capi
export function segui(p0, a, b) {
  const p = p0.map(q => [...q]), sposta = (i, j, x, y) => { const q = p[i], v = p[j]; if (v && v !== q) { if (v[0] === q[0]) v[0] = x; else if (v[1] === q[1]) v[1] = y; } p[i] = [x, y]; };
  sposta(0, 1, a.x, a.y); sposta(p.length - 1, p.length - 2, b.x, b.y); const out = [p[0]];
  for (let i = 1; i < p.length; i++) { const q = out[out.length - 1], r = p[i]; if (q[0] !== r[0] && q[1] !== r[1]) out.push([r[0], q[1]]); out.push(r); } return pulisciPunti(out);
}
// tratto i del percorso spostato a c (y se orizzontale, x se verticale): agli estremi si aggiunge un angolo
export function spostaTratto(p0, i, c) {
  const p = p0.map(q => [...q]), orizz = p[i][1] === p[i + 1][1]; if (i === 0) { p.unshift([...p[0]]); i = 1; } if (i + 1 === p.length - 1) p.push([...p[p.length - 1]]); const k = orizz ? 1 : 0; p[i][k] = c; p[i + 1][k] = c; return pulisciPunti(p);
}
// un percorso tagliato nel punto q (che ci sta sopra)
export function taglia(p, q) { for (let i = 1; i < p.length; i++) { const [a, b] = [p[i - 1], p[i]]; if (Math.min(a[0], b[0]) <= q[0] && q[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= q[1] && q[1] <= Math.max(a[1], b[1])) return [pulisciPunti([...p.slice(0, i), q]), pulisciPunti([q, ...p.slice(i)])]; } return [p, [q]]; }

// capo di un filo come punto { x, y, dx, dy }; nodi e simboli di alimentazione si prendono da ogni lato (la massa dall'alto, le alimentazioni dal basso)
export const capo = (sch, term, r) => { if (!r.startsWith('@N:')) return term.get(r); const n = sch.n[r.slice(3)]; return n && { x: n[0], y: n[1], dx: 0, dy: n[2] ? (n[2] === 'GND' ? -1 : 1) : 0 }; };
// percorsi di tutti i fili: { fili: Map id → punti, gruppo(rif) }. prima = percorsi già disegnati: quelli che vanno ancora bene restano
export function instrada(bb, pos, sch, prima = new Map()) {
  const term = terminali(bb, pos), u = gruppiSchema(bb, sch, term), base = () => {
    const s = new Strade(); s.corpo(ingombro('U1', pos.U1)); for (const c of bb.comps) if (!K.tavola(c) && pos[c.id]) s.corpo(ingombro(c, pos[c.id])); for (const [r, t] of term) s.punto(t.x, t.y, u.trova(r));
    for (const [id, n] of Object.entries(sch.n)) { const g = u.trova('@N:' + id); s.punto(n[0], n[1], g); if (n[2]) for (const dx of [-1, 0, 1]) for (const dy of [1, 2]) if (!s.punti.has((n[0] + dx) + ',' + (n[1] + (n[2] === 'GND' ? dy : -dy)))) s.punto(n[0] + dx, n[1] + (n[2] === 'GND' ? dy : -dy), '~simbolo'); } return s;
  };
  let s = base(); const fili = new Map(), lung = f => { const a = capo(sch, term, f.a), b = capo(sch, term, f.b); return Math.abs(a.x - b.x) + Math.abs(a.y - b.y); };
  const metti = (f, p) => { fili.set(f.id, p); s.filo(p, u.trova(f.a)); }, resto = [];
  for (const f of sch.f) if (f.p) metti(f, segui(f.p, capo(sch, term, f.a), capo(sch, term, f.b))); else resto.push(f);
  const nuovi = resto.filter(f => { const p = prima.get(f.id), a = capo(sch, term, f.a), b = capo(sch, term, f.b), z = p && p[p.length - 1]; if (!p || p[0][0] !== a.x || p[0][1] !== a.y || z[0] !== b.x || z[1] !== b.y || !s.libero(p, u.trova(f.a))) return true; metti(f, p); return false; });
  for (const f of nuovi.sort((a, b) => lung(a) - lung(b))) metti(f, s.trova(capo(sch, term, f.a), capo(sch, term, f.b), u.trova(f.a)));
  // chi tocca un filo di un altro nodo si ritraccia con gli altri già al loro posto
  for (let giro = 0; giro < 4; giro++) {
    const male = resto.filter(f => !s.libero(fili.get(f.id), u.trova(f.a))); if (!male.length) break;
    for (const f of male) { s = base(); for (const g of sch.f) if (g !== f) s.filo(fili.get(g.id), u.trova(g.a)); metti(f, s.trova(capo(sch, term, f.a), capo(sch, term, f.b), u.trova(f.a))); }
  }
  return { fili, term, strade: s, gruppo: r => u.trova(r) };
}
// pallini: dove si incontrano almeno tre tratti dello stesso nodo
export function giunzioni(sch, fili, gruppo) {
  const q = new Map(); for (const f of sch.f) { const p = fili.get(f.id), g = gruppo(f.a); for (let i = 1; i < p.length; i++) { const [a, b] = [p[i - 1], p[i]], n = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])), sx = Math.sign(b[0] - a[0]), sy = Math.sign(b[1] - a[1]); for (let j = 0; j <= n; j++) { const k = (a[0] + sx * j) + ',' + (a[1] + sy * j), v = q.get(k) || q.set(k, new Map()).get(k), d = v.get(g) || v.set(g, new Set()).get(g); if (j) d.add(`${-sx},${-sy}`); if (j < n) d.add(`${sx},${sy}`); } } }
  return [...q].filter(([, v]) => [...v.values()].some(d => d.size > 2)).map(([k]) => k.split(',').map(Number));
}
