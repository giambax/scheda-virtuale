'use strict';
// term-seriale.js — terminale semplice per il monitor seriale (vista Testo).
// Interpreta: \r (cursore a inizio riga, il testo dopo sovrascrive), \n e \r\n (a capo), \b, \t,
// ESC[K / ESC[0K / ESC[1K / ESC[2K (cancella riga), ESC[2J / ESC[3J (pulisce lo schermo),
// ESC[nC / ESC[nD (cursore a destra/sinistra); le altre sequenze ESC[…lettera (colori ecc.) si ignorano.
// Una sequenza spezzata fra due pezzi (chunk) si completa col pezzo dopo (stato in this.st / this.par).
// Il modello non tocca il DOM: write() restituisce le righe cambiate (toccate) e quelle sparite (rimosse).
class TermSeriale {
  constructor(maxRighe = 4000) { this.max = maxRighe; this.reset(); }
  reset() { this.lines = [this.nuova()]; this.col = 0; this.st = 0; this.par = ''; }
  nuova() { return { t: [], k: [], ms: 0 }; }
  get riga() { return this.lines[this.lines.length - 1]; }
  put(ch, cls, ms) {
    const r = this.riga;
    while (r.t.length < this.col) { r.t.push(' '); r.k.push(''); }
    r.t[this.col] = ch; r.k[this.col] = cls || ''; r.ms = ms;
    this.col++;
  }
  // testo: stringa; cls: classe del pezzo (es. 'pf'); ms: ora del pezzo. Ritorna { toccate: Set<riga>, rimosse: [riga] }
  write(testo, cls = '', ms = 0) {
    const toccate = new Set([this.riga]);
    const rimosse = [];
    for (const ch of testo) {
      const o = ch.charCodeAt(0);
      if (this.st === 1) {                       // dopo ESC
        if (ch === '[') { this.st = 2; this.par = ''; } else this.st = 0;   // altre sequenze a 2 caratteri: ignorate
        continue;
      }
      if (this.st === 2) {                       // dentro ESC[ … : parametri 0x30-0x3F, intermedi 0x20-0x2F, finale 0x40-0x7E
        if (o >= 0x20 && o <= 0x3F && this.par.length < 32) { this.par += ch; continue; }
        this.st = 0;
        if (o >= 0x40 && o <= 0x7E) { this.csi(ch, toccate, rimosse); continue; }
        // carattere inatteso: la sequenza è rotta, lo tratto come testo normale
      }
      if (ch === '\x1b') { this.st = 1; continue; }
      if (ch === '\n') {
        this.lines.push(this.nuova()); this.col = 0;
        const r = this.riga; toccate.add(r);
        while (this.lines.length > this.max) { const v = this.lines.shift(); toccate.delete(v); rimosse.push(v); }
      }
      else if (ch === '\r') this.col = 0;
      else if (ch === '\b') this.col = Math.max(0, this.col - 1);
      else if (ch === '\t') { do this.put(' ', cls, ms); while (this.col % 8); }
      else if (o < 0x20 || o === 0x7f) continue;   // BEL e altri controlli: niente
      else this.put(ch, cls, ms);
      toccate.add(this.riga);
    }
    return { toccate, rimosse };
  }
  csi(fin, toccate, rimosse) {
    const n = parseInt(this.par, 10), r = this.riga;
    if (fin === 'K') {
      const m = this.par === '' ? 0 : n;
      if (m === 0) { r.t.length = Math.min(r.t.length, this.col); r.k.length = r.t.length; }
      else if (m === 1) for (let i = 0; i <= this.col && i < r.t.length; i++) { r.t[i] = ' '; r.k[i] = ''; }
      else if (m === 2) { r.t = []; r.k = []; }
      toccate.add(r);
    } else if (fin === 'J' && (n === 2 || n === 3)) {
      for (const l of this.lines) { toccate.delete(l); rimosse.push(l); }
      this.lines = [this.nuova()]; this.col = 0; toccate.add(this.riga);
    } else if (fin === 'C') this.col += isNaN(n) || n < 1 ? 1 : n;
    else if (fin === 'D') this.col = Math.max(0, this.col - (isNaN(n) || n < 1 ? 1 : n));
  }
  // righe come testo (senza codici), come appare a schermo; stamp(riga) opzionale per l'ora
  testo(stamp) {
    return this.lines.map(l => (stamp && l.t.length ? stamp(l) : '') + l.t.join('')).join('\n');
  }
}
if (typeof module !== 'undefined') module.exports = { TermSeriale };
