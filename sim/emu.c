/*
 * emu.c — modo «.elf»: esegue il programma compilato da STM32CubeIDE (codice macchina Cortex-M4, con la HAL vera). 21/12/2026
 *
 *   emu_cpu.c   le istruzioni            emu_per.c   le periferiche (registri)
 *   emu.c       tempo, interrupt, memoria, debug
 *   sim_hal.c + sim_bus.c (con SV_ELF)   pin, dispositivi, protocollo con la pagina: lo stesso codice della modalità .c
 *
 * Si compila una volta sola (strumenti/costruisci-emu.mjs → public/emu.wasm): il programma arriva come dati, copiato in
 * emu_flash() prima di _start. Gira nel Web Worker della pagina e in Node (server GDB dell'app).
 *
 * Tempo: si conta in cicli di HCLK. ev[] è l'agenda (prossimo evento di ogni periferica); la CPU corre fino al più
 * vicino, poi si esegue l'evento e si servono gli interrupt. Ogni millisecondo simulato: comandi della pagina, ingressi,
 * dispositivi, righe verso la pagina, attesa del tempo reale (come sim_step della modalità .c).
 *
 * Debug (pagina e GDB), righe «A …» in ingresso e «a …» in uscita; gli indirizzi sono esadecimali:
 *   A x 0|1      debugger collegato (1 = all'avvio fermo sulla prima istruzione)
 *   A h | A c    ferma | riprendi
 *   A s lo hi o  passo: esegue finché il PC resta in [lo,hi); o = 1 salta le funzioni chiamate. lo = hi: una istruzione
 *   A u pc sp    corre fino a pc con SP ≥ sp (esci dalla funzione)
 *   A b pc       breakpoint      A B pc | *      toglilo | toglili tutti
 *   A w ind n t  watchpoint (t: 1 scrittura, 2 lettura, 3 tutt'e due)    A W ind | *
 *   A r          registri → «a r» R0–R15, xPSR, MSP, PSP, PRIMASK|BASEPRI|FAULTMASK|CONTROL, FPSCR, S0–S31
 *   A R n val    scrive il registro n (stesso ordine)
 *   A m k ind n  legge memoria → «a m k ind hex» (byte non leggibili: xx)        A M ind hex   scrive (anche in flash)
 *   A z 0|1      reset (1 = resta fermo)     A t ind   indirizzo di uwTick      A k n   risponde «a k n» (sincronizza)
 *   In uscita: «a s motivo pc ind» quando si ferma (pausa, bp, passo, bkpt, wp), «a c» quando riparte.
 */
#define SV_ELF 1
#define HSI_VALUE 16000000u
#define HSE_VALUE 8000000u
#include "stm32f4xx.h"
#include "core_cm4.h"
#include "sim_hal.c"

#define MAI UINT64_MAX
enum { EV_MS, EV_SYST, EV_TIM, EV_UTX = EV_TIM + 8, EV_URX = EV_UTX + 3, EV_ADC = EV_URX + 3, EV_I2C, EV_SPI = EV_I2C + 3, EV_DMA = EV_SPI + 4, EV_ECHO = EV_DMA + 8, EV_IWDG, NEV };
static uint64_t ev[NEV];
static void ev_set(int i, uint64_t t);
static void emu_irq_chiedi(void);
#include "emu_cpu.c"

#define ADC1_VERO 0x40012000u
#define G_PC (G.ci ? pc_di(G.ci) : R[15])
enum { B_NO, B_MEM, B_GPIO, B_TIM, B_USART, B_I2C, B_SPI, B_ADC, B_DMA, B_RCC, B_FLASH, B_EXTI, B_CRC, B_IWDG, B_PWR };
typedef struct { uint32_t off; uint8_t reg, bit, tipo, idx; const char *nome; } blk_t;
#define NBLK 39
static const blk_t blk[NBLK];
static void irq_line(int irqn, uint32_t src, int on);
static void clock_cambia(void);
static void syst_sync(void);
static int per_acceso(uint32_t a);
static int i2c_dma_resta(int i);
static uint32_t rd_slow(uint32_t a, int n);
static inline uint8_t *hp(uint32_t a)                 /* indirizzo della scheda → memoria lineare (stesse zone di build.js) */
{
  if (a - 0x40000000u < 0x30000u) return (uint8_t *)(uintptr_t)(0x700000u + (a - 0x40000000u));
  if (a - 0xE0000000u < 0x43000u) return (uint8_t *)(uintptr_t)(0x7A0000u + (a - 0xE0000000u));
  if (a - 0x1FFF0000u < 0x10000u) return (uint8_t *)(uintptr_t)(0x7F0000u + (a - 0x1FFF0000u));
  return NULL;
}

static void ev_set(int i, uint64_t t)
{
  ev[i] = t;
  if (t < G.slice_end) { uint64_t d = G.slice_end - t; G.slice_end = t; G.left -= (int32_t)d; }
}

