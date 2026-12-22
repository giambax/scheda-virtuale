// layout.js — il "banco di lavoro" (24/11/2026, tappa A): cassetto dei progetti (☰), pannello a schede in
// basso che si alza, si abbassa e si ridimensiona, tema scuro/chiaro, giro guidato al primo avvio.
// Usa $, showTab di app.js. Le preferenze stanno in localStorage (solo comodità di chi guarda).
const ls = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const root = document.documentElement;
// valore di "sv-tour" quando il giro è stato visto: cambiandolo, il giro nuovo parte una volta anche per chi aveva visto il vecchio
const VERSIONE_GIRO = 'fatto2';

// altezza della barra in alto (va a capo su schermi stretti)
const top = document.querySelector('header.top');
const misuraTop = () => root.style.setProperty('--top-h', top.getBoundingClientRect().height + 'px');
new ResizeObserver(misuraTop).observe(top);
misuraTop();

// ------------------------------------------------------------------
// Cassetto: progetti, account, zip, condividi, esercizio
const cassetto = document.getElementById('cassetto');
export function cassettoAperto(v) {
  document.body.classList.toggle('cassetto-aperto', v);
  document.getElementById('btn-cassetto').classList.toggle('on', v);
}
document.getElementById('btn-cassetto').addEventListener('click', () => cassettoAperto(!document.body.classList.contains('cassetto-aperto')));
document.addEventListener('pointerdown', e => {
  if (!document.body.classList.contains('cassetto-aperto')) return;
  if (cassetto.contains(e.target) || e.target.closest('#btn-cassetto') || e.target.closest('dialog') || e.target.closest('.tour-card')) return;
  cassettoAperto(false);
});
// scelto un progetto dall'elenco: il cassetto si chiude
document.getElementById('projlist').addEventListener('click', e => { if (e.target.closest('.proj')) setTimeout(() => cassettoAperto(false), 120); });
// nessun progetto ancora: si apre da solo
setTimeout(() => { if ((typeof S === 'undefined' || !S.selId) && !card && ls.get('sv-tour') === VERSIONE_GIRO) cassettoAperto(true); }, 1500);

