// elf-pagina.js — modo «.elf» nella pagina: scelta tra «.c» (il sito ricompila i sorgenti) e «.elf» (si esegue il file
// compilato da CubeIDE), file scelto a mano o trascinato, ricarica quando CubeIDE lo ricompila, e nel pannello Debug i
// registri e le istruzioni macchina. Chi esegue è local-server.js (runElf); qui solo l'interfaccia.
import { elenco } from './disasm.js?v=20261222-0805';
const $ = s => document.querySelector(s), E = SV.elf;
const box = document.createElement('span');
box.className = 'modo-sel'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Cosa si esegue');
box.innerHTML = `<button type="button" data-modo="c" title="Il sito ricompila i sorgenti .c del progetto e li esegue (HAL simulata)">.c</button><button type="button" data-modo="elf" title="Esegue il file .elf compilato da STM32CubeIDE: lo stesso codice macchina che va sulla scheda, con la HAL vera">.elf</button>`;
$('#btn-run').before(box);
const input = document.createElement('input');
input.type = 'file'; input.accept = '.elf'; input.hidden = true; input.id = 'in-elf';
const scegli = document.createElement('button');
scegli.type = 'button'; scegli.className = 'ghost small'; scegli.id = 'btn-elf'; scegli.textContent = 'Scegli .elf…';
scegli.title = 'Il file .elf che CubeIDE mette nella cartella Debug del progetto: si esegue quello (modo .elf)';
scegli.addEventListener('click', () => input.click());
$('#btn-carica').before(scegli, input);
input.addEventListener('change', () => { const f = input.files[0]; input.value = ''; if (f) usa(f); });

const nudo = s => s.replace(/^📂\s*/, '').replace(/\.elf$/i, '').toLowerCase();
async function usa(file) {
  if (!S.selId) { SV.log('warn', 'Prima scegli (o crea) un progetto: la breadboard usata con il .elf è la sua.'); return; }
  const id = S.selId;
  try { await E.salva(id, file); } catch (e) { SV.log('error', `${file.name}: ${e.message}`); showTab('log'); return; }
  if (nudo(file.name) !== nudo(id)) SV.log('info', `${file.name} gira con la breadboard e i dispositivi del progetto «${id}».`);
  E.scegliModo(id, 'elf'); disegna(); doRun(false);
}
async function cambia(m) {
  if (!S.selId || E.modo(S.selId) === m) return;
  E.scegliModo(S.selId, m); disegna();
  const id = S.selId, gira = S.server.project && S.server.project.id === id && ['running', 'crashed', 'error'].includes(S.server.status);
  if (m === 'elf' && !SV.cartella.eCartella(id) && !(await E.trova(id))) { input.click(); return; }
  if (gira) doRun(!!S.server.debug);
}
box.addEventListener('click', e => { const b = e.target.closest('[data-modo]'); if (b) cambia(b.dataset.modo); });

let chiave = '';
function disegna() {
  const m = S.selId ? E.modo(S.selId) : 'c', st = S.server, vivo = st.project && ['running', 'building', 'crashed'].includes(st.status), k = [S.selId, m, st.status, st.modo, st.elf && st.elf.quando, st.ritmo, st.debug].join('|');
  if (k === chiave) return; chiave = k;
  box.querySelectorAll('button').forEach(b => { const on = b.dataset.modo === m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  scegli.hidden = !S.selId || SV.cartella.eCartella(S.selId);
  const src = $('#source');
  src.classList.toggle('elf', !!vivo && st.modo === 'elf'); src.classList.toggle('lento', !!vivo && !!st.ritmo);
  src.textContent = !vivo ? '' : st.modo === 'elf' ? `${st.elf ? st.elf.nome.split('/').pop() : '.elf'}${st.elf && st.elf.vecchio ? ' (vecchio)' : ''}${st.ritmo ? ` · ${st.ritmo}%` : ''}` : 'sorgenti .c';
  src.title = !vivo ? '' : st.modo === 'elf' ? `Sta eseguendo il codice macchina di ${st.elf ? st.elf.nome + ', compilato ' + new Date(st.elf.quando).toLocaleString('it-IT') : 'un .elf'}${st.elf && st.elf.vecchio ? '. I sorgenti sono stati salvati dopo: rifai Build in CubeIDE' : ''}${st.ritmo ? `. Programma pesante: va al ${st.ritmo}% della velocità scelta` : ''}` : 'Sta eseguendo i sorgenti .c ricompilati dal sito';
  $('#btn-run').title = m === 'elf' ? 'Esegue il file .elf compilato da CubeIDE' : 'Compila e avvia il progetto selezionato';
}
setInterval(disegna, 200);

// trascinare un .elf sulla pagina
const elfDi = dt => dt && [...(dt.files || [])].find(f => /\.elf$/i.test(f.name));
window.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); }, true);
window.addEventListener('drop', e => { const f = elfDi(e.dataTransfer); if (!f) return; e.preventDefault(); e.stopPropagation(); usa(f); }, true);