/* ------------------------------------------------------------------ */
/* Interrupt ed eccezioni (numero di eccezione = irqn + 16)            */
#define NEX 102
static uint8_t ex_p[NEX], ex_a[NEX]; static uint32_t ex_l[NEX];
static int any_pend, cpu_morta, dbg_on;
static void emu_irq_chiedi(void) { any_pend = 1; kick(); }
static void pend_irq(int irqn) { ex_p[irqn + 16] = 1; emu_irq_chiedi(); }
/* linea di richiesta di una periferica (src: più periferiche sullo stesso interrupt) */
static void irq_line(int irqn, uint32_t src, int on)
{
  int n = irqn + 16; uint32_t v = ex_l[n];
  ex_l[n] = on ? v | src : v & ~src;
  if (on && !(v & src)) pend_irq(irqn);
}
static uint32_t ex_prio(int n) { return n >= 16 ? NVIC->IP[n - 16] : n >= 4 ? SCB->SHP[n - 4] : 0; }
static int ex_gruppo(uint32_t p) { return (int)(p & ~((2u << ((SCB->AIRCR >> 8) & 7u)) - 1u)); }
static int ex_liv(int n) { return n == 2 ? -2 : n == 3 ? -1 : ex_gruppo(ex_prio(n)); }
static int ex_ora(void)                               /* priorità di esecuzione attuale */
{
  int m = 256;
  if (G.ipsr) for (int i = 2; i < NEX; i++) if (ex_a[i]) { int p = ex_liv(i); if (p < m) m = p; }
  if (G.basepri) { int p = ex_gruppo(G.basepri); if (p < m) m = p; }
  if (G.primask && m > 0) m = 0;
  if (G.faultmask && m > -1) m = -1;
  return m;
}
static int ex_abil(int n) { return n < 16 || ((NVIC->ISER[(n - 16) >> 5] >> ((n - 16) & 31)) & 1u); }
static int ex_scegli(int liv)
{
  int b = 0, bp = 999;
  for (int n = 2; n < NEX; n++) if (ex_p[n] && ex_abil(n) && ex_liv(n) < liv) { int p = n < 4 ? n - 100 : (int)ex_prio(n); if (p < bp) { bp = p; b = n; } }
  return b;
}
static int fpu_accesa(void) { return ((SCB->CPACR >> 20) & 15u) == 15u; }

static int mem_ok(uint32_t a, uint32_t n) { return a - RAM0 < ram_sz && n <= ram_sz - (a - RAM0); }
static uint32_t rd32(uint32_t a) { return mem_ok(a, 4) ? *(u32u *)(ram + (a - RAM0)) : a - FLASH0 < FLASH_SZ ? *(u32u *)(flash + (a - FLASH0)) : a < FLASH_SZ ? *(u32u *)(flash + a) : 0; }
static void blocco(const char *perche) { emit("X La CPU si è bloccata (lockup): %s. Sulla scheda resta ferma finché non premi RESET.", perche); cpu_morta = 1; kick(); }

static void eccezione(int n)
{
  int fp = (G.control & 4u) != 0; uint32_t dim = fp ? 104u : 32u, sp = R[13], al = (sp >> 2) & 1u;
  uint32_t psr = xpsr_flag() | 1u << 24 | G.ipsr | al << 9;
  sp = (sp - 4u * al) - dim;
  if (!mem_ok(sp, dim)) { static int gia; if (!gia++) emit("X Stack finito: lo stack pointer è arrivato a 0x%08x, fuori dalla RAM (troppe variabili locali o ricorsione senza fine? @%08x@).", (unsigned)sp, (unsigned)R[15]); blocco("non può salvare i registri nello stack"); return; }
  u32u *f = (u32u *)(ram + (sp - RAM0));
  f[0] = R[0]; f[1] = R[1]; f[2] = R[2]; f[3] = R[3]; f[4] = R[12]; f[5] = R[14]; f[6] = R[15]; f[7] = psr;
  if (fp) { for (int i = 0; i < 16; i++) f[8 + i] = S.u[i]; f[24] = G.fpscr; }
  R[14] = (G.ipsr ? 0xFFFFFFF1u : G.control & 2u ? 0xFFFFFFFDu : 0xFFFFFFF9u) & (fp ? ~16u : ~0u);
  if (!G.ipsr && (G.control & 2u)) { G.psp = sp; R[13] = G.msp; } else R[13] = sp;
  G.control &= ~6u; G.ipsr = (uint32_t)n; G.excl_ok = 0; probe_side = 1;
  ex_p[n] = 0; ex_a[n] = 1; irq_count[n]++;
  uint32_t v = rd32((SCB->VTOR & 0xFFFFFF80u) + 4u * (uint32_t)n);
  if (!(v & 1u) || !fetch_ok(v & ~1u)) { emit("X Il vettore dell'eccezione %d contiene 0x%08x, che non è una funzione.", n, (unsigned)v); blocco("tabella dei vettori non valida"); return; }
  R[15] = v & ~1u; G.left -= 12;
}
static void eccezione_esci(uint32_t u)
{
  int n = (int)G.ipsr, fp = !(u & 16u);
  ex_a[n] = 0;
  if (n != 2) G.faultmask = 0;
  if (ex_l[n]) ex_p[n] = 1;                            /* la periferica chiede ancora: flag non azzerato */
  if (u & 4u) { G.msp = R[13]; R[13] = G.psp; G.control |= 2u; }
  uint32_t sp = R[13], dim = fp ? 104u : 32u;
  if (!mem_ok(sp, dim)) { emit("X Fine di un interrupt con lo stack rovinato (SP = 0x%08x).", (unsigned)sp); blocco("non può ripristinare i registri"); return; }
  u32u *f = (u32u *)(ram + (sp - RAM0));
  R[0] = f[0]; R[1] = f[1]; R[2] = f[2]; R[3] = f[3]; R[12] = f[4]; R[14] = f[5]; R[15] = f[6] & ~1u;
  xpsr_metti(f[7]); G.ipsr = f[7] & 0x1FFu;
  if (fp) { for (int i = 0; i < 16; i++) S.u[i] = f[8 + i]; G.fpscr = f[24]; G.control |= 4u; } else G.control &= ~4u;
  R[13] = sp + dim + ((f[7] >> 9) & 1u) * 4u;
  G.excl_ok = 0; G.left -= 10;
  if (!G.ipsr && (SCB->SCR & 2u)) G.sleep = 1;         /* SLEEPONEXIT */
  emu_irq_chiedi();
}
static void fault(int n, uint32_t bit, const char *testo)
{
  static int volte;
  uint32_t pc = pc_di(G.ci);
  SCB->CFSR |= bit; R[15] = pc; G.fault = 1; probe_side = 1;
  if (volte++ < 10) emit("X HardFault: %s, nell'istruzione all'indirizzo 0x%08x (@%08x@).", testo, (unsigned)pc, (unsigned)pc);
  int abil = n == 6 ? (SCB->SHCSR >> 18) & 1u : (SCB->SHCSR >> 17) & 1u;
  if (abil && ex_liv(n) < ex_ora()) { eccezione(n); return; }
  if (ex_ora() <= -1) { blocco("un errore dentro HardFault_Handler"); return; }
  SCB->HFSR |= 1u << 30; eccezione(3);
}
static void usage_fault(uint32_t bit, const char *testo) { fault(6, bit, testo); }
static void bus_fault(uint32_t a, int scrive)
{
  if (G.in_dma) { G.in_dma = 2; return; }
  char b[200];
  snprintf(b, sizeof b, "il programma %s all'indirizzo 0x%08x, dove non c'è memoria (puntatore non inizializzato o fuori da un array?)", scrive ? "scrive" : "legge", (unsigned)a);
  SCB->BFAR = a; fault(5, 0x8200u, b);
}

