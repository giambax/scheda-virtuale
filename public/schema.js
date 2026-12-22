// schema.js — vista "Schema": un editor di schemi elettrici come Proteus/Multisim (21/12/2026, richiesta di Nicolò).
// Si può fare il circuito tutto da qui, senza passare dalla breadboard: clic su un piedino e clic su un altro = filo
// (niente strumenti da scegliere), clic su un filo mentre se ne tira uno = nodo, doppio clic su un filo = nodo,
// Maiusc+clic su un nodo lo toglie (i fili si riuniscono). Fili a 90° che escono nel verso del piedino e girano
// intorno ai simboli e alla scheda; il tratto di mezzo si trascina. Clic sceglie, trascinare sposta, R ruota,
// Canc elimina con i fili; rotella = zoom sul puntatore, trascinare sul vuoto = sposta la vista. Tutto anche
// mentre il programma gira: LED che si accendono, pulsanti da premere col mouse, encoder, LCD con i caratteri.
// Il circuito elettrico resta uno solo (quello della breadboard, risolto da circuito.js): ogni modifica fatta qui
// diventa fili veri sulla breadboard (schema-modello.js › riconcilia) e ogni modifica della breadboard compare qui
// (allinea). Dati nel file della breadboard: "schema" (posizioni) e "sch" (nodi e fili), quindi si salvano, si
// sincronizzano e vanno nei link; i circuiti vecchi si aprono come prima (lo schema si ricava da solo).
// Usa BB e BB.K (breadboard.js / circuito.js), pinInfo, S ed esc di app.js.
import * as M from './schema-modello.js?v=20261222-0805';
const B = window.BB, K = B.K;
const U = 10;                          // pixel per unità di griglia (un'unità = un passo dei piedini)
const NS = 'http://www.w3.org/2000/svg';
const $ = s => document.querySelector(s);
const SC = { vista: { x: -40, y: -10, w: 120, h: 80 }, sel: new Set(), drag: null, filo: null, posaAlim: null, fatto: false, proj: undefined, auto: {}, autoSch: null, cache: new Map(), pos: {}, sch: M.vuoto(), r: null, mouse: null, dita: new Map(), msg: '', temp: false };
const nid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const opzioni = t => Object.fromEntries(K.OPZIONI[t].map(([k, d]) => [k, d]));
const CON_SCHERMO = ['lcdpar', 'lcd16x2', 'oled', 'oledspi', 'seg7', 'seg7x3'];   // ruotano di 180° (lo schermo resta dritto)

