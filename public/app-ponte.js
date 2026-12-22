// app-ponte.js — la pagina dentro l'applicazione «Scheda Virtuale» (app/mac, app/windows). Il guscio dà i file del progetto CubeIDE
// scelto e inoltra i byte di GDB; qui: il progetto si apre da solo in modo .elf, si prepara la configurazione di debug
// «<progetto> scheda virtuale.launch» e il GDB di CubeIDE comanda l'emulatore (gdb-server.js). Si carica solo con #app=<token>.
import { ServerGdb } from './gdb-server.js?v=20261222-0805';
import { benvenuto, primoAvvio, passiDebug } from './app-benvenuto.js?v=20261222-0805';
const T = location.hash.slice(5), chiedi = (p, o = {}) => fetch('/app/' + p, { ...o, headers: { 'X-Scheda': T } });
const E = encodeURIComponent, manca = n => new DOMException(n + ' non c\'è', 'NotFoundError');

// ---- la cartella del progetto con la stessa forma di quelle del browser (File System Access): la usa SV.cartella
const letti = new Map();
const dir = async p => { const r = await chiedi('dir?p=' + E(p)); if (!r.ok) throw manca(p || 'cartella'); return r.json(); };
class FileApp {
  constructor(p) { this.p = p; this.name = p.split('/').pop(); this.kind = 'file'; }
  async getFile() {
    const h = letti.get(this.p), r = await chiedi('file?p=' + E(this.p) + (h ? '&ho=' + h.e : '')); if (r.status === 204) return h.f; if (!r.ok) throw manca(this.p);
    const e = r.headers.get('X-Quando'), f = new File([await r.arrayBuffer()], this.name, { lastModified: +e.split('-')[0] }); letti.set(this.p, { e, f }); return f;
  }
  async createWritable() {
    if (!/^\.(breadboard|scheda-virtuale)\.json$/.test(this.p)) throw new Error(`${this.name}: qui i sorgenti non si salvano, modificali in CubeIDE`);
    const x = []; return { write: async b => { x.push(b); }, close: async () => { const r = await chiedi('dato?n=' + E(this.p), { method: 'PUT', body: new Blob(x) }); if (!r.ok) throw new Error('non salvato: ' + await r.text()); } };
  }
}
class DirApp {
  constructor(p, nome) { this.p = p; this.name = nome; this.kind = 'directory'; this.app = true; }
  async *entries() { for (const [n, t] of await dir(this.p)) { const p = this.p ? this.p + '/' + n : n; yield [n, t === 'd' ? new DirApp(p, n) : new FileApp(p)]; } }
  async getDirectoryHandle(n) { if (!(await dir(this.p)).some(x => x[0] === n && x[1] === 'd')) throw manca(n); return new DirApp(this.p ? this.p + '/' + n : n, n); }
  async getFileHandle(n, o) { if (!(o && o.create) && !(await dir(this.p)).some(x => x[0] === n && x[1] === 'f')) throw manca(n); return new FileApp(this.p ? this.p + '/' + n : n); }
}