static uint32_t mrs(uint32_t s)
{
  switch (s) {
    case 0: case 1: case 2: case 3: return xpsr_flag() | (s & 1u ? G.ipsr : 0);
    case 5: case 6: case 7: return s & 1u ? G.ipsr : 0;
    case 8: return !G.ipsr && (G.control & 2u) ? G.msp : R[13];
    case 9: return !G.ipsr && (G.control & 2u) ? R[13] : G.psp;
    case 16: return G.primask; case 17: case 18: return G.basepri; case 19: return G.faultmask;
    case 20: return G.control;
  }
  return 0;
}
static void msr(uint32_t s, uint32_t mask, uint32_t v)
{
  int psp = !G.ipsr && (G.control & 2u);
  if ((G.control & 1u) && !G.ipsr && s >= 5) return;
  switch (s) {
    case 0: case 1: case 2: case 3: { uint32_t k = xpsr_flag(); if (mask & 2u) k = (k & ~0xF8000000u) | (v & 0xF8000000u); if (mask & 1u) k = (k & ~0xF0000u) | (v & 0xF0000u); xpsr_metti(k); break; }
    case 8: if (psp) G.msp = v & ~3u; else R[13] = v & ~3u; break;
    case 9: if (psp) R[13] = v & ~3u; else G.psp = v & ~3u; break;
    case 16: G.primask = v & 1u; emu_irq_chiedi(); break;
    case 17: G.basepri = v & 0xF0u; emu_irq_chiedi(); break;
    case 18: v &= 0xF0u; if (v && (!G.basepri || v < G.basepri)) { G.basepri = v; emu_irq_chiedi(); } break;
    case 19: G.faultmask = v & 1u; emu_irq_chiedi(); break;
    case 20:
      if (!G.ipsr && ((v ^ G.control) & 2u)) { if (v & 2u) { G.msp = R[13]; R[13] = G.psp; } else { G.psp = R[13]; R[13] = G.msp; } G.control ^= 2u; }
      G.control = (G.control & 2u) | (v & 5u); break;
  }
  probe_side = 1;
}

#include "emu_per.c"

/* ------------------------------------------------------------------ */
/* Tempo                                                               */
static uint64_t ms_c0, ms_cpm = 16000;
static double dev_now(void) { double f = (double)(int64_t)(now() - ms_c0) / (double)ms_cpm; return (double)atomic_load(&sim_ms) + (f < 0 ? 0 : f); }

static uint64_t sy_c0; static uint32_t sy_val;       /* SysTick: valore sy_val al ciclo sy_c0 */
static uint32_t sy_div(void) { return SysTick->CTRL & 4u ? 1u : 8u; }
static void syst_sync(void)
{
  if (!(SysTick->CTRL & 1u)) { sy_c0 = now(); return; }
  uint64_t n = (now() - sy_c0) / sy_div(); uint32_t ld = SysTick->LOAD & 0xFFFFFFu;
  sy_c0 += n * sy_div();
  if (n <= sy_val && !(n == sy_val && n)) { sy_val -= (uint32_t)n; return; }
  if (!ld) { sy_val = 0; return; }
  uint64_t oltre = n - sy_val;                         /* 0 = appena arrivato a zero */
  SysTick->CTRL |= SysTick_CTRL_COUNTFLAG_Msk;
  if (SysTick->CTRL & 2u) pend_irq(-1);
  uint32_t r = (uint32_t)(oltre % (ld + 1u));
  sy_val = r ? ld + 1u - r : 0;
}
static void syst_agenda(void)
{
  uint32_t ld = SysTick->LOAD & 0xFFFFFFu;
  if (!(SysTick->CTRL & 1u) || (!ld && !sy_val)) { ev[EV_SYST] = MAI; return; }
  ev_set(EV_SYST, sy_c0 + (uint64_t)(sy_val ? sy_val : ld + 1u) * sy_div());
}

static void fine_passo(void)                            /* prossimo fronte dell'eco dell'HC-SR04 (chiamata da echo_update_any) */
{
  double m = 1e300, t = dev_now();
  for (int i = 0; i < NBUS; i++) if (bdev[i].type == 'H' && bdev[i].e_down > 0) { double e = bdev[i].e_lv ? bdev[i].e_down : bdev[i].e_up; if (e < m) m = e; }
  if (m > 1e299) { ev[EV_ECHO] = MAI; return; }
  ev_set(EV_ECHO, m <= t ? now() + 1u : ms_c0 + (uint64_t)ceil((m - (double)atomic_load(&sim_ms)) * (double)ms_cpm) + 1u);
}

static void clock_cambia(void)
{
  uint64_t n = cycles_per_ms(), t = now(); uint32_t h = clk_hclk();
  if (n != ms_cpm) { double f = (double)(t - ms_c0) / (double)ms_cpm; ms_c0 = t - (uint64_t)(f * (double)n); ms_cpm = n; ev_set(EV_MS, ms_c0 + n); }
  for (int i = 0; i < 8; i++) { tim_tick(i); et[i].c0 = t; tim_agenda(i); }
  syst_agenda(); if (echo_any) fine_passo();
  if (h > 84000000u) WARN_ONCE(124, "Il clock HCLK è %.0f MHz: lo STM32F401 arriva al massimo a 84 MHz.", h / 1e6);
  if (h > ((FLASH->ACR & 15u) + 1u) * 30000000u) WARN_ONCE(125, "HCLK a %.0f MHz con FLASH_LATENCY_%u: la flash è troppo lenta per quel clock, sulla scheda vera il programma si blocca (servono %u attese).", h / 1e6, (unsigned)(FLASH->ACR & 15u), (unsigned)((h - 1u) / 30000000u));
}