// ------------------------------------------------------------------
// Pannello in basso
const MIN = 120;
// telefono: il pannello è un foglio dal basso che si ferma chiuso, a metà o a tutta altezza (mobile.css)
const TEL = matchMedia('(max-width: 760px), (max-height: 520px)');
const spazio = () => window.innerHeight - (parseFloat(root.style.getPropertyValue('--top-h')) || 54);
const pannelloH = () => parseInt(getComputedStyle(root).getPropertyValue('--pannello-h')) || 300;
// tablet in orizzontale (punto I, iPad 1180×820): il pannello va di lato, così il banco resta alto
const LATO = matchMedia('(orientation: landscape) and (min-width: 1000px) and (max-height: 1000px) and (min-height: 521px) and (pointer: coarse)');
const lato = () => { document.body.classList.toggle('pannello-lato', LATO.matches); window.dispatchEvent(new Event('resize')); };
LATO.addEventListener('change', lato);
lato();
const pannelloW = () => parseInt(getComputedStyle(root).getPropertyValue('--pannello-w')) || 380;
function impostaW(w) {
  w = Math.max(260, Math.min(Math.round(window.innerWidth * 0.6), Math.round(w)));
  root.style.setProperty('--pannello-w', w + 'px');
  ls.set('sv-pannello-w', String(w));
}
function impostaH(h) {
  h = Math.max(TEL.matches ? 60 : MIN, Math.min(Math.round(TEL.matches ? spazio() : window.innerHeight * 0.8), Math.round(h)));
  root.style.setProperty('--pannello-h', h + 'px');
  ls.set('sv-pannello-h', String(h));
}
export function pannelloChiuso(v) {
  document.body.classList.toggle('pannello-chiuso', v);
  document.getElementById('pannello-su').textContent = v ? '▴' : '▾';
  ls.set('sv-pannello-chiuso', v ? '1' : '');
  window.dispatchEvent(new Event('resize'));
}
{
  const h = +ls.get('sv-pannello-h');
  if (h) impostaH(h);
  const w = +ls.get('sv-pannello-w');
  if (w) impostaW(w);
  pannelloChiuso(ls.get('sv-pannello-chiuso') === '1');
  const man = document.getElementById('pannello-maniglia');
  man.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { man.setPointerCapture(e.pointerId); } catch {}
    man.classList.add('attiva');
    if (document.body.classList.contains('pannello-chiuso')) { pannelloChiuso(false); impostaH(TEL.matches ? 60 : MIN); }   // sul telefono parte dalla linguetta
    const y0 = e.clientY, h0 = pannelloH(), x0 = e.clientX, w0 = pannelloW();
    const muovi = ev => LATO.matches ? impostaW(w0 + (x0 - ev.clientX)) : impostaH(h0 + (y0 - ev.clientY));
    const fine = ev => {
      man.classList.remove('attiva'); man.removeEventListener('pointermove', muovi);
      if (TEL.matches) {   // si ferma alla posizione più vicina (un tocco senza trascinare: chiuso ↔ metà)
        const h = pannelloH(), mosso = Math.abs((ev.clientY ?? y0) - y0) > 6;
        if (!mosso) foglio(h0 > MIN + 10 && !document.body.classList.contains('pannello-chiuso') ? 'chiuso' : 'meta');
        else foglio(h < spazio() * 0.25 ? 'chiuso' : h < spazio() * 0.75 ? 'meta' : 'intero');
      }
      window.dispatchEvent(new Event('resize'));
    };
    man.addEventListener('pointermove', muovi);
    man.addEventListener('pointerup', fine, { once: true });
    man.addEventListener('pointercancel', fine, { once: true });
  });
  man.addEventListener('dblclick', () => { if (!TEL.matches) pannelloChiuso(!document.body.classList.contains('pannello-chiuso')); });
  document.getElementById('pannello-su').addEventListener('click', () => pannelloChiuso(!document.body.classList.contains('pannello-chiuso')));
  // una scheda cliccata con il pannello chiuso lo riapre (sul telefono a metà schermo)
  document.querySelectorAll('#pannello .tab').forEach(t => t.addEventListener('click', () => { if (document.body.classList.contains('pannello-chiuso')) { if (TEL.matches) foglio('meta'); else pannelloChiuso(false); } }));
  // sul telefono si parte con il foglio chiuso: il banco si vede tutto
  if (TEL.matches && ls.get('sv-foglio') !== 'aperto') pannelloChiuso(true);
  // scheda salvata che non c'è più (es. "breadboard", ora al centro)
  if (!document.querySelector('#pannello .tab.active:not([hidden])')) showTab('code');
}

// foglio del telefono: 'chiuso' | 'meta' | 'intero'
export function foglio(stato) {
  if (stato === 'chiuso') { pannelloChiuso(true); ls.set('sv-foglio', ''); return; }
  root.style.setProperty('--pannello-h', Math.round(stato === 'intero' ? spazio() : spazio() * 0.5) + 'px');
  ls.set('sv-foglio', 'aperto');
  pannelloChiuso(false);
}

// ------------------------------------------------------------------
// Tema
const bTema = document.getElementById('btn-tema');
const tema = () => root.dataset.theme === 'light' ? 'light' : 'dark';
bTema.textContent = tema() === 'dark' ? 'Tema chiaro' : 'Tema scuro';
bTema.addEventListener('click', () => {
  const t = tema() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = t; ls.set('sv-tema', t);
  bTema.textContent = t === 'dark' ? 'Tema chiaro' : 'Tema scuro';
});

