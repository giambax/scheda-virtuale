// sim-worker.js — esegue la scheda compilata. Il worker resta dentro il WebAssembly
// finché la scheda gira (Stop = la pagina chiude il worker); gli eventi escono a pacchetti.
import { runSim, trapMessage } from './sim-runtime.js?v=20261222-0805';

onmessage = ev => {
  const { wasm, sab, elf } = ev.data;   // elf: modo «.elf» (flash da eseguire, e RAM e breakpoint dopo un reset)
  let pend = '', last = 0;
  const out = t => {
    pend += t;
    const now = performance.now();
    if (now - last > 15 || pend.length > 200000) { postMessage({ out: pend }); pend = ''; last = now; }
  };
  try {
    const code = runSim(wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm), sab, out, c => postMessage({ console: c }), () => { if (pend) { postMessage({ out: pend }); pend = ''; last = performance.now(); } }, elf);
    if (pend) postMessage({ out: pend });
    postMessage({ exit: code, elf });
  } catch (e) {
    if (pend) postMessage({ out: pend });
    postMessage({ trap: trapMessage(e) });
  }
};