static uint32_t tick_ind;                               /* dov'è uwTick nella RAM del programma */
static void ms_evento(void)
{
  ms_c0 = ev[EV_MS]; atomic_fetch_add(&sim_ms, 1); ev_set(EV_MS, ms_c0 + ms_cpm);
  if (tick_ind) uwTick = rd32(tick_ind);
  primask = (int)G.primask;
  pace(); read_commands();
  process_inputs();
  tim_sync_all(); update_pins(1);
  bus_step(); devs_step(); emit_changes();
  for (int i = 0; i < 4; i++) if (sp[i].n && !sp[i].occ) spi_manda(i);
  tx_flush(); comm_tick(); out_flush();
}
static void rinasci(int codice);
static void ev_esegui(void)
{
  uint64_t t = now();
  for (int i = NEV - 1; i >= 0; i--) {
    if (ev[i] > t) continue;
    probe_side = 1;
    if (i == EV_MS) ms_evento();
    else if (i == EV_SYST) { syst_sync(); syst_agenda(); }
    else if (i < EV_UTX) { tim_sync(i - EV_TIM); tim_agenda(i - EV_TIM); }
    else if (i < EV_URX) uart_tx_fatto(i - EV_UTX);
    else if (i < EV_ADC) uart_rx_fatto(i - EV_URX);
    else if (i == EV_ADC) adc_fatto();
    else if (i < EV_SPI) i2c_passo(i - EV_I2C);
    else if (i < EV_DMA) spi_fatto(i - EV_SPI);
    else if (i < EV_ECHO) { ev[i] = MAI; int g = 65536; while (g-- && (DST(1, i - EV_DMA)->CR & 1u) && dma_uno(1, i - EV_DMA)) {} }
    else if (i == EV_ECHO) { ev[i] = MAI; echo_fine(dev_now()); if (echo_any) fine_passo(); }
    else { emit("X Il watchdog (IWDG) è scaduto: il programma non l'ha ricaricato in tempo (HAL_IWDG_Refresh) e il micro si riavvia."); rinasci(42); }
  }
}