// ------------------------------------------------------------------
// Giro guidato al primo avvio (fase Q2: l'interfaccia di oggi), riapribile da «Guida rapida» nel cassetto o dalla guida «?».
// el: elenco di selettori, vale il primo che si vede; cassetto: il passo mostra un pulsante dentro il cassetto ☰.
const PASSI = [
  { el: ['#palette'], t: 'Componenti', p: 'Per prima cosa serve un progetto: «＋ Nuovo progetto» al centro (o nel menu ☰). Poi la palette a sinistra ha 10 gruppi (componenti di base, breadboard, LED e diodi, display, transistor, pulsanti ed encoder, motori, sensori, memorie, strumenti da banco) e la casella «Cerca componente». Trascina un componente sulla breadboard o cliccalo e poi clicca dove posarlo: R lo ruota.' },
  { el: ['#bb-preset'], t: 'Preset del banco', p: '▦ Preset: parti da una breadboard già collegata a 3V3/5V e GND, da tre breadboard unite… oppure salva il tuo banco come preset (anche con il codice) e ritrovalo dopo.' },
  { el: ['#bb-svg'], t: 'Fili', p: 'Clicca un foro o un pin della Nucleo, poi l\'arrivo: il filo si fa da solo a 90°, rosso per 5V/3V3, nero per GND. W parte dal foro sotto il mouse, Esc annulla. I nomi dei pin restano leggibili sopra i fili.' },
  { el: ['#sel-esempio'], cassetto: true, t: 'Progetti ed esempi', p: 'Nel menu ☰: ＋ Nuovo, ＋ Da esempio… (15 progetti pronti con codice e circuito montato: LED e pulsante, timer, display, encoder, servo, ADC, UART, I2C, SPI…), 📁 Cartella e 🗜 Zip del progetto CubeIDE, 📂 Collega una cartella per lavorare sui file del disco.' },
  { el: ['#btn-cubeide', '#cassetto .carica'], cassetto: true, t: 'CubeIDE e scheda vera', p: '⬇ Per CubeIDE scarica il progetto pronto da importare in STM32CubeIDE (File › Import › Existing Projects). ⬆ Sulla scheda… carica sulla Nucleo vera il .elf compilato da CubeIDE.' },
  { el: ['#btn-classi'], cassetto: true, t: 'Classi, condividi ed esercizi', p: '🎓 Classi: entra con il codice del prof e consegna gli esercizi. Con un progetto aperto ci sono anche 🔗 Condividi (un link con una copia) e 📝 Esercizio.' },
  { el: ['#btn-run'], t: 'Avvia', p: 'Compila e accende la scheda virtuale: LED e display della breadboard si accendono con le correnti vere, i pulsanti si premono con il mouse. Pausa, Stop, Reset e velocità sono accanto.' },
  { el: ['#btn-debug'], t: 'Debug passo passo', p: 'Si ferma sulla prima riga di main(): breakpoint con un clic sul numero di riga, F10 passo, F11 entra, ⇧F11 esci; variabili, registri e stack nella scheda Variabili.' },
  { el: ['#pannello .tab[data-tab="scope"]'], t: 'Segnali, seriale, registro', p: 'Nel pannello in basso: Segnali (analizzatore logico, anche I2C/SPI), Seriale (anche 🔌 la scheda vera via USB), Registro con gli avvisi del laboratorio, Pin.' },
  { el: ['#btn-bug'], t: 'Segnala', p: 'Qualcosa non va? 🐞 Segnala manda la descrizione (e, se vuoi, il progetto) a chi cura il sito.' },
  { el: ['#btn-help'], t: 'Guida', p: '? apre la guida completa, con la ricerca: come si fa ogni cosa, le scorciatoie e cosa il simulatore non può fare. Da lì puoi rifare questo giro.' },
];
// col dito (telefono, tablet) gli stessi passi spiegati per il tocco
const PASSI_TOCCO = [
  { el: ['#btn-componente', '#palette'], t: 'Componenti', p: 'Per prima cosa serve un progetto: «＋ Nuovo progetto» al centro (o nel menu ☰). Tocca ＋ Componente (sul tablet la colonna a sinistra): 10 gruppi e la ricerca. Scegli un componente e tocca la breadboard; ↻ nella barretta in basso lo ruota.' },
  { el: ['#bb-preset'], t: 'Preset del banco', p: '▦ Preset: breadboard già collegata a 3V3/5V e GND, tre breadboard unite… o il tuo banco salvato come preset.' },
  { el: ['#bb-svg'], t: 'Fili e vista', p: 'Tocca un foro o un pin della Nucleo, poi l\'arrivo: il filo si fa da solo. Due dita: zoom e spostamento. Tieni premuto un componente per ruotarlo, copiarlo o eliminarlo.' },
  { el: ['#sel-esempio'], cassetto: true, t: 'Progetti ed esempi', p: 'Nel menu ☰: ＋ Nuovo, ＋ Da esempio… (15 progetti pronti con il circuito montato), 🗜 Zip del progetto CubeIDE, 🎓 Classi.' },
  { el: ['#btn-run'], t: 'Avvia', p: 'Compila e fa partire la scheda virtuale. Reset, Debug e velocità sono nel menu ⋯.' },
  { el: ['#pannello .tab[data-tab="scope"]'], t: 'Segnali e seriale', p: 'Nel foglio in basso (trascinalo in su): Codice, Seriale, Segnali, Registro, Pin.' },
  { el: ['#btn-help', '#btn-altro'], t: 'Guida', p: '? apre la guida completa con la ricerca; da lì puoi rifare questo giro.' },
];
const passi = () => document.body.classList.contains('tocco') || matchMedia('(pointer: coarse)').matches ? PASSI_TOCCO : PASSI;
const visibile = e => e && e.offsetParent !== null && e.getClientRects().length > 0;
let luce = null, card = null, passo = 0, attesa = null;
function chiudiTour() { clearTimeout(attesa); luce?.remove(); card?.remove(); luce = card = null; ls.set('sv-tour', VERSIONE_GIRO); cassettoAperto(typeof S === 'undefined' || !S.selId); }
function mostra(i) {
  passo = i;
  const P_ = passi(), s = P_[i];
  const cambia = !!s.cassetto !== document.body.classList.contains('cassetto-aperto');
  cassettoAperto(!!s.cassetto);
  if (!luce) { luce = document.createElement('div'); luce.className = 'tour-luce'; document.body.append(luce); }
  if (!card) { card = document.createElement('div'); card.className = 'tour-card'; card.setAttribute('role', 'dialog'); document.body.append(card); }
  card.replaceChildren();
  const h = document.createElement('h3'); h.textContent = `${i + 1}. ${s.t}`;
  const p = document.createElement('p'); p.textContent = s.p;
  const bar = document.createElement('div'); bar.className = 'right';
  const n = document.createElement('span'); n.className = 'passo muted small'; n.textContent = `${i + 1} di ${P_.length}`;
  const b = (txt, cls, fn) => { const x = document.createElement('button'); x.type = 'button'; x.className = cls; x.textContent = txt; x.addEventListener('click', fn); return x; };
  bar.append(n, b('Salta', 'ghost small', chiudiTour));
  if (i > 0) bar.append(b('Indietro', 'small', () => mostra(i - 1)));
  bar.append(b(i < P_.length - 1 ? 'Avanti' : 'Fine', 'primary small', () => i < P_.length - 1 ? mostra(i + 1) : chiudiTour()));
  card.append(h, p, bar);
  // il cassetto scorre: si misura quando è fermo
  clearTimeout(attesa);
  if (cambia) { card.style.visibility = luce.style.visibility = 'hidden'; attesa = setTimeout(() => posiziona(s), 300); }
  else posiziona(s);
}
function posiziona(s) {
  if (!card) return;
  card.style.visibility = luce.style.visibility = '';
  const t = s.el.map(x => document.querySelector(x)).find(visibile) || null;
  card.dataset.el = t ? s.el.find(x => document.querySelector(x) === t) : '';
  if (t && t.scrollIntoView) t.scrollIntoView({ block: 'nearest' });
  const r = t ? t.getBoundingClientRect() : { left: innerWidth / 2 - 40, top: innerHeight / 2 - 40, width: 80, height: 80, right: innerWidth / 2 + 40, bottom: innerHeight / 2 + 40 };
  Object.assign(luce.style, { left: r.left - 4 + 'px', top: r.top - 4 + 'px', width: r.width + 8 + 'px', height: r.height + 8 + 'px' });
  // la scheda accanto all'elemento, dentro lo schermo
  const cw = card.offsetWidth, ch = card.offsetHeight;
  let x = r.right + 14, y = r.top;
  if (x + cw > innerWidth - 8) x = Math.max(8, r.left - cw - 14);
  if (x < 8 || r.width > innerWidth * 0.5) { x = Math.min(innerWidth - cw - 8, Math.max(8, r.left + 20)); y = r.bottom + 14 > innerHeight - ch - 8 ? Math.max(8, r.top + 20) : r.bottom + 14; }
  card.style.left = x + 'px'; card.style.top = Math.min(innerHeight - ch - 8, Math.max(8, y)) + 'px';
}
export function tour() { cassettoAperto(false); mostra(0); }
document.addEventListener('keydown', e => { if (card && e.key === 'Escape') chiudiTour(); });
window.addEventListener('resize', () => { if (card) mostra(passo); });
document.getElementById('btn-tour').addEventListener('click', () => { cassettoAperto(false); tour(); });
// ------------------------------------------------------------------
// Vista al centro: Breadboard o Scheda e dispositivi (Nucleo disegnata, Dispositivi, interrupt).
// Una sola delle due al centro; la scelta resta per progetto (e come ultima scelta in generale).
// La simulazione non si ferma: tutte e due si aggiornano anche quando non si vedono.
const chiaveVista = () => 'sv-vista:' + ((typeof S !== 'undefined' && S.selId) || '');
const VISTE = ['breadboard', 'schema', 'scheda'];
export function vista(v, salva = true) {
  if (!VISTE.includes(v)) v = 'breadboard';
  document.getElementById('pane-breadboard').hidden = v !== 'breadboard';
  document.getElementById('vista-schema').hidden = v !== 'schema';
  document.getElementById('vista-scheda').hidden = v !== 'scheda';
  document.querySelectorAll('.vista-btn').forEach(b => { b.classList.toggle('on', b.dataset.vista === v); b.setAttribute('aria-selected', b.dataset.vista === v); });
  document.body.dataset.vista = v;
  if (salva) { ls.set(chiaveVista(), v); ls.set('sv-vista', v); }
  if (typeof S !== 'undefined') S.dirty = true;
  window.dispatchEvent(new Event('resize'));
  window.dispatchEvent(new CustomEvent('sv-vista', { detail: v }));
}
document.querySelectorAll('.vista-btn').forEach(b => b.addEventListener('click', () => vista(b.dataset.vista)));
let progettoVista = null;
setInterval(() => { const id = typeof S !== 'undefined' && S.selId; if (id !== progettoVista) { progettoVista = id; vista(ls.get(chiaveVista()) || ls.get('sv-vista') || 'breadboard', false); } }, 300);
vista(ls.get('sv-vista') || 'breadboard', false);
// V = cambia vista (B no: è già il pulsante B1 della scheda; non mentre si scrive o con una finestra aperta)
document.addEventListener('keydown', e => {
  const t = e.target;
  if (e.ctrlKey || e.metaKey || e.altKey || (t && t.closest && t.closest('input, textarea, select, [contenteditable], .cm-editor'))) return;
  if (document.querySelector('dialog[open]') || card) return;
  const k = e.key.toLowerCase();
  if (k === 'v' && !e.repeat) { e.preventDefault(); vista(VISTE[(VISTE.indexOf(document.body.dataset.vista) + 1) % VISTE.length]); }
});

window.SVlayout = { tour, cassettoAperto, pannelloChiuso, impostaH, vista, foglio };
// primo avvio: si aspetta che il sito sia pronto e che non ci sia una finestra aperta (nome, accesso): sotto una finestra
// il giro non si vedrebbe e non si potrebbe cliccare
if (ls.get('sv-tour') !== VERSIONE_GIRO && !document.body.classList.contains('anteprima')) {
  const prova = () => { if (card || ls.get('sv-tour') === VERSIONE_GIRO) return; if (typeof S === 'undefined' || document.querySelector('dialog[open]')) { setTimeout(prova, 500); return; } setTimeout(() => { if (!card && !document.querySelector('dialog[open]')) tour(); else prova(); }, 900); };
  setTimeout(prova, 1200);
}