// ------------------------------------------------------------------
// Simboli (IEC, come a scuola). Disegno in pixel a rotazione 0; le scritte a parte, sempre dritte.
const L = (x1, y1, x2, y2, w = 1.6) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--sch-bordo)" stroke-width="${w}" stroke-linecap="round"/>`;
const corpo = (x, y, w, h, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.6"/>`;
const freccia = (x1, y1, x2, y2) => { const a = Math.atan2(y2 - y1, x2 - x1), p = (d, s) => [x2 - 5 * Math.cos(a + s * d), y2 - 5 * Math.sin(a + s * d)]; const [ax, ay] = p(0.45, 1), [bx, by] = p(0.45, -1); return L(x1, y1, x2, y2, 1.1) + `<path d="M${x2} ${y2} L${ax.toFixed(1)} ${ay.toFixed(1)} L${bx.toFixed(1)} ${by.toFixed(1)} Z" fill="var(--sch-bordo)"/>`; };
const gambi = (a, b, y = 0) => L(-3 * U, y, -a, y) + L(b, y, 3 * U, y);
function grafica(c) {
  const o = c.opt || {}, id = c.id;
  switch (c.type) {
    case 'res': return gambi(12, 12) + corpo(-12, -4.5, 24, 9);
    case 'jumper': return L(-3 * U, 0, 3 * U, 0);
    case 'pot': return gambi(12, 12) + corpo(-12, -4.5, 24, 9) + freccia(0, -3 * U, 0, -6);
    case 'cap': return gambi(3, 3) + L(-3, -8, -3, 8, 2.2) + L(3, -8, 3, 8, 2.2);
    case 'led': case 'diode': {
      let s = (c.type === 'led' ? `<circle data-sled="${id}" r="11" fill="${K.LED_COL[o.color || 'red'][0]}" opacity="0" filter="url(#sch-bagliore)"/>` : '') + gambi(6, 6) + `<path d="M-6 -7 L-6 7 L6 0 Z" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.6" stroke-linejoin="round"/>` + L(6, -7, 6, 7, 1.8);
      if (c.type === 'led') s += freccia(0, -9, 7, -16) + freccia(5, -7, 12, -14);
      return s;
    }
    case 'button': return gambi(8, 8) + `<circle cx="-8" r="1.8" fill="var(--sch-bordo)"/><circle cx="8" r="1.8" fill="var(--sch-bordo)"/>` +
      `<g data-sbtn="${id}" data-stato="0"><g class="aperto">${L(-8, 0, 7, -7)}${L(0, -4, 0, -10, 1.2)}${L(-4, -10, 4, -10, 1.2)}</g><g class="chiuso" display="none">${L(-8, 0, 8, -1.5)}${L(0, -1, 0, -7, 1.2)}${L(-4, -7, 4, -7, 1.2)}</g></g>`;
    case 'npn': case 'pnp': {
      let s = `<circle cx="4" r="12" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.4"/>` + L(-3 * U, 0, -1, 0) + L(-1, -7, -1, 7, 2.2) + L(-1, -3, 10, -12) + L(10, -12, 10, -3 * U);
      s += c.type === 'npn' ? freccia(-1, 3, 10, 12) + L(10, 12, 10, 3 * U) : freccia(10, 12, 0, 4) + L(-1, 3, 10, 12) + L(10, 12, 10, 3 * U);
      return s;
    }
    case 'buzzer': return gambi(8, 8) + `<path d="M-8 -6 L8 -6 L8 4 A8 8 0 0 1 -8 4 Z" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.5"/>` + `<circle data-sbuz="${id}" r="14" fill="none" stroke="var(--sch-bordo)" stroke-dasharray="2 3" opacity="0"/>`;
    case 'motor': return gambi(11, 11) + `<circle r="11" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.6"/>`;
    case 'dmm': return L(-4 * U, 0, -12, 0) + L(12, 0, 4 * U, 0) + `<circle r="12" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.6"/>` + (o.modo === 'A' ? L(0, 12, 0, 4 * U) : '');
    case 'gen': return L(0, -3 * U, 0, -12) + L(0, 12, 0, 3 * U) + `<circle r="12" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1.6"/><path d="M-7 0 C-3.5 -8 0 -8 0 0 C0 8 3.5 8 7 0" fill="none" stroke="var(--sch-bordo)" stroke-width="1.4"/>`;
    case 'psu': return L(0, -3 * U, 0, -4) + L(0, 4, 0, 3 * U) + L(-11, -4, 11, -4, 2) + L(-6, 4, 6, 4, 3.6);
  }
  // blocchi: corpo, piedini con trattino e pallino
  const f = M.formaPiena(c), [x0, y0, x1, y1] = f.corpo;
  let s = corpo(x0 * U, y0 * U, (x1 - x0) * U, (y1 - y0) * U, 2);
  for (const [, dx, dy] of f.pins) { const e = dx < 0 ? x0 : x1; s += L(e * U, dy * U, dx * U, dy * U) + `<circle cx="${dx * U}" cy="${dy * U}" r="1.8" fill="var(--sch-blocco)" stroke="var(--sch-bordo)" stroke-width="1"/>`; }
  if (c.type === 'encoder') s += `<g transform="translate(${(x0 + x1) / 2 * U + 8} ${(y0 + y1) / 2 * U})"><circle r="9" fill="var(--sch-carta)" stroke="var(--sch-bordo)" stroke-width="1.4"/><line data-senc="${id}" x1="0" y1="0" x2="0" y2="-8" stroke="var(--sch-bordo)" stroke-width="2" stroke-linecap="round"/></g>`;
  return s;
}
// scritte nel sistema del simbolo: [x, y, testo, ancora, grandezza, classe]
function scritteLocali(c) {
  const out = [], o = c.opt || {};
  if (c.type === 'cap' && o.c >= 1e-6) out.push([-9, -7, '+', 'middle', 8]);
  if (c.type === 'buzzer') out.push([-14, -6, '+', 'middle', 8]);
  if (c.type === 'motor') out.push([0, 0, 'M', 'middle', 11]);
  if (c.type === 'dmm') out.push([0, 0, o.modo === 'Ω' ? 'Ω' : o.modo, 'middle', 11]);
  if (c.type === 'gen' || c.type === 'psu') out.push([9, -18, '+', 'middle', 8]);
  const f = M.formaPiena(c);
  if (f.blocco) {
    const [x0, , x1] = f.corpo;
    for (const [nome, dx, dy] of f.pins) out.push([(dx < 0 ? x0 + 0.5 : x1 - 0.5) * U, dy * U, nome === 'com' ? (o.anode == 1 ? 'COM+' : 'COM−') : nome.toUpperCase(), dx < 0 ? 'start' : 'end', 6.5, 'pin']);
  }
  return out;
}
const MOD_CHIP = { lcd16x2: 'LCD 16x2 I2C', lcdpar: 'LCD 16x2 parallelo', oled: 'SSD1306 I2C', oledspi: 'SSD1306 SPI', lm75: 'LM75', mpu6050: 'MPU6050', eeprom: '24C02', eeprom256: '24LC256', hcsr04: 'HC-SR04', encoder: 'KY-040', servo: 'SG90', scope: 'Oscilloscopio' };
function valore(c) {
  const o = c.opt || {};
  switch (c.type) {
    case 'res': return K.scriviValore(o.r); case 'pot': return K.scriviValore(o.r) + ` · ${Math.round(o.pos * 100)}%`;
    case 'cap': return K.scriviValore(o.c, 'F'); case 'led': return K.LED_COL[o.color || 'red'][2];
    case 'diode': return '1N4148'; case 'npn': return 'BC107'; case 'pnp': return 'BC212'; case 'button': return o.lat ? 'interruttore' : 'pulsante';
    case 'buzzer': return 'buzzer'; case 'motor': return 'motore DC'; case 'jumper': return '';
    case 'seg7': return `${o.anode == 1 ? 'AC' : 'CC'} 5161`; case 'seg7x3': return `${o.anode == 1 ? 'AC' : 'CC'} 5361`;
    case 'psu': return `${o.v} V`; case 'gen': return 'generatore'; case 'dmm': return 'multimetro';
  }
  const m = MOD_CHIP[c.type] || K.TIPI[c.type].nome; return o.addr ? `${m} 0x${o.addr.toString(16).toUpperCase()}` : m;
}
const ruota = M.ruota;
// testo dritto in un punto assoluto (px)
const T = (x, y, t, a = 'middle', fs = 8, cls = '', extra = '') => `<text x="${x.toFixed(1)}" y="${(y + fs * 0.35).toFixed(1)}" font-size="${fs}" text-anchor="${a}" class="${cls}" fill="var(--sch-testo)" ${extra}>${esc(t)}</text>`;
function scritte(c, p) {
  let s = '';
  for (const [x, y, t, a, fs, cls] of scritteLocali(c)) {
    const [rx, ry] = ruota(x, y, p[2]); let an = a;
    if (p[2] === 2) an = a === 'start' ? 'end' : a === 'end' ? 'start' : a; else if (p[2] & 1) an = 'middle';
    s += T(p[0] * U + rx, p[1] * U + ry, t, an, fs, cls || '');
  }
  // riferimento sopra e valore sotto (di fianco se sopra e sotto ci sono piedini)
  const q = M.ingombro(c, p), vert = [...M.terminali({ comps: [c] }, { [c.id]: p, U1: [-9999, -9999, 0] }).values()].filter(t => t.id === c.id);
  const su = vert.some(t => t.dy < 0), giu = vert.some(t => t.dy > 0), v = valore(c), lab = c.label || '';
  if (su && giu) { const dx = vert.some(t => t.dx > 0) ? -1 : 1, x = (dx > 0 ? q[2] + 0.6 : q[0] - 0.6) * U, y = (q[1] + q[3]) / 2 * U; s += T(x, y - 5, lab, dx > 0 ? 'start' : 'end', 8, 'sch-rif') + (v ? T(x, y + 6, v, dx > 0 ? 'start' : 'end', 7, 'sch-val', `data-sval="${c.id}"`) : ''); }
  else {
    const x = (q[0] + q[2]) / 2 * U, alto = q[1] - 0.7;
    s += T(su ? x + 0.8 * U : x, alto * U, lab, su ? 'start' : 'middle', 8, 'sch-rif') + (v ? T(giu ? x + 0.8 * U : x, (q[3] + 0.8) * U, v, giu ? 'start' : 'middle', 7, 'sch-val', `data-sval="${c.id}"`) : '');
  }
  return s;
}
// schermi dentro i blocchi (dritti, al centro del blocco)
function schermo(c, p) {
  const q = M.ingombro(c, p), cx = (q[0] + q[2]) / 2 * U, cy = (q[1] + q[3]) / 2 * U, id = c.id;
  if (c.type === 'lcdpar' || c.type === 'lcd16x2') return `<g transform="translate(${cx} ${cy})"><rect x="-86" y="-24" width="172" height="44" rx="3" fill="#101010"/><rect data-slcdf="${id}" x="-82" y="-20" width="164" height="36" rx="2" fill="#4a5a2a"/>` +
    `<g data-slcd="${id}" font-family="ui-monospace, Menlo, monospace" font-size="15" fill="#13220a"><text x="-79" y="-5" textLength="158" lengthAdjust="spacingAndGlyphs"></text><text x="-79" y="12" textLength="158" lengthAdjust="spacingAndGlyphs"></text></g></g>`;
  if (c.type === 'oled' || c.type === 'oledspi') return `<g transform="translate(${cx} ${cy})"><rect x="-50" y="-27" width="100" height="54" rx="3" fill="#050505"/><image data-soled="${id}" x="-48" y="-24" width="96" height="48" preserveAspectRatio="none" style="image-rendering:pixelated"/></g>`;
  if (c.type === 'seg7' || c.type === 'seg7x3') { const n = c.type === 'seg7' ? 1 : 3; let s = `<g transform="translate(${cx} ${cy})"><rect x="${-n * 13 - 4}" y="-26" width="${n * 26 + 8}" height="52" rx="3" fill="#1a1a1a"/>`; for (let d = 0; d < n; d++) s += cifra(id, d, (d - (n - 1) / 2) * 26); return s + '</g>'; }
  return '';
}
const SEG_PUNTI = { a: '-6,-20 6,-20 8,-18 6,-16 -6,-16 -8,-18', b: '9,-17 11,-15 10,-3 8,-1 6,-3 7,-15', c: '8,1 10,3 9,15 7,17 5,15 6,3', d: '-7,16 5,16 7,18 5,20 -7,20 -9,18', e: '-8,1 -6,3 -7,15 -9,17 -11,15 -10,3', f: '-7,-17 -5,-15 -6,-3 -8,-1 -10,-3 -9,-15', g: '-6,-2 6,-2 8,0 6,2 -6,2 -8,0' };
const cifra = (id, d, x) => `<g transform="translate(${x} 0) skewX(-6)">${K.SEGS.slice(0, 7).map((s, j) => `<polygon data-sseg="${id}:${d * 8 + j}" points="${SEG_PUNTI[s]}" fill="#3a1414"/>`).join('')}<circle data-sseg="${id}:${d * 8 + 7}" cx="11" cy="19" r="2" fill="#3a1414"/></g>`;
// il blocco della scheda: tutti i pin, nome STM32 e Arduino affiancati
function bloccoU1(p, sel) {
  const x = p[0] * U, y = p[1] * U, w = M.U1_W * U;
  let s = `<g data-sch="U1" class="sch-sim${sel ? ' sch-sel' : ''}">` + corpo(x - w / 2, y - U, w, (M.U1_H + 1) * U, 2);
  for (const [f, dx, dy] of M.U1_PINS) {
    const px = x + dx * U, py = y + dy * U, e = x + Math.sign(dx) * w / 2, sig = M.segnaleU1(f), ard = K.ARDUINO[f];
    s += L(e, py, px, py) + `<circle data-spin="${f}" class="sch-pin" cx="${px}" cy="${py}" r="2.8"/>`;
    s += T(e - Math.sign(dx) * 4, py, sig + (ard ? ' · ' + ard : ''), dx < 0 ? 'start' : 'end', 7, 'pin');
  }
  const yb = y + (M.U1_DX.length * 2 + 4) * U;
  s += T(x + w / 2 - 6, yb, 'STM32F401RE', 'end', 9, 'sch-rif') + T(x + w / 2 - 6, yb + 12, 'NUCLEO-F401RE', 'end', 7, 'sch-val');
  return s + T(x, y - 2.3 * U, 'U1', 'middle', 8, 'sch-rif') + '</g>';
}
// simboli di massa (in giù) e di alimentazione (in su), con la punta nel punto del nodo
function simboloAlim(id, n, sel) {
  const x = n[0] * U, y = n[1] * U, s = n[2], c = `sch-alim${s === 'GND' ? '' : ' alto'}${sel ? ' sch-sel' : ''}`;
  if (s === 'GND') return `<g data-sch="n:${id}" class="${c}">${L(x, y, x, y + U)}${L(x - 9, y + U, x + 9, y + U, 1.8)}${L(x - 6, y + U + 3.5, x + 6, y + U + 3.5, 1.6)}${L(x - 3, y + U + 7, x + 3, y + U + 7, 1.4)}</g>`;
  return `<g data-sch="n:${id}" class="${c}">${L(x, y, x, y - U)}${L(x - 8, y - U, x + 8, y - U, 1.8)}${T(x, y - U - 7, s === '5V' ? '+5V' : '+3V3', 'middle', 7.5, 'sch-rif')}</g>`;
}

// ------------------------------------------------------------------
// Dati: dalla breadboard alle posizioni e ai fili dello schema
function deriva() {
  if (SC.temp) return;     // durante un trascinamento valgono le posizioni provvisorie
  const bb = B.bb;
  if (SC.proj !== B.caricato) { SC.proj = B.caricato; SC.auto = {}; SC.autoSch = null; SC.cache = new Map(); SC.sel.clear(); SC.filo = null; SC.fatto = false; }
  const salvato = bb.schema || {}, fisse = {}, comps = bb.comps.filter(c => !K.tavola(c));
  for (const c of comps) { const v = salvato[c.id] || SC.auto[c.id]; if (v) fisse[c.id] = [v[0], v[1], v[2] || 0]; }
  if (salvato.U1) fisse.U1 = [salvato.U1[0], salvato.U1[1], 0];
  else if (salvato.nucleo) {   // schemi di prima: il blocco della scheda aveva i pin a destra in x + 6
    const u = [salvato.nucleo[0] + 6 - M.U1_W / 2 - 1, salvato.nucleo[1], 0];
    const tocca = q => comps.some(c => { if (!fisse[c.id]) return false; const k = M.ingombro(c, fisse[c.id]); return k[0] < q[2] + 2 && k[2] > q[0] - 2 && k[1] < q[3] + 2 && k[3] > q[1] - 2; });
    while (tocca(M.ingombro('U1', u)) && u[0] > -400) u[0] -= 2;
    fisse.U1 = u;
  } else if (SC.auto.U1) fisse.U1 = SC.auto.U1;
  const pos = M.disponi(bb, fisse);
  for (const k of Object.keys(pos)) if (!salvato[k]) SC.auto[k] = pos[k];
  let sch = bb.sch || SC.autoSch;
  const term = M.terminali(bb, pos);
  if (!sch || !M.inPari(bb, sch, term)) {
    const primo = !sch; sch = M.allinea(bb, pos, sch);
    if (primo && (bb.schemaFili || bb.schemaColori)) coloriVecchi(bb, sch, term);
  }
  if (!bb.sch) SC.autoSch = sch;
  SC.pos = pos; SC.sch = sch;
}
// colori dei fili degli schemi di prima ("schemaFili": colore scelto a mano; "schemaColori": colori della breadboard)
function coloriVecchi(bb, sch, term) {
  const vecchio = r => r.startsWith('@U:') ? 'nucleo.' + M.segnaleU1(r.slice(3)) : r.replace(':', '.');
  for (const f of sch.f) { const sf = bb.schemaFili || {}, v = sf[vecchio(f.a) + '~' + vecchio(f.b)] || sf[vecchio(f.b) + '~' + vecchio(f.a)]; if (v && v.col) f.col = v.col; }
  if (bb.schemaColori) coloriBreadboard(bb, sch, term, true);
}
// i fili dello schema con il colore dei fili della breadboard dello stesso nodo
function coloriBreadboard(bb, sch, term, soloVuoti = false) {
  const net = K.netlist(bb), nodo = r => { const t = term.get(r); if (!t) return -1; if (t.id === 'U1') { const s = M.segnaleU1(t.f); return net.nodi.findIndex(n => n.pins.includes(s) || n.alim.includes(s)); } const p = M.piedinoXY(t); return p ? net.nodoDi(p.x, p.y) : -1; };
  const col = new Map(); for (const w of bb.wires) for (const q of [w.p[0], w.p[w.p.length - 1]]) { const n = net.nodoDi(q[0], q[1]); if (n >= 0 && !col.has(n)) col.set(n, w.col); }
  const u = M.gruppiSchema(bb, sch, term), perGruppo = new Map(); for (const [r] of term) { const n = nodo(r); if (col.has(n)) perGruppo.set(u.trova(r), col.get(n)); }
  for (const f of sch.f) if (!(soloVuoti && f.col)) { const c = perGruppo.get(u.trova(f.a)); if (c) f.col = c; }
}
// una modifica dello schema: fn(bb, pos, sch) su copie; poi i fili della breadboard si adeguano (elettrica = true).
// Se non si può (troppi fili, niente posto), non cambia niente e lo dice.
function cambia(fn, elettrica = true) {
  const bb = JSON.parse(JSON.stringify(B.bb)), pos = JSON.parse(JSON.stringify(SC.pos)), sch = M.copia(SC.sch);
  if (fn(bb, pos, sch) === false) { disegna(); return false; }
  for (const k of Object.keys(pos)) if (k !== 'U1' && !bb.comps.some(c => c.id === k)) delete pos[k];
  if (bb.comps.length > K.MAX_COMP) { avviso(`Al massimo ${K.MAX_COMP} componenti.`); disegna(); return false; }
  M.ripulisci(sch, M.terminali(bb, pos));
  if (elettrica) { const e = M.riconcilia(bb, pos, sch, t => B.postoLibero(t, bb), nid); if (e) { avviso(e + ' Lo schema non è cambiato.'); disegna(); return false; } }
  B.modifica(x => { x.comps = bb.comps; x.wires = bb.wires; x.schema = pos; x.sch = sch; delete x.schemaFili; delete x.schemaColori; });
  return true;
}
function avviso(t) { SC.msg = t; clearTimeout(SC.msgT); SC.msgT = setTimeout(() => { SC.msg = ''; stato(); }, 6000); stato(); }

// ------------------------------------------------------------------
// Disegno
function disegna() {
  const svg = $('#sch-svg'); if (!svg || !B.caricato) return;
  deriva();
  const bb = B.bb, pos = SC.pos, sch = SC.sch;
  const r = M.instrada(bb, pos, sch, SC.cache); SC.cache = r.fili; SC.r = r;
  let s = '';
  // fili sotto ai simboli
  for (const f of sch.f) {
    const p = r.fili.get(f.id), pts = p.map(q => q[0] * U + ',' + q[1] * U).join(' ');
    s += `<polyline class="sch-filo${SC.sel.has('f:' + f.id) ? ' sch-sel' : ''}" data-filo="${f.id}" data-nodo="${esc(r.gruppo(f.a))}" points="${pts}"${f.col ? ` style="stroke:${f.col}"` : ''}/>`;
  }
  for (const [x, y] of M.giunzioni(sch, r.fili, r.gruppo)) s += `<circle class="sch-giunz" cx="${x * U}" cy="${y * U}" r="3"/>`;
  for (const [id, n] of Object.entries(sch.n)) {
    if (n[2]) s += simboloAlim(id, n, SC.sel.has('n:' + id));
    else s += `<circle data-sch="n:${id}" class="sch-nodo${SC.sel.has('n:' + id) ? ' sch-sel' : ''}" cx="${n[0] * U}" cy="${n[1] * U}" r="${sch.f.filter(f => f.a === '@N:' + id || f.b === '@N:' + id).length > 2 ? 3 : 2.2}"/>`;
  }
  s += bloccoU1(pos.U1, SC.sel.has('c:U1'));
  for (const c of bb.comps) {
    if (K.tavola(c) || !pos[c.id]) continue;
    const p = pos[c.id];
    s += `<g data-sch="${c.id}" class="sch-sim${SC.sel.has('c:' + c.id) ? ' sch-sel' : ''}"><g transform="translate(${p[0] * U} ${p[1] * U}) rotate(${p[2] * 90})">${grafica(c)}</g>${schermo(c, p)}${scritte(c, p)}</g>`;
  }
  // selezione: un rettangolo tratteggiato
  for (const k of SC.sel) {
    if (!k.startsWith('c:')) continue;
    const id = k.slice(2), c = bb.comps.find(c => c.id === id), q = id === 'U1' ? M.ingombro('U1', pos.U1) : c && pos[id] && M.ingombro(c, pos[id]);
    if (q) s += `<rect class="sch-riquadro" x="${(q[0] - 1.4) * U}" y="${(q[1] - (id === 'U1' ? 3 : 1.8)) * U}" width="${(q[2] - q[0] + 2.8) * U}" height="${(q[3] - q[1] + (id === 'U1' ? 4.4 : 3.4)) * U}"/>`;
  }
  $('#sch-disegno').innerHTML = s;
  SC.vivo = new Map();
  anteprima();
  pannello();
  vivo(performance.now(), true);
}
// filo in corso: segue il mouse, già a 90° e intorno ai simboli
const puntoDi = rif => M.capo(SC.sch, SC.r ? SC.r.term : M.terminali(B.bb, SC.pos), rif);
function anteprima() {
  const g = $('#sch-anteprima'); if (!g) return;
  if (!SC.filo || !SC.mouse || !SC.r) { g.innerHTML = ''; return; }
  const da = puntoDi(SC.filo.da); if (!da) { g.innerHTML = ''; return; }
  const h = SC.bersaglio, a = h && h.rif ? puntoDi(h.rif) : h && h.tipo === 'filo' ? { x: h.q[0], y: h.q[1], dx: 0, dy: 0 } : { x: Math.round(SC.mouse[0]), y: Math.round(SC.mouse[1]), dx: 0, dy: 0 };
  const p = SC.r.strade.cerca(da, a, SC.r.gruppo(SC.filo.da)) || M.pulisciPunti([[da.x, da.y], [a.x, da.y], [a.x, a.y]]);
  const ok = !!(h && (h.rif || h.tipo === 'filo'));
  g.innerHTML = `<polyline points="${p.map(q => q[0] * U + ',' + q[1] * U).join(' ')}" class="sch-filo-tmp${ok ? ' ok' : ''}"/><circle cx="${da.x * U}" cy="${da.y * U}" r="4.5" class="sch-capo"/>` + (ok ? `<circle cx="${a.x * U}" cy="${a.y * U}" r="5" class="sch-capo ok"/>` : '');
}

// ------------------------------------------------------------------
// A ogni fotogramma (anche mentre si modifica): LED, pin della scheda, pulsanti, encoder, display, strumenti, avvisi
const lum = i => i > 5e-5 ? Math.min(1, Math.pow(i / 0.004, 0.7)) : 0;
function q1(sel) { let x = SC.vivo.get(sel); if (x === undefined || (x && !x.isConnected)) { x = $('#sch-disegno').querySelector(sel); SC.vivo.set(sel, x); } return x; }
const attr = (x, k, v) => { if (x && x.getAttribute(k) !== v) x.setAttribute(k, v); };
const inCorsa = () => typeof S !== 'undefined' && S.server && S.server.status === 'running' && S.server.project && S.server.project.id === B.proj;
function vivo(now, forza = false) {
  if (document.body.dataset.vista !== 'schema' || !SC.vivo) return;
  if (!forza && now - (SC.ultimoVivo || 0) < 30) return;
  SC.ultimoVivo = now;
  const pub = B.pub, corsa = inCorsa();
  const errati = new Set([...B.problemi.values()].filter(p => now - p.quando < 600 || p.cod === 'corto').map(p => p.comp).filter(Boolean));
  for (const c of B.bb.comps) {
    if (K.tavola(c)) continue;
    const m = pub && pub.comp[c.id] || {}, g = q1(`[data-sch="${c.id}"]`);
    if (g && g.classList.contains('sch-err') !== errati.has(c.id)) g.classList.toggle('sch-err', errati.has(c.id));
    if (c.type === 'led') attr(q1(`[data-sled="${c.id}"]`), 'opacity', (lum(m.i || 0) * 0.85).toFixed(2));
    else if (c.type === 'button') { const x = q1(`[data-sbtn="${c.id}"]`), on = B.premuti.has(c.id) ? '1' : '0'; if (x && x.dataset.stato !== on) { x.dataset.stato = on; x.querySelector('.aperto').setAttribute('display', on === '1' ? 'none' : 'inline'); x.querySelector('.chiuso').setAttribute('display', on === '1' ? 'inline' : 'none'); } }
    else if (c.type === 'encoder') attr(q1(`[data-senc="${c.id}"]`), 'transform', `rotate(${((B.encPos && B.encPos[c.id]) || 0) * 18})`);
    else if (c.type === 'buzzer') attr(q1(`[data-sbuz="${c.id}"]`), 'opacity', Math.abs(m.v || 0) > 1.5 ? '1' : '0');
    else if (c.type === 'lcdpar' || c.type === 'lcd16x2') {
      const st = B.BUS.dev.get(c.id), gl = q1(`[data-slcd="${c.id}"]`);
      if (gl) { const r = B.testoLCD(st && st.lcd, now), t = gl.querySelectorAll('text'); for (let k = 0; k < 2; k++) if (t[k].textContent !== r[k]) t[k].textContent = r[k]; }
      attr(q1(`[data-slcdf="${c.id}"]`), 'fill', st && st.lcd && st.lcd.luce ? '#9bd13a' : '#4a5a2a');
    } else if (c.type === 'oled' || c.type === 'oledspi') { const src = document.querySelector(`#bb-svg [data-oled="${c.id}"]`), im = q1(`[data-soled="${c.id}"]`); if (src && im) attr(im, 'href', src.getAttribute('href') || ''); }
    else if (c.type === 'seg7' || c.type === 'seg7x3') {
      const nd = c.type === 'seg7' ? 1 : 3;
      for (let j = 0; j < nd * 8; j++) { const b = lum(m['s' + j] || 0); attr(q1(`[data-sseg="${c.id}:${j}"]`), 'fill', b ? `rgb(${Math.round(70 + 185 * b)},${Math.round(20 + 40 * b)},${Math.round(20 + 30 * b)})` : '#3a1414'); }
    }
    // valore sotto il simbolo: le letture degli strumenti e dei sensori, la corrente dei LED
    let v = null;
    if (c.type === 'dmm') { const [a, u] = B.letturaDMM(c, m); v = `${a} ${u}`; }
    else if (c.type === 'psu') v = `${(m.v ?? c.opt.v).toFixed(2).replace('.', ',')} V · ${Math.abs(m.i || 0).toFixed(3).replace('.', ',')} A`;
    else if (c.type === 'lm75') v = `LM75 · ${String(c.opt.t).replace('.', ',')} °C`;
    else if (c.type === 'hcsr04') v = `HC-SR04 · ${(c.opt.dist / 10).toFixed(1).replace('.', ',')} cm`;
    else if (c.type === 'led') v = corsa && (m.i || 0) > 1e-4 ? `${K.LED_COL[c.opt.color || 'red'][2]} · ${((m.i || 0) * 1000).toFixed(1).replace('.', ',')} mA` : valore(c);
    else if (c.type === 'pot') v = valore(c);
    if (v !== null) { const x = q1(`[data-sval="${c.id}"]`); if (x && x.textContent !== v) x.textContent = v; }
  }
  // pin della scheda: colore dallo stato (ingresso/uscita, alto/basso, funzione alternativa, analogico)
  for (const [f] of M.U1_PINS) {
    let st = 'off';
    if (corsa && /^P[A-H]\d+$/.test(f) && typeof pinInfo === 'function') {
      const i = pinInfo('ABCDEFGH'.indexOf(f[1]), +f.slice(2));
      if (i) st = i.mode === 1 ? (i.level ? 'out1' : 'out0') : i.mode === 2 ? 'af' : i.mode === 3 ? 'an' : (i.level ? 'in1' : 'in0');
    } else if (corsa && f !== 'GND' && f !== 'GND2' && !/^P/.test(f)) st = 'alim';
    const x = q1(`[data-spin="${f}"]`); if (x && x.dataset.st !== st) x.dataset.st = st;
  }
  avvisi(now);
  if (SC.hoverPin) stato();
}
// avvisi in basso: quelli del laboratorio (corti, correnti, ingressi flottanti, display) e qualche controllo dello schema
function avvisi(now) {
  const box = $('#sch-avvisi'); if (!box) return;
  const t = [...new Set([...[...B.problemi.values()].filter(p => now - p.quando < 600 || p.cod === 'corto').map(p => p.testo), ...(B.BUS.problemi || []).map(p => p.testo), ...controlli()])];
  const k = t.join('\n'); if (box.dataset.t === k) return;
  box.dataset.t = k; box.replaceChildren(...t.map(x => { const d = document.createElement('div'); d.textContent = x; return d; })); box.hidden = !t.length;
}
function controlli() {
  if (SC.ctrl && SC.ctrl.bb === B.bb && SC.ctrl.corsa === inCorsa()) return SC.ctrl.t;
  const out = [], net = K.netlist(B.bb), comps = net.comps.filter(cc => !K.tavola(cc.c)), resist = ['res', 'pot'];
  const su = n => comps.filter(cc => cc.pins.some(p => p.nodo === n));
  for (const cc of comps) {
    if (cc.c.type !== 'led') continue;
    const [a, k] = ['A', 'K'].map(f => (cc.pins.find(p => p.n === f || p.f === f) || {}).nodo ?? -1);
    if (a < 0 || k < 0) continue;
    const pilotato = n => net.nodi[n].pins.length || net.nodi[n].alim.length;
    if (pilotato(a) && pilotato(k) && !su(a).concat(su(k)).some(x => resist.includes(x.c.type))) out.push(`${cc.c.label || 'LED'}: manca la resistenza in serie (la corrente la limita solo il pin: sulla scheda vera il LED e il pin soffrono).`);
  }
  if (!inCorsa()) for (const n of net.nodi) {
    if (n.pins.length !== 1 || n.alim.length) continue;
    const c = su(n.i); if (c.length && c.every(x => x.c.type === 'button')) out.push(`${n.pins[0]}${K.ARDUINO[n.pins[0]] ? ' (' + K.ARDUINO[n.pins[0]] + ')' : ''}: c'è solo ${c.map(x => x.c.label).join(', ')}; con il pulsante aperto il pin resta flottante se non ha la resistenza di pull-up o pull-down (nel .ioc o sulla breadboard).`);
  }
  SC.ctrl = { bb: B.bb, corsa: inCorsa(), t: out };
  return out;
}

// ------------------------------------------------------------------
// Cosa c'è sotto il mouse (in unità): piedino, nodo, simbolo, filo
function sotto(m) {
  const r = SC.r; if (!r) return null;
  const k = SC.vista.w / Math.max(1, $('#sch-svg').getBoundingClientRect().width), tp = Math.min(0.95, Math.max(0.55, 9 * k)), tf = Math.min(0.6, Math.max(0.4, 7 * k));   // i piedini sono a 2 unità: mai più di 1
  let best = null;
  for (const [rif, t] of r.term) { const d = Math.hypot(t.x - m[0], t.y - m[1]); if (d < tp && (!best || d < best.d)) best = { tipo: 'pin', rif, d }; }
  for (const [id, n] of Object.entries(SC.sch.n)) { const d = Math.hypot(n[0] - m[0], n[1] - m[1]); if (d < tp && (!best || d < best.d)) best = { tipo: 'nodo', id, rif: '@N:' + id, d }; }
  if (best) return best;
  for (const [id, n] of Object.entries(SC.sch.n)) if (n[2] && Math.abs(m[0] - n[0]) <= 1.1 && (n[2] === 'GND' ? m[1] > n[1] && m[1] < n[1] + 2.2 : m[1] < n[1] && m[1] > n[1] - 2.6)) return { tipo: 'alim', id, rif: '@N:' + id };
  const dentro = (q, a = 0.4) => m[0] >= q[0] - a && m[0] <= q[2] + a && m[1] >= q[1] - a - 0.2 && m[1] <= q[3] + a;
  for (const c of [...B.bb.comps].reverse()) if (!K.tavola(c) && SC.pos[c.id] && dentro(M.ingombro(c, SC.pos[c.id]))) return { tipo: 'comp', id: c.id, c };
  if (dentro(M.ingombro('U1', SC.pos.U1), 0)) return { tipo: 'comp', id: 'U1' };
  for (const f of SC.sch.f) {
    const p = r.fili.get(f.id);
    for (let i = 0; i < p.length - 1; i++) {
      const [a, b] = [p[i], p[i + 1]], x = Math.max(Math.min(a[0], b[0]), Math.min(Math.max(a[0], b[0]), m[0])), y = Math.max(Math.min(a[1], b[1]), Math.min(Math.max(a[1], b[1]), m[1]));
      if (Math.hypot(x - m[0], y - m[1]) < tf) return { tipo: 'filo', id: f.id, i, q: [Math.round(x), Math.round(y)] };
    }
  }
  return null;
}
function mondo(ev) { const svg = $('#sch-svg'), pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(svg.getScreenCTM().inverse()); return [q.x / U, q.y / U]; }

// ------------------------------------------------------------------
// Modifiche
// un filo si divide in due in un punto: nasce un nodo
function dividi(sch, fid, q) {
  const f = sch.f.find(x => x.id === fid); if (!f) return null;
  const id = nid('n'), p = SC.cache.get(fid), a = { id: nid('f'), a: f.a, b: '@N:' + id }, b = { id: nid('f'), a: '@N:' + id, b: f.b };
  if (f.col) a.col = b.col = f.col;
  if (p) { const [p1, p2] = M.taglia(p, q); if (f.p) { a.p = p1; b.p = p2; } SC.cache.set(a.id, p1); SC.cache.set(b.id, p2); }
  sch.n[id] = [q[0], q[1]]; sch.f = sch.f.filter(x => x !== f); sch.f.push(a, b);
  return '@N:' + id;
}
// un nodo si toglie: i fili che arrivavano lì si riuniscono (un simbolo di massa o di alimentazione si toglie e basta)
function togliNodo(sch, id) {
  const r = '@N:' + id, capi = sch.f.filter(f => f.a === r || f.b === r).map(f => f.a === r ? f.b : f.a), s = sch.n[id] && sch.n[id][2];
  sch.f = sch.f.filter(f => f.a !== r && f.b !== r); delete sch.n[id];
  if (!s) for (const c of capi.slice(1)) if (c !== capi[0]) sch.f.push({ id: nid('f'), a: capi[0], b: c });
}
function collega(da, h) {
  cambia((bb, pos, sch) => {
    const b = h.tipo === 'filo' ? dividi(sch, h.id, h.q) : h.rif;
    if (!b || b === da || sch.f.some(f => (f.a === da && f.b === b) || (f.a === b && f.b === da))) return false;
    sch.f.push({ id: nid('f'), a: da, b });
  });
}
function posaQui(tipo, m) {
  if (K.tavola({ type: tipo })) { avviso('Le breadboard e i binari si mettono nella vista Breadboard.'); return null; }
  let nuovo = null;
  cambia((bb, pos) => {
    const [x, y] = B.postoLibero(tipo, bb);
    nuovo = { id: nid('c'), type: tipo, x, y, rot: 0, opt: opzioni(tipo), label: B.nuovaEtichetta(tipo, bb) };
    bb.comps.push(nuovo); pos[nuovo.id] = [Math.round(m[0]), Math.round(m[1]), CON_SCHERMO.includes(tipo) ? (B.posaRot || 0) & 2 : B.posaRot || 0];
  });
  if (nuovo && B.bb.comps.some(c => c.id === nuovo.id)) { scegli(['c:' + nuovo.id]); if (K.STRUMENTI.includes(tipo)) B.apriPannello(nuovo.id); }
  return nuovo;
}
function posaAlim(sig, m, h) {
  SC.aggancio = null;
  cambia((bb, pos, sch) => {
    const id = nid('n');
    if (h && h.tipo === 'pin') { const term = M.terminali(bb, pos); sch.n[id] = [...M.postiSimboli(bb, pos, sch, term)(term.get(h.rif), sig), sig]; sch.f.push({ id: nid('f'), a: h.rif, b: '@N:' + id }); }
    else if (h && (h.tipo === 'nodo' || h.tipo === 'filo')) { const r = h.tipo === 'filo' ? dividi(sch, h.id, h.q) : h.rif, q = M.capo(sch, SC.r.term, r); sch.n[id] = [q.x, q.y + (sig === 'GND' ? 3 : -3), sig]; sch.f.push({ id: nid('f'), a: r, b: '@N:' + id }); }
    else sch.n[id] = [Math.round(m[0]), Math.round(m[1]), sig];
  });
}
function elimina() {
  const sel = [...SC.sel]; if (!sel.length) return;
  cambia((bb, pos, sch) => {
    const comps = new Set(sel.filter(k => k.startsWith('c:') && k !== 'c:U1').map(k => k.slice(2)));
    bb.comps = bb.comps.filter(c => !comps.has(c.id));
    sch.f = sch.f.filter(f => !sel.includes('f:' + f.id) && ![f.a, f.b].some(r => comps.has(r.split(':')[0])));
    for (const k of sel) if (k.startsWith('n:') && sch.n[k.slice(2)]) togliNodo(sch, k.slice(2));
  });
  scegli([]);
}
function ruotaSel() {
  const ids = [...SC.sel].filter(k => k.startsWith('c:') && k !== 'c:U1').map(k => k.slice(2)); if (!ids.length) return;
  cambia((bb, pos) => { for (const id of ids) { const c = bb.comps.find(c => c.id === id); pos[id] = [pos[id][0], pos[id][1], (pos[id][2] + (CON_SCHERMO.includes(c.type) ? 2 : 1)) % 4]; } }, false);
}
function copia() {
  const ids = new Set([...SC.sel].filter(k => k.startsWith('c:') && k !== 'c:U1').map(k => k.slice(2))), nodi = new Set([...SC.sel].filter(k => k.startsWith('n:')).map(k => k.slice(2)));
  if (!ids.size && !nodi.size) return false;
  const dentro = r => r.startsWith('@N:') ? nodi.has(r.slice(3)) : ids.has(r.split(':')[0]);
  SC.clip = { comps: B.bb.comps.filter(c => ids.has(c.id)).map(c => JSON.parse(JSON.stringify(c))), pos: Object.fromEntries([...ids].map(id => [id, [...SC.pos[id]]])), n: Object.fromEntries([...nodi].map(id => [id, [...SC.sch.n[id]]])), f: SC.sch.f.filter(f => dentro(f.a) && dentro(f.b)).map(f => ({ ...f })) };
  return true;
}
function incolla() {
  const cl = SC.clip; if (!cl) return;
  const nuovi = [];
  cambia((bb, pos, sch) => {
    const mappa = {};
    for (const c of cl.comps) { const [x, y] = B.postoLibero(c.type, bb), n = { ...JSON.parse(JSON.stringify(c)), id: nid('c'), x, y, rot: 0, label: B.nuovaEtichetta(c.type, bb) }; mappa[c.id] = n.id; bb.comps.push(n); const p = cl.pos[c.id]; pos[n.id] = [p[0] + 4, p[1] + 4, p[2]]; nuovi.push('c:' + n.id); }
    for (const [id, v] of Object.entries(cl.n)) { const k = nid('n'); mappa['@N:' + id] = '@N:' + k; sch.n[k] = [v[0] + 4, v[1] + 4, ...v.slice(2)]; nuovi.push('n:' + k); }
    const nuovo = r => mappa[r] || mappa[r.split(':')[0]] + ':' + r.split(':').slice(1).join(':');
    for (const f of cl.f) sch.f.push({ id: nid('f'), a: nuovo(f.a), b: nuovo(f.b), ...(f.col ? { col: f.col } : {}) });
  });
  for (const v of Object.values(cl.pos)) { v[0] += 4; v[1] += 4; }
  for (const v of Object.values(cl.n)) { v[0] += 4; v[1] += 4; }
  scegli(nuovi.filter(k => !k.startsWith('c:') || B.bb.comps.some(c => 'c:' + c.id === k)));
}
function scegli(keys) {
  SC.sel = new Set(keys);
  B.seleziona(keys.filter(k => k.startsWith('c:') && k !== 'c:U1').map(k => k.slice(2)));
  disegna();
}
// pannello in alto: proprietà del componente scelto (lo stesso della breadboard), o cosa si può fare
function pannello() {
  const box = $('#sch-prop'); if (!box) return;
  const sel = [...SC.sel], c1 = sel.length === 1 && sel[0].startsWith('c:') && sel[0] !== 'c:U1' && B.bb.comps.find(c => 'c:' + c.id === sel[0]);
  $('#sch-colori').hidden = !sel.some(k => k.startsWith('f:'));
  $('#sch-ruota').disabled = !sel.some(k => k.startsWith('c:') && k !== 'c:U1'); $('#sch-elimina').disabled = !sel.length || (sel.length === 1 && sel[0] === 'c:U1');
  if (c1 && !SC.filo && !SC.posaAlim) { const k = JSON.stringify(c1) + (B.treni && B.treni[c1.id] ? 1 : 0); if (box.dataset.c !== k) { box.dataset.c = k; B.proprieta(box); } return; }
  box.dataset.c = '';
  const t = SC.filo ? 'Filo: clicca un altro piedino, un nodo o un filo (lì nasce un nodo) · Esc o clic sul vuoto annulla'
    : SC.posaAlim ? `${SC.posaAlim === 'GND' ? 'Massa' : '+' + SC.posaAlim}: clicca dove metterla (su un piedino si collega da sola) · Esc annulla`
    : sel.length === 1 && sel[0] === 'c:U1' ? 'U1 NUCLEO-F401RE: trascinala per spostarla. Pallino dei pin mentre il programma gira: rosso = alto, blu = basso (pieno = uscita, vuoto = ingresso), viola = funzione alternativa, verde = analogico'
    : sel.length === 1 && sel[0].startsWith('f:') ? 'Filo: trascina un tratto per spostarlo · doppio clic = nodo · colore dalla tavolozza · Canc elimina'
    : sel.length === 1 && sel[0].startsWith('n:') ? 'Nodo: trascinalo per spostarlo · clic = parte un filo da qui · Maiusc+clic lo toglie (i fili si riuniscono) · Canc elimina'
    : sel.length > 1 ? `${sel.length} elementi scelti · trascina per spostarli · R ruota · Canc elimina · ⌘/Ctrl+C e V copia e incolla`
    : B.bb.comps.some(c => !K.tavola(c)) ? 'Clic su un piedino e clic su un altro = filo · clic sceglie, trascina sposta, R ruota, Canc elimina · rotella = zoom, trascina sul vuoto = sposta la vista'
    : 'Trascina un componente dalla palette qui nello schema, poi collega i piedini: clic su un piedino e clic su un altro. I fili veri sulla breadboard si fanno da soli.';
  if (box.textContent !== t) { const s = document.createElement('span'); s.className = 'muted small'; s.textContent = t; box.replaceChildren(s); }
}
// riga in basso: cosa c'è sotto il mouse
function stato() {
  const el = $('#sch-stato'); if (!el) return;
  let t = SC.msg;
  const h = SC.hover;
  SC.hoverPin = false;
  if (!t && h) {
    if (h.tipo === 'pin' && h.rif.startsWith('@U:')) {
      const s = M.segnaleU1(h.rif.slice(3)); t = `U1 ${s}${K.ARDUINO[s] ? ' · ' + K.ARDUINO[s] : ''}`;
      if (inCorsa() && /^P[A-H]\d+$/.test(s) && typeof pinInfo === 'function') { const i = pinInfo('ABCDEFGH'.indexOf(s[1]), +s.slice(2)); if (i) t += ' — ' + ['ingresso', 'uscita', 'funzione alternativa', 'analogico'][i.mode] + (i.mode < 2 ? `, livello ${i.level ? 'alto' : 'basso'}` : '') + (i.func ? ` (${i.func})` : '') + (i.label ? ` · ${i.label}` : ''); }
      SC.hoverPin = true;
    } else if (h.tipo === 'pin') { const tt = SC.r.term.get(h.rif); t = `${tt.c.label || ''} piedino ${tt.f} — clic per partire con un filo`; }
    else if (h.tipo === 'comp' && h.c) t = `${h.c.label} — ${K.TIPI[h.c.type].nome}` + (h.c.type === 'button' ? ' · clic per premerlo' : h.c.type === 'encoder' ? ' · clic = uno scatto (Maiusc = indietro), rotella per girarlo' : h.c.type === 'pot' ? ' · rotella per girarlo' : K.STRUMENTI.includes(h.c.type) || (B.SENSORI || []).includes(h.c.type) ? ' · doppio clic per il pannello' : '');
    else if (h.tipo === 'comp') t = 'U1 NUCLEO-F401RE — trascinala per spostarla';
    else if (h.tipo === 'filo') t = 'Filo — trascina per spostare il tratto, doppio clic per un nodo';
    else { const n = SC.sch.n[h.id]; t = n && n[2] ? `${n[2] === 'GND' ? 'Massa (GND)' : '+' + n[2]} — trascina per spostarla, clic sulla punta per un filo` : 'Nodo — trascina per spostarlo, clic per un filo, Maiusc+clic per toglierlo'; }
  }
  if (el.textContent !== t) el.textContent = t;
}

// ------------------------------------------------------------------
// Vista: zoom, adatta
function applica() { const v = SC.vista; $('#sch-svg').setAttribute('viewBox', `${v.x * U} ${v.y * U} ${v.w * U} ${v.h * U}`); $('#sch-griglia').setAttribute('opacity', v.w > 260 ? '0' : '1'); }
function adatta() {
  const g = $('#sch-disegno'), svg = $('#sch-svg');
  let b; try { b = g.getBBox(); } catch { return; }
  if (!b.width) return;
  const r = svg.getBoundingClientRect(), ar = r.height / Math.max(1, r.width) || 0.6, m = 30;
  let w = b.width + 2 * m, h = w * ar;
  if (h < b.height + 2 * m) { h = b.height + 2 * m; w = h / ar; }
  SC.vista = { x: (b.x + b.width / 2 - w / 2) / U, y: (b.y + b.height / 2 - h / 2) / U, w: w / U, h: h / U };
  applica();
}
function zoom(f, c) {
  const v = SC.vista; c = c || [v.x + v.w / 2, v.y + v.h / 2];
  const w = Math.min(800, Math.max(12, v.w * f)), h = w * v.h / v.w;
  v.x = c[0] - (c[0] - v.x) * w / v.w; v.y = c[1] - (c[1] - v.y) * h / v.h; v.w = w; v.h = h; applica();
}

// ------------------------------------------------------------------
// Montaggio, mouse e dita
function monta() {
  const box = $('#vista-schema');
  box.innerHTML = `<div class="bb-barra sch-barra">
      <div class="bb-strumento"><button type="button" id="sch-ruota" title="Ruota di 90° (R)">↻ Ruota</button><button type="button" id="sch-elimina" title="Elimina con i suoi fili (Canc)">✕ Elimina</button></div>
      <div class="bb-strumento"><button type="button" id="sch-annulla" title="Annulla (⌘/Ctrl+Z)">↩</button><button type="button" id="sch-ripeti" title="Ripeti (⌘/Ctrl+Y)">↪</button></div>
      <div class="bb-strumento" title="Simboli di massa e di alimentazione: clic qui, poi clic nello schema o su un piedino">${['GND', '5V', '3V3'].map(s => `<button type="button" data-alim="${s}">${s === 'GND' ? '⏚ GND' : '+' + s}</button>`).join('')}</div>
      <div class="bb-strumento"><button type="button" id="sch-zout" title="Zoom indietro (rotella)">−</button><button type="button" id="sch-adatta" title="Adatta alla finestra (F)">Adatta</button><button type="button" id="sch-zin" title="Zoom avanti (rotella)">+</button></div>
      <span id="sch-colori" class="bb-colori" hidden title="Colore del filo scelto">${K.COLORI_FILO.map(c => `<button type="button" data-col="${c}" style="background:${c}" aria-label="colore ${c}"></button>`).join('')}<button type="button" data-col="" title="Colore dello schema">auto</button></span>
      <span class="tabs-sp"></span>
      <button type="button" class="small" id="sch-colbb" title="Fili dello schema con i colori dei fili della breadboard (di nuovo: colore dello schema)">Colori breadboard</button>
      <button type="button" class="small" id="sch-disponi" title="Rimette simboli e fili in automatico (i collegamenti restano)">Disponi</button>
      <button type="button" class="small" id="sch-png" title="Scarica lo schema in PNG (per le relazioni)">PNG</button>
    </div>
    <div id="sch-prop" class="bb-prop sch-prop"></div>
    <div class="sch-wrap"><svg id="sch-svg" xmlns="${NS}">
      <defs><pattern id="sch-punti" width="${U}" height="${U}" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r=".8" fill="var(--sch-punto)"/></pattern>
        <filter id="sch-bagliore" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="3"/></filter></defs>
      <rect id="sch-griglia" x="-50000" y="-50000" width="100000" height="100000" fill="url(#sch-punti)"/>
      <g id="sch-disegno"></g><g id="sch-anteprima"></g><g id="sch-fantasma"></g><rect id="sch-rett" class="sch-riquadro" hidden/>
    </svg></div>
    <div id="sch-avvisi" class="bb-problemi small" hidden></div>
    <div id="sch-stato" class="bb-stato small"></div>`;
  const svg = $('#sch-svg');
  svg.addEventListener('pointerdown', giu);
  svg.addEventListener('pointermove', muovi);
  svg.addEventListener('pointerup', su); svg.addEventListener('pointercancel', su);
  svg.addEventListener('pointerleave', () => { SC.hover = null; stato(); if (!SC.drag) { SC.mouse = null; fantasma(); } });
  svg.addEventListener('contextmenu', ev => ev.preventDefault());
  svg.addEventListener('wheel', ev => {
    ev.preventDefault();
    const m = mondo(ev), h = sotto(m);
    if (h && h.tipo === 'comp' && h.c && h.c.type === 'encoder') { B.scatto(h.id, ev.deltaY > 0 ? 1 : -1); return; }
    if (h && h.tipo === 'comp' && h.c && h.c.type === 'pot') { B.impostaPot(h.c, h.c.opt.pos + (ev.deltaY > 0 ? -0.02 : 0.02)); vivo(performance.now(), true); return; }
    zoom(Math.exp(Math.max(-0.5, Math.min(0.5, ev.deltaY * 0.0015))), m);
  }, { passive: false });
  svg.addEventListener('dblclick', ev => {
    const h = sotto(mondo(ev));
    if (h && h.tipo === 'filo') { let n = null; cambia((bb, pos, sch) => { n = dividi(sch, h.id, h.q); }, false); if (n && SC.sch.n[n.slice(3)]) scegli(['n:' + n.slice(3)]); }
    else if (h && h.tipo === 'comp' && h.c && (K.STRUMENTI.includes(h.c.type) || (B.SENSORI || []).includes(h.c.type))) B.apriPannello(h.id);
  });
  $('#sch-colori').addEventListener('click', ev => { const b = ev.target.closest('[data-col]'); if (!b) return; const ids = [...SC.sel].filter(k => k.startsWith('f:')).map(k => k.slice(2)); cambia((bb, pos, sch) => { for (const f of sch.f) if (ids.includes(f.id)) { if (b.dataset.col) f.col = b.dataset.col; else delete f.col; } }, false); });
  $('#sch-colbb').addEventListener('click', () => cambia((bb, pos, sch) => { if (sch.f.some(f => f.col)) for (const f of sch.f) delete f.col; else coloriBreadboard(bb, sch, M.terminali(bb, pos)); }, false));
  $('#sch-ruota').addEventListener('click', ruotaSel);
  $('#sch-elimina').addEventListener('click', elimina);
  $('#sch-annulla').addEventListener('click', () => B.annulla()); $('#sch-ripeti').addEventListener('click', () => B.ripeti());
  $('#sch-adatta').addEventListener('click', adatta); $('#sch-zin').addEventListener('click', () => zoom(1 / 1.25)); $('#sch-zout').addEventListener('click', () => zoom(1.25));
  box.querySelectorAll('[data-alim]').forEach(b => b.addEventListener('click', () => { if (B.senzaProgetto(true)) return; SC.filo = null; SC.posaAlim = SC.posaAlim === b.dataset.alim ? null : b.dataset.alim; box.querySelectorAll('[data-alim]').forEach(x => x.classList.toggle('on', x.dataset.alim === SC.posaAlim)); pannello(); }));
  // «Disponi»: posizioni e fili di nuovo automatici (i collegamenti restano quelli)
  $('#sch-disponi').addEventListener('click', () => { SC.auto = {}; SC.autoSch = null; SC.cache = new Map(); B.modifica(bb => { delete bb.schema; delete bb.sch; delete bb.schemaFili; }); SC.fatto = false; setTimeout(() => { SC.fatto = true; adatta(); }, 30); });
  $('#sch-png').addEventListener('click', esportaPNG);
  document.addEventListener('keydown', tasti, true);
  new ResizeObserver(() => { if (!SC.fatto && svg.getBoundingClientRect().width > 50 && document.body.dataset.vista === 'schema' && B.caricato) { SC.fatto = true; disegna(); adatta(); } }).observe(svg);
}
function finePosaAlim() { SC.posaAlim = null; document.querySelectorAll('[data-alim]').forEach(x => x.classList.remove('on')); }
const stessoArrivo = h => h && (h.rif || h.tipo === 'filo') && h.rif !== SC.filo.da;
// ---- anteprima del simbolo da posare, attaccata al mouse (o al dito mentre si trascina), sulla griglia
// componente: semitrasparente, ruota con R; massa/alimentazione: se si sta per agganciare a un piedino il piedino si accende e il simbolo va dove andrà davvero
function fantasma() {
  const g = $('#sch-fantasma'); if (!g) return;
  const tipo = B.posa, sig = SC.posaAlim, m = SC.mouse;
  if ((!tipo && !sig) || !m || document.body.dataset.vista !== 'schema' || !B.caricato || (tipo && K.tavola({ type: tipo }))) { if (g.firstChild) g.innerHTML = ''; SC.fantasma = null; return; }
  const x = Math.round(m[0]), y = Math.round(m[1]);
  if (tipo) {
    const rot = CON_SCHERMO.includes(tipo) ? (B.posaRot || 0) & 2 : B.posaRot || 0, chiave = tipo + ':' + x + ':' + y + ':' + rot;
    if (SC.fantasma === chiave) return; SC.fantasma = chiave;
    const c = { id: 'fantasma', type: tipo, opt: opzioni(tipo), label: '' };
    g.innerHTML = `<g class="sch-fantasma" transform="translate(${x * U} ${y * U}) rotate(${rot * 90})">${grafica(c)}</g>`;
    return;
  }
  const h = sotto(m), aggancio = h && (h.tipo === 'pin' || h.tipo === 'nodo' || h.tipo === 'filo');
  if (!h || h.tipo !== 'pin') SC.aggancio = null;
  let q = [x, y], anello = '';
  if (h && h.tipo === 'pin') {
    const t = SC.r && SC.r.term.get(h.rif);
    if (t) {
      if (!SC.aggancio || SC.aggancio.rif !== h.rif) { const term = M.terminali(B.bb, SC.pos); SC.aggancio = { rif: h.rif, q: M.postiSimboli(B.bb, SC.pos, SC.sch, term)(term.get(h.rif), sig) }; }
      q = SC.aggancio.q; const p = M.pulisciPunti([[t.x, t.y], [q[0], t.y], [q[0], q[1]]]);
      anello = `<polyline points="${p.map(z => z[0] * U + ',' + z[1] * U).join(' ')}" class="sch-filo-tmp ok"/><circle cx="${t.x * U}" cy="${t.y * U}" r="6" class="sch-capo ok"/>`;
    }
  } else if (h && (h.tipo === 'nodo' || h.tipo === 'filo')) {
    const p = h.tipo === 'filo' ? h.q : SC.sch.n[h.id]; if (p) { q = [p[0], p[1] + (sig === 'GND' ? 3 : -3)]; anello = `<polyline points="${p[0] * U},${p[1] * U} ${q[0] * U},${q[1] * U}" class="sch-filo-tmp ok"/><circle cx="${p[0] * U}" cy="${p[1] * U}" r="6" class="sch-capo ok"/>`; }
  }
  const chiave = sig + ':' + q.join() + ':' + anello;
  if (SC.fantasma === chiave) return; SC.fantasma = chiave;
  g.innerHTML = anello + `<g class="sch-fantasma${aggancio ? ' aggancio' : ''}">${simboloAlim('fantasma', [q[0], q[1], sig], false)}</g>`;
}

function giu(ev) {
  const svg = $('#sch-svg');
  try { svg.setPointerCapture(ev.pointerId); } catch {}
  SC.dita.set(ev.pointerId, [ev.clientX, ev.clientY]);
  if (SC.dita.size === 2) { const [a, b] = [...SC.dita.values()]; SC.drag = { tipo: 'pizzica', d0: Math.hypot(a[0] - b[0], a[1] - b[1]), v: { ...SC.vista }, c: mondo({ clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 }) }; return; }
  if (ev.button === 1) { SC.drag = { tipo: 'pan', da: [ev.clientX, ev.clientY], v: { ...SC.vista }, mosso: true }; return; }
  if (ev.button === 2) return;
  const m = mondo(ev), h = sotto(m);
  SC.mouse = m;
  if ((B.posa || SC.posaAlim) && ev.pointerType === 'touch') { SC.drag = { tipo: 'posa' }; fantasma(); return; }   // col dito: l'anteprima segue il dito, si posa alzandolo
  if (B.posa) { const t = B.posa; B.annullaComando(); posaQui(t, m); fantasma(); return; }
  if (SC.posaAlim) { const s = SC.posaAlim; finePosaAlim(); posaAlim(s, m, h); fantasma(); return; }
  if (SC.filo) {
    if (stessoArrivo(h)) { const da = SC.filo.da; SC.filo = null; collega(da, h); }
    else { SC.filo = null; anteprima(); pannello(); }
    return;
  }
  if (h && h.tipo === 'pin') { SC.filo = { da: h.rif }; SC.drag = { tipo: 'tira', da: [ev.clientX, ev.clientY] }; SC.bersaglio = null; anteprima(); pannello(); return; }
  if (h && h.tipo === 'nodo' && ev.shiftKey) { cambia((bb, pos, sch) => togliNodo(sch, h.id)); SC.sel.delete('n:' + h.id); return; }
  const parti = (extra = {}) => { SC.drag = { tipo: 'sposta', da: m, ids: [...SC.sel], p0: JSON.parse(JSON.stringify({ pos: SC.pos, n: SC.sch.n })), mosso: false, ...extra }; };
  if (h && (h.tipo === 'nodo' || h.tipo === 'alim')) { if (!SC.sel.has('n:' + h.id)) scegli(['n:' + h.id]); parti({ nodo: h.tipo === 'nodo' || !SC.sch.n[h.id][2] ? h.id : null }); return; }
  if (h && h.tipo === 'comp') {
    const k = 'c:' + h.id;
    if (ev.shiftKey && h.c && h.c.type === 'encoder') { B.scatto(h.id, -1); return; }   // Maiusc+clic sull'encoder: uno scatto indietro
    if (ev.shiftKey || ev.metaKey || ev.ctrlKey) { const s = new Set(SC.sel); if (s.has(k)) s.delete(k); else s.add(k); scegli([...s]); return; }
    if (!SC.sel.has(k)) scegli([k]);
    if (h.c && h.c.type === 'button') B.premi(h.id, true);
    parti({ comp: h.c, shift: ev.shiftKey });
    return;
  }
  if (h && h.tipo === 'filo') { scegli(['f:' + h.id]); SC.drag = { tipo: 'tratto', id: h.id, i: h.i, pts0: SC.cache.get(h.id), pOrig: (SC.sch.f.find(f => f.id === h.id) || {}).p, mosso: false }; return; }
  if (ev.shiftKey) { SC.drag = { tipo: 'rett', da: m }; return; }
  SC.drag = { tipo: 'pan', da: [ev.clientX, ev.clientY], v: { ...SC.vista }, mosso: false };
}
function muovi(ev) {
  if (SC.dita.has(ev.pointerId)) SC.dita.set(ev.pointerId, [ev.clientX, ev.clientY]);
  const d = SC.drag, svg = $('#sch-svg');
  if (d && d.tipo === 'pizzica') { const [a, b] = [...SC.dita.values()]; if (!b) return; SC.vista = { ...d.v }; zoom(d.d0 / Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1])), d.c); return; }
  if (d && d.tipo === 'pan') { if (Math.hypot(ev.clientX - d.da[0], ev.clientY - d.da[1]) > 3) d.mosso = true; const r = svg.getBoundingClientRect(), k = SC.vista.w / r.width; SC.vista.x = d.v.x - (ev.clientX - d.da[0]) * k; SC.vista.y = d.v.y - (ev.clientY - d.da[1]) * k; applica(); return; }
  const m = mondo(ev);
  SC.mouse = m;
  if (B.posa || SC.posaAlim || SC.fantasma) fantasma();
  if (d && d.tipo === 'posa') return;
  if (!d || d.tipo === 'tira') {
    const h = sotto(m);
    SC.hover = h; stato();
    svg.classList.toggle('sul-pin', !!(h && (h.tipo === 'pin' || h.tipo === 'nodo')));
    if (SC.filo) { SC.bersaglio = stessoArrivo(h) ? h : null; if (!SC.raf) SC.raf = requestAnimationFrame(() => { SC.raf = 0; anteprima(); }); }
    return;
  }
  if (d.tipo === 'rett') { const r = $('#sch-rett'), x = Math.min(d.da[0], m[0]), y = Math.min(d.da[1], m[1]); r.hidden = false; r.setAttribute('x', x * U); r.setAttribute('y', y * U); r.setAttribute('width', Math.abs(m[0] - d.da[0]) * U); r.setAttribute('height', Math.abs(m[1] - d.da[1]) * U); d.a = m; return; }
  if (d.tipo === 'sposta') {
    const dx = Math.round(m[0] - d.da[0]), dy = Math.round(m[1] - d.da[1]);
    if (!d.mosso && !dx && !dy) return;
    if (!d.mosso && d.comp && d.comp.type === 'button') B.premi(d.comp.id, false);
    d.mosso = true;
    for (const k of d.ids) { if (k.startsWith('c:')) { const p = d.p0.pos[k.slice(2)]; if (p) SC.pos[k.slice(2)] = [p[0] + dx, p[1] + dy, p[2]]; } else if (k.startsWith('n:')) { const n = d.p0.n[k.slice(2)]; if (n) SC.sch.n[k.slice(2)] = [n[0] + dx, n[1] + dy, ...n.slice(2)]; } }
    ridisegnaPresto(); return;
  }
  if (d.tipo === 'tratto') {
    const p = d.pts0; if (!p || d.i >= p.length - 1) return;
    const orizz = p[d.i][1] === p[d.i + 1][1], c = Math.round(orizz ? m[1] : m[0]);
    if (c === (orizz ? p[d.i][1] : p[d.i][0]) && !d.mosso) return;
    const nuovo = M.spostaTratto(p, d.i, c);
    if (nuovo.length > K.MAX_PIEGHE + 2 || passaSopra(nuovo)) return;   // non sopra la scheda o i simboli
    d.mosso = true; d.pts = nuovo; const f = SC.sch.f.find(f => f.id === d.id); if (f) f.p = nuovo; ridisegnaPresto();
  }
}
// il percorso passa sopra un simbolo o sopra la scheda?
function passaSopra(p) {
  const muri = SC.r.strade.muri;
  for (let i = 1; i < p.length; i++) { const [a, b] = [p[i - 1], p[i]], n = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])), sx = Math.sign(b[0] - a[0]), sy = Math.sign(b[1] - a[1]); for (let j = 0; j <= n; j++) if (muri.has((a[0] + sx * j) + ',' + (a[1] + sy * j))) return true; }
  return false;
}
function ridisegnaPresto() { if (SC.raf2) return; SC.raf2 = requestAnimationFrame(() => { SC.raf2 = 0; SC.temp = true; try { disegna(); } finally { SC.temp = false; } }); }
function su(ev) {
  SC.dita.delete(ev.pointerId);
  const d = SC.drag; SC.drag = null;
  if (!d || d.tipo === 'pizzica') return;
  if (d.tipo === 'posa') {       // dito alzato: si posa dove c'è l'anteprima
    const m = SC.mouse || mondo(ev), h = sotto(m);
    if (B.posa) { const t = B.posa; B.annullaComando(); posaQui(t, m); } else if (SC.posaAlim) { const s = SC.posaAlim; finePosaAlim(); posaAlim(s, m, h); }
    SC.mouse = null; fantasma(); return;
  }
  if (SC.raf2) { cancelAnimationFrame(SC.raf2); SC.raf2 = 0; }
  if (d.tipo === 'pan') { if (!d.mosso && SC.sel.size) scegli([]); return; }
  if (d.tipo === 'tira') {   // premuto su un piedino e lasciato su un altro: filo fatto; se no resta in corso (clic e clic)
    const h = sotto(mondo(ev));
    if (SC.filo && Math.hypot(ev.clientX - d.da[0], ev.clientY - d.da[1]) > 6 && stessoArrivo(h)) { const da = SC.filo.da; SC.filo = null; collega(da, h); }
    return;
  }
  if (d.tipo === 'rett') {
    $('#sch-rett').hidden = true; if (!d.a) return;
    const x0 = Math.min(d.da[0], d.a[0]), x1 = Math.max(d.da[0], d.a[0]), y0 = Math.min(d.da[1], d.a[1]), y1 = Math.max(d.da[1], d.a[1]), ks = [];
    for (const c of B.bb.comps) if (SC.pos[c.id] && !K.tavola(c)) { const q = M.ingombro(c, SC.pos[c.id]); if (q[0] >= x0 && q[2] <= x1 && q[1] >= y0 && q[3] <= y1) ks.push('c:' + c.id); }
    for (const [id, n] of Object.entries(SC.sch.n)) if (n[0] >= x0 && n[0] <= x1 && n[1] >= y0 && n[1] <= y1) ks.push('n:' + id);
    scegli(ks); return;
  }
  if (d.tipo === 'sposta') {
    if (!d.mosso) {
      if (d.comp && d.comp.type === 'button') B.premi(d.comp.id, false);
      else if (d.comp && d.comp.type === 'encoder') B.scatto(d.comp.id, d.shift ? -1 : 1);
      else if (d.nodo) { SC.filo = { da: '@N:' + d.nodo }; SC.bersaglio = null; anteprima(); pannello(); }
      return;
    }
    const pos = SC.pos, n = SC.sch.n;
    SC.pos = d.p0.pos; SC.sch.n = d.p0.n;     // la modifica vera parte dallo stato di prima (così si annulla)
    cambia((bb, p, sch) => { for (const k of d.ids) { if (k.startsWith('c:') && pos[k.slice(2)]) p[k.slice(2)] = pos[k.slice(2)]; if (k.startsWith('n:') && n[k.slice(2)]) sch.n[k.slice(2)] = n[k.slice(2)]; } }, false);
    return;
  }
  if (d.tipo === 'tratto' && d.mosso) {
    const f = SC.sch.f.find(f => f.id === d.id); if (f) { if (d.pOrig) f.p = d.pOrig; else delete f.p; }   // la modifica vera parte dallo stato di prima
    cambia((bb, pos, sch) => { const g = sch.f.find(x => x.id === d.id); if (g) g.p = d.pts; }, false);
  }
}
function tasti(ev) {
  if (document.body.dataset.vista !== 'schema') return;
  const t = ev.target; if (t && t.closest && t.closest('input, textarea, select, [contenteditable], .cm-editor') || document.querySelector('dialog[open]')) return;
  const k = ev.key.toLowerCase(), mod = ev.ctrlKey || ev.metaKey, ferma = () => { ev.preventDefault(); ev.stopImmediatePropagation(); };
  if (mod && k === 'c') { if (copia()) ferma(); }
  else if (mod && k === 'v') { if (SC.clip) { ferma(); incolla(); } }
  else if (mod && k === 'd') { ferma(); if (copia()) incolla(); }
  else if (mod && k === 'a') { ferma(); scegli([...B.bb.comps.filter(c => !K.tavola(c)).map(c => 'c:' + c.id), ...Object.keys(SC.sch.n).map(id => 'n:' + id)]); }
  else if (mod || ev.altKey) return;
  else if (k === 'r') { ferma(); if (B.posa) { B.posaRot = ((B.posaRot || 0) + 1) % 4; fantasma(); } else ruotaSel(); }
  else if (k === 'f') { ferma(); adatta(); }
  else if (k === 'delete' || k === 'backspace') { ferma(); elimina(); }
  else if (k === 'escape') { ferma(); if (B.posa) { B.annullaComando(); fantasma(); } else if (SC.posaAlim) { finePosaAlim(); fantasma(); pannello(); } else if (SC.filo) { SC.filo = null; anteprima(); pannello(); } else if (SC.sel.size) scegli([]); }
  else if (k === 'w' || k === 'm' || k === 'c') ferma();   // sono comandi della breadboard: qui il filo parte cliccando un piedino
}
async function esportaPNG() {
  const svg = $('#sch-svg').cloneNode(true), b = $('#sch-disegno').getBBox(), m = 30;
  svg.querySelector('#sch-griglia').remove(); svg.querySelector('#sch-anteprima').remove(); svg.querySelectorAll('.sch-riquadro').forEach(x => x.remove());
  const W = 2400, H = Math.round(W * (b.height + 2 * m) / (b.width + 2 * m));
  svg.setAttribute('viewBox', `${b.x - m} ${b.y - m} ${b.width + 2 * m} ${b.height + 2 * m}`);
  svg.setAttribute('width', W); svg.setAttribute('height', H);
  // colori fissi del tema chiaro, su fondo bianco come un foglio
  svg.setAttribute('style', '--sch-carta:#fff;--sch-blocco:#fffbe0;--sch-bordo:#8b1a1a;--sch-filo:#2e7d32;--sch-testo:#4a2c10;--sch-punto:#fff;background:#fff');
  svg.insertAdjacentHTML('afterbegin', `<rect x="${b.x - m}" y="${b.y - m}" width="${b.width + 2 * m}" height="${b.height + 2 * m}" fill="#fff"/><style>.sch-filo{fill:none;stroke:var(--sch-filo);stroke-width:1.6;stroke-linejoin:round}.sch-giunz,.sch-nodo{fill:var(--sch-filo)}.sch-pin{fill:#fff;stroke:var(--sch-bordo);stroke-width:1}text{font-family:sans-serif}</style>`);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  cv.getContext('2d').drawImage(img, 0, 0, W, H);
  URL.revokeObjectURL(url);
  const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `schema-${(S.selId || 'progetto').replace(/[^\w\- ]/g, '_')}.png`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  SC.ultimoPNG = { w: W, h: H, byte: blob.size };
  return SC.ultimoPNG;
}
monta();
// sincronizzato con la breadboard: si ridisegna quando cambia il circuito (se la vista è aperta, se no quando si apre)
window.addEventListener('bb-cambiato', () => { SC.sporco = true; SC.ctrl = null; if (document.body.dataset.vista === 'schema' && !SC.drag) { SC.sporco = false; disegna(); } });
window.addEventListener('sv-vista', e => {
  if (e.detail !== 'schema') { SC.filo = null; return; }
  SC.sporco = false; disegna();
  setTimeout(() => { if (!SC.fatto && B.caricato) { SC.fatto = true; adatta(); } }, 30);
  if (B.pannello) B.apriPannello(B.pannello);   // il pannello dello strumento aperto passa nello schema
});
// a ogni fotogramma (app.js chiama bbFrame): le parti vive dello schema
const frameBB = window.bbFrame;
window.bbFrame = () => { frameBB(); if (document.body.dataset.vista !== 'schema') return; if ((SC.sporco || SC.proj !== B.caricato) && B.caricato && !SC.drag) { SC.sporco = false; disegna(); if (!SC.fatto) { SC.fatto = true; adatta(); } } vivo(performance.now()); };
// posa dalla palette trascinando sullo schema (breadboard.js chiama questa quando la vista è lo schema)
function posa(tipo, cx, cy) {
  if (B.senzaProgetto(true)) return true;
  const r = $('#sch-svg').getBoundingClientRect();
  if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return false;
  posaQui(tipo, mondo({ clientX: cx, clientY: cy }));
  queueMicrotask(fantasma);      // chi ha chiamato finisce il comando subito dopo: poi l'anteprima sparisce
  return true;
}
window.SVschema = { SC, M, disegna, adatta, esportaPNG, posa, scegli, sotto, mondo, puntoDi };