/* ------------------------------------------------------------------ */
/* Memoria                                                             */
static uint32_t scs_r(uint32_t a)                        /* 0xE000 0000 …: SysTick, NVIC, SCB, DWT */
{
  uint32_t o = a - 0xE000E000u;
  if (a == 0xE0001004u) { probe_side = 1; return (uint32_t)now() - DWT->CYCCNT; }     /* CYCCNT tiene lo spostamento rispetto ai cicli veri */
  if (o == 0x10) { syst_sync(); uint32_t v = SysTick->CTRL; if (v & 0x10000u) { SysTick->CTRL = v & ~0x10000u; probe_side = 1; } return v; }
  if (o == 0x18) { syst_sync(); probe_side = 1; return sy_val; }
  if (o >= 0x180 && o < 0x1A0) return NVIC->ISER[(o - 0x180) >> 2];
  if ((o >= 0x200 && o < 0x220) || (o >= 0x280 && o < 0x2A0) || (o >= 0x300 && o < 0x320)) {
    uint32_t v = 0, k = ((o & 0x7Fu) >> 2) * 32u; const uint8_t *q = o < 0x300 ? ex_p : ex_a;
    for (uint32_t i = 0; i < 32 && k + i + 16u < NEX; i++) v |= (uint32_t)q[k + i + 16u] << i;
    return v;
  }
  if (o == 0xD04) {
    int b = ex_scegli(256), n = 0; for (int i = 1; i < NEX; i++) n += ex_a[i];
    return G.ipsr | (n <= 1 ? 1u << 11 : 0) | (uint32_t)b << 12 | (b >= 16 ? 1u << 22 : 0) | (uint32_t)ex_p[15] << 26 | (uint32_t)ex_p[14] << 28;
  }
  if (o == 0xD0C) return 0xFA050000u | (SCB->AIRCR & 0x700u);
  if (o == 0xD24) return SCB->SHCSR | (uint32_t)ex_a[11] << 7 | (uint32_t)ex_a[14] << 10 | (uint32_t)ex_a[15] << 11;
  return PER(a);
}
static void scs_w(uint32_t a, uint32_t v)
{
  uint32_t o = a - 0xE000E000u;
  probe_side = 1;
  if (a == 0xE0001004u) { DWT->CYCCNT = (uint32_t)now() - v; return; }
  if (o == 0x10) { syst_sync(); SysTick->CTRL = v & 7u; sy_c0 = now(); syst_agenda(); return; }
  if (o == 0x14) { syst_sync(); SysTick->LOAD = v & 0xFFFFFFu; syst_agenda(); return; }
  if (o == 0x18) { sy_val = 0; sy_c0 = now(); SysTick->CTRL &= ~0x10000u; syst_agenda(); return; }
  if (o >= 0x100 && o < 0x120) { NVIC->ISER[(o - 0x100) >> 2] |= v; emu_irq_chiedi(); return; }
  if (o >= 0x180 && o < 0x1A0) { NVIC->ISER[(o - 0x180) >> 2] &= ~v; return; }
  if ((o >= 0x200 && o < 0x220) || (o >= 0x280 && o < 0x2A0)) {
    uint32_t k = ((o & 0x7Fu) >> 2) * 32u + 16u;
    for (uint32_t i = 0; i < 32 && k + i < NEX; i++) if ((v >> i) & 1u) ex_p[k + i] = o < 0x280 ? 1 : ex_l[k + i] != 0 && !ex_a[k + i];
    emu_irq_chiedi(); return;
  }
  if (o == 0xD04) { if (v & 1u << 28) ex_p[14] = 1; if (v & 1u << 27) ex_p[14] = 0; if (v & 1u << 26) ex_p[15] = 1; if (v & 1u << 25) ex_p[15] = 0; if (v & 1u << 31) ex_p[2] = 1; emu_irq_chiedi(); return; }
  if (o == 0xD0C) { if (v >> 16 != 0x5FAu) return; SCB->AIRCR = v & 0x700u; if (v & 4u) { emit("Z"); rinasci(42); } emu_irq_chiedi(); return; }
  if (o == 0xD28 || o == 0xD2C) { PER(a) &= ~v; return; }
  if (o == 0xF00) { if ((v & 0x1FFu) + 16u < NEX) pend_irq((int)(v & 0x1FFu)); return; }
  if (o == 0xD94 && (v & 1u)) WARN_ONCE(126, "Il programma accende la MPU: l'emulatore non controlla le regioni protette.");
  if (o == 0xD00) return;
  PER(a) = v;
  if ((o >= 0x400 && o < 0x500) || (o >= 0xD18 && o < 0xD24)) emu_irq_chiedi();
}
static int e_per(uint32_t a) { return a - 0x40000000u < 0x30000u; }
static int e_core(uint32_t a) { return a - 0xE0000000u < 0x43000u; }
static uint32_t rd_slow(uint32_t a, int n)
{
  uint32_t o = a - RAM0;
  if (o < ram_sz && o + (uint32_t)n <= ram_sz) { if (wp_n && !G.in_dma) wp_check(a, (uint32_t)n, 2); return n == 4 ? *(u32u *)(ram + o) : n == 2 ? *(u16u *)(ram + o) : ram[o]; }
  if ((o = a - FLASH0) < FLASH_SZ || (o = a) < FLASH_SZ) { if (wp_n && !G.in_dma) wp_check(a, (uint32_t)n, 2); return n == 4 ? *(u32u *)(flash + o) : n == 2 ? *(u16u *)(flash + o) : flash[o]; }
  if (e_per(a)) return per_r(a & ~3u) >> ((a & 3u) * 8u);
  if (e_core(a)) return scs_r(a & ~3u) >> ((a & 3u) * 8u);
  if (a - 0x42000000u < 0x30000u * 32u) { uint32_t b = (a - 0x42000000u) >> 5; return (per_r(0x40000000u + (b & ~3u)) >> ((b & 3u) * 8u + ((a >> 2) & 7u))) & 1u; }   /* bit-band */
  if (a - 0x22000000u < ram_sz * 32u) return (ram[(a - 0x22000000u) >> 5] >> ((a >> 2) & 7u)) & 1u;
  if (a - 0x1FFF7800u < 0x400u) return *(u32u *)hp(a);
  if (a - 0x50000000u < 0x40000u) { WARN_ONCE(127, "Il programma usa la USB OTG (0x%08x), che questo emulatore non ha.", (unsigned)a); return 0; }
  bus_fault(a, 0);
  return 0;
}
static void wr_slow(uint32_t a, uint32_t v, int n)
{
  uint32_t o = a - RAM0;
  if (o < ram_sz && o + (uint32_t)n <= ram_sz) {
    if (probing) { probe_store(a); if ((a & 3u) + (uint32_t)n > 4u) probe_store(a + 3u); }
    if (wp_n && !G.in_dma) wp_check(a, (uint32_t)n, 1);
    if (n == 4) *(u32u *)(ram + o) = v; else if (n == 2) *(u16u *)(ram + o) = (uint16_t)v; else ram[o] = (uint8_t)v;
    return;
  }
  if (e_per(a) || e_core(a)) {
    uint32_t w = a & ~3u, sh = (a & 3u) * 8u;
    if (n < 4) {
      uint32_t m = (n == 2 ? 0xFFFFu : 0xFFu) << sh, r = w & 0x3FFu, x = v << sh & m;
      const blk_t *b = e_per(a) ? blk_cerca(w - 0x40000000u) : NULL;
      int dati = b && ((b->tipo == B_USART && r == 4) || (b->tipo == B_SPI && r == 0xC) || (b->tipo == B_I2C && r == 0x10) || (b->tipo == B_CRC && r == 0));
      int azione = (b && ((b->tipo == B_GPIO && r == 0x18) || (b->tipo == B_EXTI && r >= 0x10) || (b->tipo == B_DMA && r >= 8 && r < 16) || (b->tipo == B_TIM && r == 0x14) || (b->tipo == B_FLASH && r == 0xC)))
                 || (e_core(a) && (w - 0xE000E100u < 0x200u || w == 0xE000ED04u || w == 0xE000ED28u));
      v = dati ? v & (m >> sh) : azione ? x : (PER(w) & ~m) | x;
    }
    if (e_per(a)) per_w(w, v); else scs_w(w, v);
    return;
  }
  if (a - 0x42000000u < 0x30000u * 32u) {
    uint32_t b = (a - 0x42000000u) >> 5, w = 0x40000000u + (b & ~3u), k = (b & 3u) * 8u + ((a >> 2) & 7u), old = per_r(w);
    per_w(w, v & 1u ? old | 1u << k : old & ~(1u << k)); return;
  }
  if (a - 0x22000000u < ram_sz * 32u) {
    uint32_t b = (a - 0x22000000u) >> 5, k = (a >> 2) & 7u; if (probing) probe_store(RAM0 + b);
    ram[b] = (uint8_t)(v & 1u ? ram[b] | 1u << k : ram[b] & ~(1u << k)); return;
  }
  if ((o = a - FLASH0) < FLASH_SZ) {
    if (!(FLASH->CR & FLASH_CR_PG)) { FLASH->SR |= FLASH_SR_PGSERR; WARN_ONCE(88, "Il programma scrive in flash (0x%08x, @%08x@) senza averla sbloccata: la scrittura non ha effetto (puntatore a una costante?).", (unsigned)a, (unsigned)G_PC); return; }
    for (int i = 0; i < n; i++) flash[o + (uint32_t)i] &= (uint8_t)(v >> (8 * i));       /* la flash può solo passare da 1 a 0 */
    dec_scorda(a, (uint32_t)n); FLASH->SR |= FLASH_SR_EOP; G.left -= (int32_t)(clk_hclk() / 1000000u * 16u); probe_side = 1;
    return;
  }
  if (a - 0x50000000u < 0x40000u) { WARN_ONCE(127, "Il programma usa la USB OTG (0x%08x), che questo emulatore non ha.", (unsigned)a); return; }
  bus_fault(a, 1);
}