// ---- la barra dell'app
const barra = document.createElement('div'); barra.id = 'app-barra'; barra.setAttribute('role', 'status');
const spiaB = document.createElement('button'), testo = document.createElement('span'), cambia = document.createElement('button'), come = document.createElement('button');
cambia.type = come.type = 'button'; cambia.id = 'app-cambia'; cambia.className = come.className = 'small'; cambia.textContent = '📁 Cambia progetto'; come.textContent = 'Come si fa il debug'; barra.append(spiaB, testo, cambia, come);
document.querySelector('header').after(barra);
const guida = document.createElement('dialog'); guida.id = 'app-guida'; document.body.append(guida);
const el = (t, x) => { const e = document.createElement(t); if (x) e.textContent = x; return e; };
let st = {}, id = null, attesa = false, scritto = '', lancio = '', nomeIde = '', collegatoUnaVolta = false;
function mostraGuida() {
  const b = el('button', 'Ho capito'); b.className = 'primary'; b.addEventListener('click', () => guida.close());
  const rivedi = el('button', 'Rivedi l\'introduzione'); rivedi.className = 'small'; rivedi.addEventListener('click', () => { guida.close(); apriBenvenuto(); });
  const pie = el('div'); pie.className = 'app-guida-pie'; pie.append(rivedi, b);
  guida.replaceChildren(el('h3', 'Debug da STM32CubeIDE'), passiDebug(st.nome || 'il progetto', st.sistema), el('p', st.gdb ? `La configurazione usa il GDB di CubeIDE e la porta ${st.gdbPorta} di questo computer.` : 'Non ho trovato STM32CubeIDE su questo computer: installalo e riapri l\'applicazione.'), pie); guida.showModal();
}
come.addEventListener('click', mostraGuida);
// il primo avvio guidato (app-benvenuto.js): si riapre anche dal pulsante «Come si fa il debug»
async function apriBenvenuto() {
  await benvenuto({ stato: st, onScelto: s => { st = s; }, scegli: async () => { st = await (await chiedi('scegli', { method: 'POST' })).json(); if (st.progetto) await apri(); return st; } });
}
cambia.addEventListener('click', async () => { cambia.disabled = true; try { const v = st.progetto; st = await (await chiedi('scegli', { method: 'POST' })).json(); if (st.progetto && (st.progetto !== v || !id)) await apri(); } finally { cambia.disabled = false; } });
// ---- la spia: a colpo d'occhio se è tutto collegato (verde), se manca un passo facoltativo o c'è da fare Refresh (giallo),
// se manca qualcosa senza cui il debug non parte (rosso). Al clic la lista dei controlli con cosa fare.
spiaB.type = 'button'; spiaB.id = 'app-spia'; spiaB.append(document.createElement('i'), document.createElement('b'));
const spiaD = document.createElement('dialog'); spiaD.id = 'app-spia-d'; document.body.append(spiaD);
function controlli() {
  const nome = st.nome || '', doppio = !!id && (/ \d+$/.test(nome) || (nomeIde && nomeIde !== nome)), cubeide = !!(G && G.g);
  if (cubeide) collegatoUnaVolta = true;
  return [
    { k: 'progetto', v: id ? 'ok' : 'no', t: id ? `Progetto scelto: «${nome}»` : 'Nessun progetto scelto', f: 'Premi «Cambia progetto» e scegli la cartella del progetto di STM32CubeIDE (quella con il file .ioc).' },
    { k: 'elf', v: !id ? 'no' : attesa ? 'no' : doppio ? 'avviso' : 'ok', t: !id ? 'Il file .elf: prima scegli il progetto' : attesa ? 'Manca il file .elf (Debug/' + nome + '.elf)' : doppio ? `Il nome «${nome}» sembra una copia${nomeIde && nomeIde !== nome ? ` (in CubeIDE il progetto è «${nomeIde}»)` : ''}` : 'Il file .elf c\'è e il nome è giusto',
      f: attesa ? 'In CubeIDE premi Build (il martello): qui il programma parte da solo appena il .elf è pronto.' : doppio ? 'Le copie «nome 2» le crea iCloud o OneDrive: in CubeIDE il debug cerca il progetto col suo nome vero. Scegli qui la cartella originale, senza numero.' : '' },
    { k: 'launch', v: lancio === 'ok' ? 'ok' : lancio === 'nuovo' ? (collegatoUnaVolta ? 'ok' : 'avviso') : 'no',
      t: lancio === 'ok' || (lancio === 'nuovo' && collegatoUnaVolta) ? `Configurazione «${nome} scheda virtuale» pronta` : lancio === 'nuovo' ? `Configurazione «${nome} scheda virtuale» appena scritta` : lancio === 'nogdb' ? 'STM32CubeIDE non trovato su questo computer' : lancio === 'errore' ? 'La configurazione di debug non si è potuta scrivere' : 'Configurazione di debug: prima scegli il progetto',
      f: lancio === 'nuovo' ? 'In CubeIDE seleziona il progetto e premi Refresh (F5): così compare tra le configurazioni di debug. Serve solo la prima volta.' : lancio === 'nogdb' ? 'Installa STM32CubeIDE (serve il suo GDB) e riapri l\'app.' : lancio === 'errore' ? 'Controlla che la cartella del progetto non sia di sola lettura, poi premi «Cambia progetto» e sceglila di nuovo.' : '' },
    { k: 'cubeide', v: cubeide ? 'ok' : 'attesa', t: cubeide ? 'CubeIDE è collegato: il debug è suo' : 'CubeIDE non è collegato adesso',
      f: cubeide ? '' : `In CubeIDE: menu Run ▸ Debug Configurations ▸ GDB Hardware Debugging ▸ «${nome || 'progetto'} scheda virtuale» ▸ Debug. Le volte dopo basta il pulsante Debug (l'insetto).` }];
}
function spia() {
  const c = controlli(), no = c.find(x => x.v === 'no'), av = c.find(x => x.v === 'avviso'), su = c[3].v === 'ok';
  const colore = no ? 'rosso' : av ? 'giallo' : 'verde', t = no ? no.t : av ? av.t : su ? 'Collegato a CubeIDE' : 'Pronto: avvia il Debug in CubeIDE';
  spiaB.className = colore; spiaB.title = 'Controlla i collegamenti'; spiaB.setAttribute('aria-label', 'Stato del collegamento: ' + t);
  if (spiaB.lastChild.textContent !== t) spiaB.lastChild.textContent = t;
  if (spiaD.open) dettagli(c);
}
function dettagli(c = controlli()) {
  const ok = el('button', 'Chiudi'); ok.className = 'primary'; ok.addEventListener('click', () => spiaD.close());
  const ul = el('ul'); for (const x of c) { const li = el('li'); li.className = x.v; li.append(el('i'), el('b', x.t)); if (x.f && x.v !== 'ok') li.append(el('p', x.f)); ul.append(li); }
  const pie = el('div'); pie.className = 'app-guida-pie'; pie.append(el('span'), ok);
  spiaD.replaceChildren(el('h3', 'Collegamento con STM32CubeIDE'), ul, pie);
}
spiaB.addEventListener('click', () => { dettagli(); spiaD.showModal(); });
function disegna() {
  spia();
  const g = G && G.g; come.hidden = !id; let t, c = '';
  if (!id) t = 'Scegli il progetto di CubeIDE da provare.'; else if (attesa) t = `${st.nome}: non c'è ancora un .elf. In CubeIDE premi Build (il martello), qui parte da solo.`;
  else if (g) { c = 'debug'; const f = g.m.fermo; if (f && !g.corre) { const s = SV.elf.ora && SV.elf.ora.simboli, r = s && s.riga(f.pc), n = s && s.funzione(f.pc); t = `Debug da CubeIDE: fermo${n ? ' in ' + n.nome + '()' : ''}${r ? ', ' + r.file.split('/').pop() + ':' + r.riga : ''}`; } else t = 'Debug da CubeIDE: il programma gira'; }
  else t = `${st.nome}: pronto. In CubeIDE avvia il debug «${st.nome} scheda virtuale».`;
  if (testo.textContent !== t) testo.textContent = t; barra.className = c;
}