// cartella collegata: CubeIDE ha ricompilato → si riparte col .elf nuovo (quando la data è ferma da un giro, cioè il file è finito)
let visto = null, occupato = false;
setInterval(async () => {
  const st = S.server;
  if (occupato || (window.SVapp2 && SVapp2.gdb) || document.visibilityState !== 'visible' || !st.project || st.modo !== 'elf' || !st.elf || st.elf.da !== 'cartella' || !['running', 'crashed'].includes(st.status)) return;
  occupato = true;
  try {
    const q = await SV.cartella.elfQuando(st.project.id); if (!q || q.quando === st.elf.quando) { visto = null; return; }
    if (visto && visto.quando === q.quando && visto.dim === q.dim) { visto = null; SV.log('info', 'CubeIDE ha ricompilato il .elf: lo ricarico'); await api('/api/run', { id: st.project.id, debug: !!st.debug }); } else visto = q;
  } finally { occupato = false; }
}, 1500);

// ------------------------------------------------------------------
// pannello Debug: registri e istruzioni macchina attorno al PC
const REG = ['R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10', 'R11', 'R12', 'SP', 'LR', 'PC', 'xPSR'];
const x8 = n => (n >>> 0).toString(16).padStart(8, '0');
let prima = null, aperto = { reg: false, ist: false };
function pannello(boxV) {
  const el = E.ora, d = el && el.dbg; if (!d || !d.stato || !d.regs) return;
  const g = d.regs, e = el.simboli, pc = g[15], f = e.funzione(pc);
  const nuova = !prima || prima.g !== g; if (nuova) prima = { g, v: prima ? prima.g : g };
  const fl = [...'NZCVQ'].map((c, i) => g[16] >>> (31 - i) & 1 ? c : c.toLowerCase()).join(' ');
  const reg = REG.map((n, i) => `<span class="${g[i] !== prima.v[i] ? 'cambiato' : ''}"><b>${n}</b> ${x8(g[i])}</span>`).join('') + `<span><b>flag</b> ${fl}</span><span><b>interrupt</b> ${g[16] & 511 ? 'n. ' + ((g[16] & 511) - 16) : 'no'}</span>` + (el.simboli.sez['.ARM.attributes'] ? Array.from({ length: 16 }, (_, i) => { const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, g[21 + i]); return `<span><b>S${i}</b> ${+b.getFloat32(0).toPrecision(6)}</span>`; }).join('') : '');
  let righe = '<p class="muted small">Qui non c\'è una funzione conosciuta.</p>';
  if (f) {
    const im = el.immagine, l16 = a => (im[a - 0x08000000] | im[a - 0x08000000 + 1] << 8) & 0xFFFF, M = e.mappa, dato = p => { let a = 0, z = M.length; while (a < z) { const m = (a + z) >> 1; if (M[m][0] <= p) a = m + 1; else z = m; } return a > 0 && M[a - 1][1] === 'd'; };
    if (!el.elenchi) el.elenchi = new Map(); let L = el.elenchi.get(f.ind); if (!L) { L = elenco(l16, f.ind, f.ind + Math.max(f.dim, 2), dato); let u = ''; for (const i of L) { const r = i.dato ? null : e.riga(i.ind), k = r ? r.file.split('/').pop() + ':' + r.riga : ''; if (k && k !== u) i.c = [k, r]; u = k || u; const t = i.a !== undefined && !(i.a >= f.ind && i.a < f.ind + f.dim) && e.funzione(i.a); if (t) i.verso = t.nome; } el.elenchi.set(f.ind, L); }
    const testoC = r => { const s = S.files.find(x => r.file.endsWith('/' + x.rel)); return s ? (s.content.split('\n')[r.riga - 1] || '').trim() : ''; };
    const j = Math.max(0, L.findIndex(i => i.ind <= pc && pc < i.ind + i.n)), z = L.slice(Math.max(0, j - 60), j + 90);
    righe = `<div class="dbg-ist mono" tabindex="0">${z.map(i => (i.c ? `<div class="ist-c">${esc(i.c[0])} <span>${esc(testoC(i.c[1]))}</span></div>` : '') + `<div class="${i.ind === pc ? 'qui' : ''}"><span class="muted">${x8(i.ind)}</span> ${esc(i.t)}${i.verso ? ` <span class="muted">‹${esc(i.verso)}›</span>` : ''}</div>`).join('')}</div>`;
  }
  const div = document.createElement('div'); div.className = 'dbg-macchina';
  div.innerHTML = `<details data-k="reg" ${aperto.reg ? 'open' : ''}><summary>Registri del processore</summary><div class="dbg-reg mono">${reg}</div></details><details data-k="ist" ${aperto.ist ? 'open' : ''}><summary>Istruzioni macchina${f ? ' — ' + esc(f.nome) + '()' : ''}</summary><button type="button" class="small" data-si title="Esegue una sola istruzione del processore">⤼ Una istruzione</button>${righe}</details>`;
  div.querySelectorAll('details').forEach(x => x.addEventListener('toggle', () => { aperto[x.dataset.k] = x.open; centra(); }));
  div.querySelector('[data-si]').addEventListener('click', () => SVdbg.passo('i'));
  boxV.append(div); const centra = () => { const q = div.querySelector('.qui'); if (q) q.parentNode.scrollTop = q.offsetTop - q.parentNode.offsetTop - 80; }; centra();
}
window.SVelf = { usa, cambia, pannello, disegna };
disegna();