/* lettura senza effetti (debug, variabili osservate) */
static int dbg_leggi(uint32_t a, uint8_t *b)
{
  if (a - RAM0 < ram_sz) *b = ram[a - RAM0];
  else if (a - FLASH0 < FLASH_SZ) *b = flash[a - FLASH0];
  else if (a < FLASH_SZ) *b = flash[a];
  else if (e_per(a) && blk_cerca(a - 0x40000000u)) { const blk_t *k = blk_cerca(a - 0x40000000u); if (k->tipo == B_TIM) tim_sync(k->idx); *b = *hp(a); }
  else if (e_core(a) || a - 0x1FFF7800u < 0x400u) *b = *hp(a);
  else return 0;
  return 1;
}
static void watch_poll(void)
{
  for (int i = 0; i < NWATCH; i++) {
    watch_t *w = &watches[i]; uint8_t b[512]; int ok = w->used;
    for (uint32_t k = 0; k < w->size && ok; k++) ok = dbg_leggi(w->addr + k, &b[k]);
    if (!ok || (w->have && !memcmp(b, w->last, w->size))) continue;
    memcpy(w->last, b, w->size); w->have = 1;
    char p[16]; char h[1025]; hexbytes(h, b, (int)w->size); snprintf(p, sizeof p, "Y %d ", i); out_put(p, (uint32_t)strlen(p)); out_put(h, 2 * w->size); out_put("\n", 1);
  }
}

/* ------------------------------------------------------------------ */
/* Debug                                                               */
static int dbg_fermo;
static struct { int on, over; uint32_t lo, hi; } pas;
static struct { int on; uint32_t pc, sp; } tmp;
/* quello che resta dopo un reset (la pagina o l'app lo ricopiano nella nuova copia del WebAssembly, con la flash) */
static struct { uint32_t magia, fermo, dbg_on, csr, tick; uint32_t nbp, bp[NBP], nwp, wp[NWP][3]; } resta;

