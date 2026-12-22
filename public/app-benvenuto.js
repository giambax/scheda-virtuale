// app-benvenuto.js — il primo avvio guidato dell'applicazione «Scheda Virtuale» (app/mac, app/windows).
// Spiega in pochi passi: (1) collegare il progetto del workspace di CubeIDE che si sta usando;
// (2) attivare il debug, con il Refresh e «GDB Hardware Debugging» da fare una volta, poi per ogni progetto basta sceglierlo e un Refresh.
// Tutto il testo è statico, scritto da noi. I valori che vengono dal progetto (nome) si mettono sempre con textContent, mai con l'HTML.
const CHIAVE = 'sv-app-introfatta';
export const primoAvvio = () => { try { return !localStorage.getItem(CHIAVE); } catch { return true; } };
const segnaFatto = () => { try { localStorage.setItem(CHIAVE, '1'); } catch {} };

const NS = 'http://www.w3.org/2000/svg';
const svg = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
// il marchio: un chip con i piedini (pronto = con il segno di spunta)
function marchio(pronto) {
  if (!pronto) { const i = document.createElement('img'); i.src = 'icone/icona.svg'; i.width = i.height = 56; i.alt = ''; i.className = 'intro-marchio intro-logo'; return i; }
  const s = svg('svg', { viewBox: '0 0 48 48', width: 44, height: 44, 'aria-hidden': 'true', class: 'intro-marchio' });
  for (let i = 0; i < 4; i++) for (const [x1, x2] of [[4, 11], [37, 44]]) s.append(svg('line', { x1, x2, y1: 14 + i * 6.7, y2: 14 + i * 6.7, class: 'mq-pin' }));
  s.append(svg('rect', { x: 11, y: 8, width: 26, height: 32, rx: 4, class: 'corpo' }));
  s.append(pronto ? svg('path', { d: 'M17.5 24.5l4.5 4.5 8.5-9', class: 'segno' }) : svg('circle', { cx: 17, cy: 14, r: 2, class: 'segno-pieno' }));
  return s;
}
const piano = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
// una «scarpa» con i passi dentro CubeIDE, uguale nei due passi e nella guida
export function passiDebug(nome, sis) {
  const l = el('ol');
  const voci = [
    ['In STM32CubeIDE fai Build (il martello) del progetto, così nasce il file .elf.', ''],
    ['Clic destro sul progetto ▸ Refresh (F5). Serve solo la prima volta di ogni progetto: fa comparire la configurazione che l\u2019app ha appena scritto.', ''],
    ['Freccia accanto allo scarabeo (debug) ▸ Debug Configurations\u2026 ▸ GDB Hardware Debugging ▸ ', ` scheda virtuale ▸ Debug.`],
    ['Da qui in poi quel progetto è nel menu dello scarabeo: un clic e parte. Breakpoint, passi, variabili e registri si usano come con la Nucleo vera; LED, LCD e pulsanti si vedono e si toccano qui.', ''],
  ];
  for (const [a, b] of voci) {
    const li = el('li'); li.append(a);
    if (b) { const g = el('b', null, '\u00AB' + nome + '\u00BB'); li.append(g, b); }
    l.append(li);
  }
  return l;
}