// ---- la configurazione di debug di CubeIDE (GDB Hardware Debugging, collegato alla nostra porta)
const xml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export function launch({ progetto, elf, config, gdb, porta }) {
  const J = 'org.eclipse.cdt.debug.gdbjtag.core.', D = 'org.eclipse.cdt.dsf.gdb.', L = 'org.eclipse.cdt.launch.', R = 'org.eclipse.debug.core.', s = (k, v) => `    <stringAttribute key="${k}" value="${xml(v)}"/>`, b = (k, v) => `    <booleanAttribute key="${k}" value="${v}"/>`, i = (k, v) => `    <intAttribute key="${k}" value="${v}"/>`, l = (k, v) => `    <listAttribute key="${k}">\n        <listEntry value="${xml(v)}"/>\n    </listAttribute>`;
  return ['<?xml version="1.0" encoding="UTF-8" standalone="no"?>', '<launchConfiguration type="org.eclipse.cdt.debug.gdbjtag.launchConfigurationType">',
    s(J + 'connection', 'gdb:localhost:' + porta), i(J + 'delay', 0), b(J + 'doHalt', false), b(J + 'doReset', false), s(J + 'imageFileName', ''), s(J + 'imageOffset', ''), s(J + 'initCommands', 'monitor reset halt'), s(J + 'jtagDeviceId', J + 'jtagdevice.genericDevice'), b(J + 'loadImage', true), b(J + 'loadSymbols', true), s(J + 'pcRegister', ''), s(J + 'protocol', 'remote'), s(J + 'runCommands', ''), b(J + 'setPcRegister', false), b(J + 'setResume', true), b(J + 'setStopAt', true), s(J + 'stopAt', 'main'), s(J + 'symbolsFileName', ''), s(J + 'symbolsOffset', ''), b(J + 'useFileForImage', false), b(J + 'useFileForSymbols', false), b(J + 'useProjBinaryForImage', true), b(J + 'useProjBinaryForSymbols', true), b(J + 'useRemoteTarget', true),
    s(D + 'DEBUG_NAME', gdb), b(D + 'NON_STOP', false), b(D + 'REMOTE_TIMEOUT_ENABLED', false), s(D + 'REMOTE_TIMEOUT_VALUE', ''), b(D + 'UPDATE_THREADLIST_ON_SUSPEND', false),
    i(L + 'ATTR_BUILD_BEFORE_LAUNCH_ATTR', 2), s(L + 'COREFILE_PATH', ''), s(L + 'DEBUGGER_START_MODE', 'remote'), s(L + 'PROGRAM_NAME', elf), s(L + 'PROJECT_ATTR', progetto), b(L + 'PROJECT_BUILD_CONFIG_AUTO_ATTR', true), s(L + 'PROJECT_BUILD_CONFIG_ID_ATTR', config), b(R + 'ATTR_FORCE_SYSTEM_CONSOLE_ENCODING', false), l(R + 'MAPPED_RESOURCE_PATHS', '/' + progetto), l(R + 'MAPPED_RESOURCE_TYPES', '4'), s('process_factory_id', D + 'GdbProcessFactory'), '</launchConfiguration>', ''].join('\n');
}
async function preparaDebug() {
  lancio = ''; nomeIde = '';
  if (!st.gdb) { lancio = 'nogdb'; SV.log('warn', 'Non trovo STM32CubeIDE su questo computer: la configurazione di debug non si può preparare.'); return; }
  const leggi = async p => { const r = await chiedi('file?p=' + E(p)); return r.ok ? r.text() : ''; }, nudo = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const progetto = nudo((/<name>([^<]*)<\/name>/.exec(await leggi('.project')) || [])[1] || st.nome), cp = await leggi('.cproject'), config = (/<cconfiguration id="([^"]*config\.exe\.debug[^"]*)"/.exec(cp) || /<cconfiguration id="([^"]*)"/.exec(cp) || [])[1] || '', f = await SV.elf.trova(id).catch(() => null);
  // la cartella ha un nome diverso dal progetto (capita con le copie «nome 2» di iCloud): CubeIDE cerca il progetto col suo vero nome, non con quello della cartella
  nomeIde = progetto;
  if (progetto !== st.nome) SV.log('warn', `La cartella si chiama «${st.nome}» ma in CubeIDE il progetto è «${progetto}». Il debug funziona se in CubeIDE è aperto proprio il progetto «${progetto}»; se è una copia (del tipo «nome 2»), usa l'originale, senza numero.`);
  const nome = `${st.nome} scheda virtuale.launch`, nuovo = launch({ progetto, elf: f ? f.nome : `Debug/${progetto}.elf`, config, gdb: st.gdb, porta: st.gdbPorta }), vecchio = await leggi(nome);
  // già a posto (anche se CubeIDE l'ha riscritta a modo suo o ci hai cambiato altro): non si tocca
  const val = (t, k) => (new RegExp(`key="[^"]*${k}" value="([^"]*)"`).exec(t) || [])[1]; if (vecchio && ['connection', 'DEBUG_NAME', 'PROGRAM_NAME', 'PROJECT_ATTR'].every(k => val(vecchio, k) === val(nuovo, k))) { lancio = 'ok'; return; }
  const r = await chiedi('launch', { method: 'PUT', body: nuovo }); if (!r.ok) { lancio = 'errore'; SV.log('error', 'Configurazione di debug non scritta nel progetto: ' + await r.text()); return; }
  lancio = 'nuovo';
  SV.log('info', `${vecchio ? 'Aggiornata' : 'Preparata'} la configurazione di debug «${nome}» nel progetto: in CubeIDE fai Refresh (F5) sul progetto per vederla.`); scritto = nome;
}