static void bp_metti(uint32_t a, int tipo)
{
  int b = bp_trova(a);
  if (b >= 0) { bp_tipo[b] |= (uint8_t)tipo; return; }
  if (bp_n >= NBP) return;
  bp_a[bp_n] = a; bp_tipo[bp_n] = (uint8_t)tipo; bp_op[bp_n] = OP_UNDEF; b = bp_n++;
  if (a - FLASH0 < FLASH_SZ) { ins_t *d = &dec[(a - FLASH0) >> 1]; if (d->op != OP_DECODE) { bp_op[b] = d->op; d->op = OP_BP; } }
}
static void bp_togli(uint32_t a, int tipo)
{
  int b = bp_trova(a);
  if (b < 0 || (bp_tipo[b] &= (uint8_t)~tipo)) return;
  if (a - FLASH0 < FLASH_SZ) { ins_t *d = &dec[(a - FLASH0) >> 1]; if (d->op == OP_BP) d->op = bp_op[b]; }
  bp_n--; bp_a[b] = bp_a[bp_n]; bp_tipo[b] = bp_tipo[bp_n]; bp_op[b] = bp_op[bp_n];
}
static void rinasci(int codice)                          /* reset del micro: 42 chiesto dal programma, 43 dal debugger */
{
  resta.magia = 0x5E7A; resta.dbg_on = (uint32_t)dbg_on; resta.tick = tick_ind;
  if (codice == 42) resta.fermo = 0;
  resta.csr = codice == 42 ? (ev[EV_IWDG] <= now() ? RCC_CSR_IWDGRSTF : RCC_CSR_SFTRSTF) | RCC_CSR_PINRSTF : RCC_CSR_PINRSTF;
  resta.nbp = 0; for (int i = 0; i < bp_n; i++) if (bp_tipo[i] & 1u) resta.bp[resta.nbp++] = bp_a[i];
  resta.nwp = (uint32_t)wp_n; for (int i = 0; i < wp_n; i++) { resta.wp[i][0] = wp[i].a; resta.wp[i][1] = wp[i].n; resta.wp[i][2] = (uint32_t)wp[i].tipo; }
  tx_flush(); out_flush();
  exit(codice);
}
static uint32_t dbg_reg(int n)
{
  if (n < 16) return R[n];
  if (n == 16) return xpsr_flag() | 1u << 24 | G.ipsr;
  if (n == 17) return mrs(8);
  if (n == 18) return mrs(9);
  if (n == 19) return G.primask | G.basepri << 8 | G.faultmask << 16 | G.control << 24;
  if (n == 20) return G.fpscr;
  return n < 53 ? S.u[n - 21] : 0;
}
static void dbg_reg_w(int n, uint32_t v)
{
  if (n == 15) R[15] = v & ~1u;
  else if (n == 13) R[13] = v & ~3u;
  else if (n < 15) R[n] = v;
  else if (n == 16) xpsr_metti(v);
  else if (n == 17) msr(8, 0, v);
  else if (n == 18) msr(9, 0, v);
  else if (n == 19) { G.primask = v & 1u; G.basepri = (v >> 8) & 0xF0u; G.faultmask = (v >> 16) & 1u; msr(20, 0, v >> 24); any_pend = 1; }
  else if (n == 20) G.fpscr = v;
  else if (n < 53) S.u[n - 21] = v;
}
static void riparti(void) { dbg_fermo = 0; if (bp_trova(R[15]) >= 0) bp_salta = R[15]; }
static void emu_comando(char *l)
{
  char c = l[1] == ' ' ? l[2] : 0, *p = l + 3; uint32_t v[4] = {0}; int n = 0;
  if (!c) return;
  for (char *q = p, *e; n < 4; n++, q = e) { v[n] = (uint32_t)strtoul(q, &e, 16); if (e == q) break; }
  int tutti = strchr(p, '*') != NULL;
  switch (c) {
    case 'x': dbg_on = 1; if (v[0]) { G.stop = STOP_PAUSA; kick(); } break;
    case 'h': if (!dbg_fermo) { G.stop = STOP_PAUSA; kick(); } else emit("a s pausa %08x 0", (unsigned)R[15]); break;
    case 'c': if (dbg_fermo) { pas.on = 0; riparti(); emit("a c"); } break;
    case 's': if (dbg_fermo) { pas.on = 1; pas.lo = v[0]; pas.hi = v[1]; pas.over = v[2] != 0; riparti(); } break;
    case 'u': if (dbg_fermo) { pas.on = 0; tmp.on = 1; tmp.pc = v[0] & ~1u; tmp.sp = v[1]; bp_metti(tmp.pc, 2); riparti(); emit("a c"); } break;
    case 'b': bp_metti(v[0] & ~1u, 1); break;
    case 'B': if (tutti) { for (int i = bp_n - 1; i >= 0; i--) bp_togli(bp_a[i], 1); } else bp_togli(v[0] & ~1u, 1); break;
    case 'w': if (wp_n < NWP && v[1]) { wp[wp_n].a = v[0]; wp[wp_n].n = v[1]; wp[wp_n++].tipo = (int)(v[2] & 3u); } lim_aggiorna(); break;
    case 'W': if (tutti) wp_n = 0; else for (int i = 0; i < wp_n; i++) if (wp[i].a == v[0]) { wp[i] = wp[--wp_n]; break; } lim_aggiorna(); break;
    case 'r': { char b[500]; int o = 0; for (int i = 0; i < 53; i++) o += snprintf(b + o, sizeof b - (size_t)o, "%08x", (unsigned)dbg_reg(i)); emit("a r %s", b); break; }
    case 'R': dbg_reg_w((int)v[0], v[1]); break;
    case 'm': {
      static char b[4100]; uint32_t k = v[2] > 2000 ? 2000 : v[2]; int o = 0;
      for (uint32_t i = 0; i < k; i++) { uint8_t x; if (dbg_leggi(v[1] + i, &x)) { b[o++] = "0123456789abcdef"[x >> 4]; b[o++] = "0123456789abcdef"[x & 15]; } else { b[o++] = 'x'; b[o++] = 'x'; } }
      b[o] = 0; emit("a m %x %08x %s", (unsigned)v[0], (unsigned)v[1], b); break;
    }
    case 'M': {
      char *q; uint32_t a = (uint32_t)strtoul(p, &q, 16), a0 = a; while (*q == ' ') q++;
      if (e_per(a) || e_core(a)) {                         /* un registro: con i suoi effetti, a parole intere se possibile */
        uint32_t x = 0; int k = 0; for (; hexval(q[0]) >= 0 && hexval(q[1]) >= 0 && k < 4; k++, q += 2) x |= (uint32_t)(hexval(q[0]) * 16 + hexval(q[1])) << (8 * k);
        if (k) wr_slow(a, x, k >= 4 ? 4 : k >= 2 ? 2 : 1); break;
      }
      for (; hexval(q[0]) >= 0 && hexval(q[1]) >= 0; q += 2, a++) { uint8_t x = (uint8_t)(hexval(q[0]) * 16 + hexval(q[1])); if (a - RAM0 < ram_sz) ram[a - RAM0] = x; else if (a - FLASH0 < FLASH_SZ) flash[a - FLASH0] = x; }
      if (a0 - FLASH0 < FLASH_SZ && a > a0) { for (int i = 0; i < bp_n; i++) if (bp_a[i] >= a0 && bp_a[i] < a) bp_op[i] = OP_UNDEF; dec_scorda(a0, a - a0); }
      break;
    }
    case 'z': resta.fermo = v[0]; rinasci(43); break;
    case 't': tick_ind = v[0]; break;
    case 'k': emit("a k %x", (unsigned)v[0]); break;
  }
}
/* la CPU si è fermata: decide se è una fermata vera e, se sì, aspetta i comandi */
static void ferma(void)
{
  static const char *const perche[] = {"", "bp", "pausa", "bkpt", "wp", "", "passo"};
  int m = G.stop; uint32_t ind = m == STOP_WP ? stop_addr : 0;
  G.stop = STOP_NO; G.fault = 0;
  if (m == STOP_BKPT && !dbg_on) { G.ci = ip_di(R[15]); fault(3, 0, "istruzione BKPT senza un debugger collegato"); G.fault = 0; return; }
  if (m == STOP_BP) {
    int b = bp_trova(R[15]), t = b >= 0 ? bp_tipo[b] : 0;
    int mio = tmp.on && (t & 2) && R[13] >= tmp.sp;
    if (!(t & 1) && !mio) { bp_salta = R[15]; return; }
    if (!(t & 1)) {
      tmp.on = 0; bp_togli(R[15], 2);
      if (pas.on && R[15] >= pas.lo && R[15] < pas.hi) return;
      m = STOP_PASSO;
    }
  }
  if (tmp.on) { tmp.on = 0; bp_togli(tmp.pc, 2); }
  pas.on = 0; dbg_fermo = 1; if (probing) probe_fine();
  tim_sync_all(); update_pins(1); emit_changes(); tx_flush();
  if (tick_ind) uwTick = rd32(tick_ind);
  emit("a s %s %08x %x", perche[m], (unsigned)R[15], (unsigned)ind);
  out_flush();
  while (dbg_fermo) { sv_sleep(20); read_commands(); tx_flush(); out_flush(); }
  next_deadline = sv_now();
}
static void corri_a(uint32_t pc, uint32_t sp_) { tmp.on = 1; tmp.pc = pc; tmp.sp = sp_; bp_metti(pc, 2); }
static void un_passo(void)
{
  uint32_t pc = R[15], h = fetch16(pc), sp0 = R[13], dopo = 0;
  if ((h & 0xFF87u) == 0x4780u) dopo = pc + 2u;
  else if ((h & 0xF800u) == 0xF000u && (fetch16(pc + 2u) & 0xD000u) == 0xD000u) dopo = pc + 4u;
  G.slice_end = now() + 1u; G.left = 1; run();
  if (G.stop || (R[15] >= pas.lo && R[15] < pas.hi)) return;
  if (dopo && pas.over && R[15] != dopo) { corri_a(dopo, sp0); return; }
  G.stop = STOP_PASSO;
}