// mostra la finestra di introduzione. scegli() apre il pannello del sistema e torna il nuovo stato; onScelto(st) avvisa l'app.
export async function benvenuto({ stato, scegli, onScelto }) {
  let st = stato;
  const d = el('dialog', 'app-intro'); d.id = 'app-intro';
  document.body.append(d);
  const vai = n => mostra(n);
  const chiudi = () => { segnaFatto(); d.close(); d.remove(); };

  function barraPassi(n) {
    const b = el('div', 'intro-passi');
    for (let i = 1; i <= 4; i++) b.append(el('span', 'punto' + (i === n ? ' qui' : i < n ? ' fatto' : '')));
    return b;
  }
  function piede(n, destra) {
    const p = el('div', 'intro-piede');
    const s = el('button', 'small', 'Salta'); s.type = 'button'; s.addEventListener('click', chiudi);
    p.append(s, barraPassi(n), destra);
    return p;
  }
  function bottone(txt, primario, fn) { const b = el('button', primario ? 'primary' : 'small', txt); b.type = 'button'; b.addEventListener('click', fn); return b; }

  function mostra(n) {
    d.replaceChildren();
    const dopo = () => { if (piano) for (const [i, c] of [...d.children].entries()) c.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: i * 35, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' }); };
    queueMicrotask(dopo);
    if (n === 1) {
      d.append(
        marchio(false),
        el('h3', null, 'Benvenuto nella Scheda Virtuale'),
        el('p', null, 'Questa app fa girare i tuoi progetti di STM32CubeIDE senza la scheda vera: vedi LED, display, pulsanti e sensori sullo schermo, mentre il programma è lo stesso che caricheresti sulla Nucleo.'),
        el('p', null, 'E puoi collegarci STM32CubeIDE per fare il debug vero, con breakpoint, passi e variabili, come con la scheda in mano. Bastano due passaggi.'),
        piede(1, bottone('Iniziamo', true, () => vai(2))),
      );
    } else if (n === 2) {
      const p = el('p', null, 'Scegli la cartella del progetto che stai usando in CubeIDE (quella con dentro il file ');
      p.append(el('b', null, '.ioc'), ' e la cartella ', el('b', null, 'Core'), ').');
      const nota = el('p', 'intro-nota');
      nota.append('Dev\u2019essere un progetto aperto nel tuo workspace di CubeIDE. Se usi iCloud o OneDrive, non scegliere una copia col nome doppio (del tipo ', el('b', null, '«nome 2»'), '): confonde CubeIDE. Prendi quella giusta, senza numero.');
      const stato2 = el('p', 'intro-scelto');
      const avanti = bottone('Avanti', true, () => vai(3)); avanti.disabled = !(st && st.progetto);
      const scegliB = bottone(st && st.progetto ? 'Cambia progetto…' : 'Scegli il progetto…', !(st && st.progetto), async () => {
        scegliB.disabled = true;
        try { st = await scegli(); } finally { scegliB.disabled = false; }
        if (st && st.progetto) { stato2.replaceChildren('Progetto scelto: '); stato2.append(el('b', null, st.nome)); stato2.classList.add('ok'); avanti.disabled = false; scegliB.textContent = 'Cambia progetto…'; scegliB.className = 'small'; onScelto && onScelto(st); }
      });
      if (st && st.progetto) { stato2.replaceChildren('Progetto scelto: '); stato2.append(el('b', null, st.nome)); stato2.classList.add('ok'); }
      d.append(el('h3', null, '1. Collega il tuo progetto'), p, nota, el('div', 'intro-azione', ''), stato2, piede(2, el('span')));
      d.querySelector('.intro-azione').append(scegliB);
      d.querySelector('.intro-piede').lastChild.replaceWith(avanti);
    } else if (n === 3) {
      const nome = (st && st.nome) || 'il progetto';
      const intro = el('p');
      intro.append('L\u2019app ha già scritto nel progetto la configurazione di debug ', el('b', null, '\u00AB' + nome + ' scheda virtuale\u00BB'), '. In CubeIDE serve attivarla una volta:');
      const una = el('p', 'intro-nota', 'La porta del debug resta sempre la stessa. Per un progetto nuovo ti basterà sceglierlo qui e fare un Refresh in CubeIDE: niente da rifare da capo.');
      const avviso = el('p', 'intro-nota');
      avviso.append('Se CubeIDE dice che non trova il file ', el('b', null, '.elf'), ', fai prima Build e poi Refresh.');
      d.append(el('h3', null, '2. Attiva il debug (una volta)'), intro, passiDebug(nome, st && st.sistema), una, avviso, piede(3, bottone('Ho capito', true, () => vai(4))));
    } else {
      d.append(
        marchio(true),
        el('h3', null, 'Tutto pronto'),
        el('p', null, 'Tieni questa finestra aperta accanto a CubeIDE: la scheda vive qui. Quando avvii il debug in CubeIDE, qui vedi il programma fermarsi ai breakpoint e i dispositivi reagire.'),
        el('p', 'intro-nota', 'Questa introduzione la puoi rivedere quando vuoi dal pulsante «Come si fa il debug» in alto.'),
        piede(4, bottone('Vai alla scheda', true, chiudi)),
      );
    }
  }
  mostra(st && st.progetto ? 3 : 1);
  d.showModal();
}