// ---- progetto
async function apri() {
  chiudiG(); letti.clear(); id = null; attesa = false; const nomi = await SV.cartella.collega(new DirApp('', st.nome)); await loadProjects();
  if (!nomi.length) { SV.log('error', `In «${st.nome}» non c'è Core/Src/main.c: non sembra un progetto fatto con CubeMX.`); disegna(); return; }
  id = nomi[0]; SV.elf.scegliModo(id, 'elf'); await selectProject(id); if (window.SVlayout) SVlayout.cassettoAperto(false); await preparaDebug(); attesa = !(await SV.elf.trova(id)); if (!attesa) await api('/api/run', { id, debug: false }); disegna();
  if (scritto) { scritto = ''; mostraGuida(); }
}

// ---- GDB
let ws = null, G = null;
function chiudiG() { if (!G) return; const g = G; G = null; if (g.g) g.g.chiudi(); if (ws && ws.readyState === 1) ws.send('chiudi-gdb'); }
async function gdbSu() {
  const q = G = { g: null, coda: [] }, no = t => { SV.log('error', t); if (G === q) chiudiG(); };
  if (!id) return no('CubeIDE ha chiesto il debug, ma qui non c\'è un progetto aperto.');
  // il .elf che gira deve essere quello che CubeIDE sta per caricare: così righe e funzioni negli avvisi sono giuste
  const f = await SV.cartella.elfQuando(id), o = SV.elf.ora, gira = o && S.server.status === 'running' && S.server.project.id === id; if (!f) return no('CubeIDE ha chiesto il debug, ma in Debug/ non c\'è un .elf: premi Build.');
  if (!gira || o.quando !== f.quando || o.dbg) { SV.elf.scegliModo(id, 'elf'); const r = await api('/api/run', { id, debug: false }); if (!r.ok) return no('Il .elf non parte, il debug non può cominciare.'); }
  if (G !== q) return; attesa = false; const e = SV.elf.ora; q.elf = e;
  if (S.server.paused) api('/api/cmd', { line: 'P 0' });
  q.g = new ServerGdb(e.motore, { invia: b => { if (ws && ws.readyState === 1) ws.send(b); }, resetta: async fermo => e.motore.reset(fermo), cambia: disegna });
  for (const b of q.coda) q.g.dati(b); q.coda = []; SV.log('info', 'CubeIDE si è collegato: il debug è suo.'); disegna();
}
function collega() {
  ws = new WebSocket(`ws://${location.host}/app/ponte?t=${T}`); ws.binaryType = 'arraybuffer';
  ws.onmessage = async ev => {
    if (typeof ev.data !== 'string') { if (G) { const b = new Uint8Array(ev.data); if (G.g) G.g.dati(b); else G.coda.push(b); } return; }
    const m = JSON.parse(ev.data);
    if (m.t === 'gdb') { if (m.su) gdbSu(); else { if (G && G.g) { G.g.chiudi(); SV.log('info', 'CubeIDE si è scollegato: il programma continua.'); } G = null; disegna(); } }
    if (m.t === 'progetto') { st = await (await chiedi('stato')).json(); if (st.progetto) await apri(); }
  };
  ws.onclose = () => { if (G && G.g) G.g.chiudi(); G = null; setTimeout(collega, 1500); };
}
// la simulazione è stata fermata o riavviata dalla pagina: per CubeIDE il collegamento si chiude
setInterval(async () => {
  if (G && G.g && (SV.elf.ora !== G.elf || !['running', 'building'].includes(S.server.status))) { SV.log('warn', 'La simulazione è cambiata: il debug di CubeIDE si è chiuso.'); chiudiG(); }
  if (attesa && id && await SV.cartella.elfQuando(id)) { attesa = false; await preparaDebug(); await api('/api/run', { id, debug: false }); }
  disegna();
}, 500);
window.SVapp2 = { get stato() { return st; }, get spia() { return { colore: spiaB.className, testo: spiaB.lastChild.textContent, controlli: controlli() }; }, get gdb() { return !!G; }, get id() { return id; }, benvenuto: apriBenvenuto };
document.body.classList.add('nell-app'); if (window.BB && BB.senzaProgetto) BB.senzaProgetto();
st = await (await chiedi('stato')).json(); collega(); if (st.progetto) await apri(); disegna();
// prima volta che si apre l'app: l'introduzione guidata (collega il progetto, attiva il debug)
if (primoAvvio()) await apriBenvenuto();