/* ------------------------------------------------------------------ */
#define ESPORTA(n) __attribute__((export_name(n), used))
ESPORTA("emu_flash") uint8_t *emu_flash(void) { return flash; }
ESPORTA("emu_ram") uint8_t *emu_ram(void) { return ram; }
ESPORTA("emu_resta") void *emu_resta(void) { return &resta; }
ESPORTA("emu_resta_dim") uint32_t emu_resta_dim(void) { return sizeof resta; }
ESPORTA("emu_saltati") double emu_saltati(void) { return (double)cicli_saltati; }

static void emu_init(void)
{
  G.slice_end = 1u << 24;                                 /* il tempo non parte da 0: c'è posto per andare un po' indietro */
  for (int i = 0; i < NEV; i++) ev[i] = MAI;
  sim_init(); blk_init(); G.nz = 1; lim_aggiorna();
  for (int i = 0; i < 8; i++) tim_reset(i);
  for (int i = 0; i < 3; i++) { uart_reset(i); us[i].tx = -1; ii[i]->TRISE = 2; }
  for (int i = 0; i < 4; i++) { ss[i]->SR = 2; ss[i]->CRCPR = 7; }
  for (int d = 0; d < 2; d++) for (int s = 0; s < 8; s++) DST(d, s)->FCR = 0x21u;
  ADC1->HTR = 0xFFF; IWDG->RLR = 0xFFF; FLASH->CR = FLASH_CR_LOCK; FLASH->OPTCR = 0x0FFFAAEDu;
  PWR->CR = 0x8000u; RCC->AHB1LPENR = 0x0061900Fu; SCB->CCR = 0x200u; DWT->CTRL = 0x40000000u; SCB->AIRCR = 0;
  *(volatile uint32_t *)(uintptr_t)(0x7F0000u + 0x7A2Au - 2u) = 1502u << 16;       /* VREFINT_CAL */
  *(volatile uint32_t *)(uintptr_t)(0x7F0000u + 0x7A2Cu) = 943u | 1192u << 16;       /* TS_CAL1 (30 °C), TS_CAL2 (110 °C) */
  if (resta.magia == 0x5E7A) {
    dbg_on = (int)resta.dbg_on; RCC->CSR = resta.csr; tick_ind = resta.tick;
    for (uint32_t i = 0; i < resta.nbp; i++) bp_metti(resta.bp[i], 1);
    for (uint32_t i = 0; i < resta.nwp; i++) { wp[i].a = resta.wp[i][0]; wp[i].n = resta.wp[i][1]; wp[i].tipo = (int)resta.wp[i][2]; } wp_n = (int)resta.nwp;
    if (resta.fermo) G.stop = STOP_PAUSA;
    lim_aggiorna();
  }
  ms_c0 = now(); ms_cpm = cycles_per_ms(); ev[EV_MS] = ms_c0 + ms_cpm;
}

int main(void)
{
  emu_init();
  emit("H 0");
  emit("L Emulatore del Cortex-M4 pronto: esegue il file .elf di CubeIDE");
  next_deadline = sv_now();
  read_commands();
  R[13] = rd32(FLASH0); R[15] = rd32(FLASH0 + 4u) & ~1u; R[14] = 0xFFFFFFFFu;
  if (R[13] - RAM0 > ram_sz || !fetch_ok(R[15])) { emit("E La flash non contiene un programma per lo STM32F401 (stack 0x%08x, partenza 0x%08x).", (unsigned)R[13], (unsigned)R[15]); cpu_morta = 1; }
  update_pins(0); emit_changes(); out_flush();
  for (;;) {
    if (G.stop) { ferma(); continue; }
    if (any_pend && !cpu_morta) {
      any_pend = 0;
      if (G.sleep && ex_scegli(G.primask && !G.faultmask ? 256 : ex_ora())) G.sleep = 0;      /* WFI si sveglia anche con gli interrupt disabilitati */
      int n = ex_scegli(ex_ora());
      if (n) { uint32_t pc = R[15], sp0 = R[13]; any_pend = 1; eccezione(n); if (pas.on && !tmp.on) corri_a(pc, sp0); continue; }
    }
    uint64_t t = now(), m = MAI;
    for (int i = 0; i < NEV; i++) if (ev[i] < m) m = ev[i];
    if (m > t) {
      if (G.sleep == 2 && G.event) { G.sleep = 0; G.event = 0; }
      if (cpu_morta || G.sleep) { G.slice_end = m; G.left = 0; if (G.sleep && (SCB->SCR & 4u)) WARN_ONCE(89, "Il programma entra in STOP o STANDBY: l'emulatore li tratta come il modo Sleep (i clock non si fermano)."); }
      else if (pas.on && !tmp.on) un_passo();
      else { G.slice_end = m; G.left = m - t > 0x3FFFFFFFu ? 0x3FFFFFFF : (int32_t)(m - t); if (G.left == 0x3FFFFFFF) G.slice_end = t + 0x3FFFFFFFu; run(); }
    }
    ev_esegui();
  }
}
