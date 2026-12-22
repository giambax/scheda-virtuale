/*
 * emu_cpu.c — il processore Cortex-M4F del modo «.elf» (21/12/2026). Incluso da emu.c, non si compila da solo.
 *
 * Esegue le istruzioni Thumb-2 vere del file .elf (ARMv7E-M con FPU a precisione singola). Ogni istruzione della
 * flash si decodifica una volta sola in una voce di dec[] (operazione, registri, costante, cicli) e poi si esegue
 * da lì: è un interprete, ma senza il costo di rileggere i bit ogni volta.
 *
 * - run() esegue finché G.left (cicli che mancano al prossimo evento delle periferiche) non finisce.
 * - Giri a vuoto (HAL_Delay, while (!flag)): loop_check() riconosce un ciclo che torna identico (registri, memoria,
 *   nessuna periferica che cambia col tempo) e salta in un colpo un numero intero di giri fino al prossimo evento.
 *   Il risultato è lo stesso che eseguendoli tutti, cicli compresi.
 * - Breakpoint: la voce di dec[] diventa OP_BP (nessun costo quando non ci sono). Watchpoint: spengono la via
 *   veloce della RAM (ram_lim = 0) e ogni accesso passa dal controllo.
 * - Un'istruzione che non conosco non viene saltata: è un errore dichiarato (UsageFault, come sulla scheda, più
 *   il messaggio con indirizzo e codice).
 * Cicli: tabella del Cortex-M4 (TRM) con flash senza attese (l'acceleratore ART): sono circa quelli veri, non esatti.
 */
typedef uint32_t __attribute__((aligned(1), may_alias)) u32u;
typedef uint16_t __attribute__((aligned(1), may_alias)) u16u;

#define FLASH0 0x08000000u
#define FLASH_SZ 0x80000u
#define RAM0 0x20000000u
#define RAM_MAX 0x20000u                 /* spazio per 128 KB (STM32F411); la F401 ne ha 96 */
static uint8_t flash[FLASH_SZ + 8] __attribute__((aligned(8)));
static uint8_t ram[RAM_MAX + 8] __attribute__((aligned(8)));
static uint32_t ram_sz = 0x18000u;
static uint32_t ram_lim, ram_wlim;       /* limiti della via veloce per letture e scritture (0 = tutto dalla via lenta) */

typedef struct { uint8_t op, op2, a, b, c, cy, adv, cond; uint32_t imm; } ins_t;
#define NDEC (FLASH_SZ / 2u)
static ins_t dec[NDEC + 4];
static ins_t scr[4];                     /* istruzione eseguita dalla RAM (non si tiene in cache: la RAM può cambiare) */
static uint32_t scr_pc;
static uint32_t it_pc[4]; static uint8_t it_c[4]; static int it_n;    /* blocco IT in RAM */

static uint32_t R[16];                   /* R[15] vale solo fuori da run() */
static union { uint32_t u[32]; float f[32]; } S;
static struct {
  int32_t left;                          /* cicli fino a slice_end */
  uint64_t slice_end;
  uint32_t nz, cf, vf, q, ge;            /* flag: nz = ultimo risultato (N = bit 31, Z = vale 0) */
  uint32_t fpscr;
  uint32_t ipsr, primask, faultmask, basepri, control;
  uint32_t msp, psp;                     /* quello non in uso */
  const ins_t *ci;                       /* istruzione in corso (per i messaggi e i fault) */
  int fault;                             /* l'accesso in corso ha fallito: run() esce */
  int stop;                              /* motivo per fermarsi (STOP_…) */
  int sleep, event;
  uint32_t excl; int excl_ok;
  int in_dma;                            /* accesso del DMA: un indirizzo sbagliato non è un fault della CPU (diventa 2) */
} G;
enum { STOP_NO, STOP_BP, STOP_PAUSA, STOP_BKPT, STOP_WP, STOP_BLOCCO, STOP_PASSO };
static uint32_t stop_addr;

static uint64_t now(void) { return G.slice_end - (int64_t)G.left; }
/* fa finire subito la fetta di run() (evento nuovo, interrupt, fermata) senza spostare il tempo */
static void kick(void) { if (G.left > 0) { G.slice_end -= (uint64_t)G.left; G.left = 0; } }

/* ---- breakpoint ---- */
#define NBP 512
static uint32_t bp_a[NBP]; static uint8_t bp_op[NBP], bp_tipo[NBP]; static int bp_n;    /* tipo: bit 0 utente, bit 1 temporaneo */
static uint32_t bp_salta = 1;            /* indirizzo su cui il breakpoint si ignora una volta (si riparte da lì) */
static int bp_trova(uint32_t a) { for (int i = 0; i < bp_n; i++) if (bp_a[i] == a) return i; return -1; }

/* ---- watchpoint ---- */
#define NWP 16
static struct { uint32_t a, n; int tipo; } wp[NWP]; static int wp_n;                   /* tipo: 1 scrittura, 2 lettura, 3 tutte e due */
static void lim_aggiorna(void);
static void wp_check(uint32_t a, uint32_t n, int tipo)
{
  for (int i = 0; i < wp_n; i++)
    if ((wp[i].tipo & tipo) && a < wp[i].a + wp[i].n && wp[i].a < a + n) { G.stop = STOP_WP; stop_addr = wp[i].a; kick(); return; }
}

enum {
  OP_DECODE = 0, OP_COND, OP_BP, OP_RAMNEXT, OP_UNDEF, OP_NOP,
  OP_MOV_I, OP_MOVS_I, OP_MOV_R, OP_MOVS_R, OP_MVN_R, OP_MVNS_R, OP_MOV_PC, OP_MOVT,
  OP_ADD_I, OP_ADDS_I, OP_SUBS_I, OP_RSB_I, OP_RSBS_I, OP_CMP_I, OP_CMN_I, OP_TST_I,
  OP_AND_I, OP_ANDS_I, OP_ORR_I, OP_ORRS_I, OP_EOR_I, OP_EORS_I,
  OP_ADD_R, OP_ADDS_R, OP_SUB_R, OP_SUBS_R, OP_CMP_R, OP_CMN_R, OP_TST_R, OP_ADC_R, OP_ADCS_R, OP_SBC_R, OP_SBCS_R,
  OP_AND_R, OP_ANDS_R, OP_ORR_R, OP_ORRS_R, OP_EOR_R, OP_EORS_R, OP_BIC_R, OP_BICS_R, OP_ADD_PC,
  OP_LSL_I, OP_LSLS_I, OP_LSR_I, OP_LSRS_I, OP_ASR_I, OP_ASRS_I, OP_SHR, OP_SHRS,
  OP_DPG_R, OP_DPG_I,
  OP_MUL, OP_MULS, OP_MLA, OP_MLS, OP_UMULL, OP_SMULL, OP_UMLAL, OP_SMLAL, OP_UMAAL, OP_UDIV, OP_SDIV,
  OP_UXTB, OP_UXTH, OP_SXTB, OP_SXTH, OP_XTG, OP_UBFX, OP_SBFX, OP_BFI, OP_BFC, OP_CLZ, OP_RBIT, OP_REV, OP_REV16, OP_REVSH,
  OP_DSP, OP_SAT, OP_SEL, OP_PKH,
  OP_LDR_I, OP_STR_I, OP_LDRB_I, OP_STRB_I, OP_LDRH_I, OP_STRH_I, OP_LDRSB_I, OP_LDRSH_I,
  OP_LDR_R, OP_STR_R, OP_LDRB_R, OP_STRB_R, OP_LDRH_R, OP_STRH_R, OP_LDRSB_R, OP_LDRSH_R,
  OP_LS_WB, OP_LDR_PC, OP_LDRD, OP_STRD, OP_LDM, OP_STM, OP_PUSH, OP_POP, OP_POP_PC,
  OP_LDREX, OP_STREX, OP_CLREX, OP_TBB, OP_TBH,
  OP_B, OP_BEQ, OP_BNE, OP_BCS, OP_BCC, OP_BMI, OP_BPL, OP_BVS, OP_BVC, OP_BHI, OP_BLS, OP_BGE, OP_BLT, OP_BGT, OP_BLE,
  OP_CBZ, OP_CBNZ, OP_BL, OP_BX, OP_BLX,
  OP_MRS, OP_MSR, OP_CPS, OP_WFI, OP_WFE, OP_SEV, OP_SVC, OP_BKPT, OP_BARRIER,
  OP_VLDR, OP_VSTR, OP_VLDM, OP_VSTM, OP_VMOV_SR, OP_VMOV_RS, OP_VMOV2, OP_VMRS, OP_VMSR, OP_VFP, OP_VMOV_DX,
  OP_N
};

static uint32_t rd_slow(uint32_t a, int n);
static void wr_slow(uint32_t a, uint32_t v, int n);
static void usage_fault(uint32_t bit, const char *testo);
static int fetch_ok(uint32_t pc) { return (pc - FLASH0 < FLASH_SZ) || (pc - RAM0 < ram_sz) || pc < FLASH_SZ; }
static uint32_t fetch16(uint32_t pc)
{
  if (pc < FLASH_SZ) return *(u16u *)(flash + pc);
  if (pc - FLASH0 < FLASH_SZ) return *(u16u *)(flash + (pc - FLASH0));
  if (pc - RAM0 < ram_sz) return *(u16u *)(ram + (pc - RAM0));
  return 0xDEFFu;                        /* fuori memoria: istruzione non definita */
}

static uint32_t t32_imm(uint32_t i12, int *rot)
{
  uint32_t b = i12 & 0xFFu;
  *rot = 0;
  if (!(i12 & 0xC00u)) switch ((i12 >> 8) & 3u) {
    case 0: return b;
    case 1: return b | b << 16;
    case 2: return b << 8 | b << 24;
    default: return b * 0x01010101u;
  }
  uint32_t v = 0x80u | (i12 & 0x7Fu), r = i12 >> 7;
  *rot = 1;
  return v >> r | v << (32u - r);
}
/* codici delle operazioni generali OP_DPG (gli stessi del campo op di Thumb-2) */
enum { DP_AND = 0, DP_BIC = 1, DP_ORR = 2, DP_ORN = 3, DP_EOR = 4, DP_ADD = 8, DP_ADC = 10, DP_SBC = 11, DP_SUB = 13, DP_RSB = 14 };

#define SETI(o, A, B, C, IMM) do { d->op = (o); d->a = (uint8_t)(A); d->b = (uint8_t)(B); d->c = (uint8_t)(C); d->imm = (uint32_t)(IMM); } while (0)

/* operazione con costante; rot: la costante è ruotata (le operazioni logiche con S mettono C = bit 31) */
static void dec_dpi(ins_t *d, uint32_t op, int s, uint32_t rn, uint32_t rd, uint32_t v, int rot)
{
  int cs = rot && s && op <= DP_EOR;
  if (rd == 15 && s) {                    /* TST, TEQ, CMN, CMP */
    if (op == DP_ADD) { SETI(OP_CMN_I, 0, rn, 0, v); return; }
    if (op == DP_SUB) { SETI(OP_CMP_I, 0, rn, 0, v); return; }
    if (op == DP_AND && !cs) { SETI(OP_TST_I, 0, rn, 0, v); return; }
    if (op == DP_AND || op == DP_EOR) { SETI(OP_DPG_I, 16, rn, op | 16u | (cs ? 32u : 0u), v); return; }
    d->op = OP_UNDEF; return;
  }
  if ((op == DP_ORR || op == DP_ORN) && rn == 15) {
    if (op == DP_ORN) v = ~v;
    if (cs) { SETI(OP_DPG_I, rd, 16, DP_ORR | 16u | 32u, v); if (op == DP_ORN) d->c |= 64u; return; }
    SETI(s ? OP_MOVS_I : OP_MOV_I, rd, 0, 0, v); return;
  }
  if (!cs) switch (op) {
    case DP_AND: SETI(s ? OP_ANDS_I : OP_AND_I, rd, rn, 0, v); return;
    case DP_BIC: SETI(s ? OP_ANDS_I : OP_AND_I, rd, rn, 0, ~v); return;
    case DP_ORR: SETI(s ? OP_ORRS_I : OP_ORR_I, rd, rn, 0, v); return;
    case DP_ORN: SETI(s ? OP_ORRS_I : OP_ORR_I, rd, rn, 0, ~v); return;
    case DP_EOR: SETI(s ? OP_EORS_I : OP_EOR_I, rd, rn, 0, v); return;
    case DP_ADD: SETI(s ? OP_ADDS_I : OP_ADD_I, rd, rn, 0, v); return;
    case DP_SUB: if (s) SETI(OP_SUBS_I, rd, rn, 0, v); else SETI(OP_ADD_I, rd, rn, 0, 0u - v); return;
    case DP_RSB: SETI(s ? OP_RSBS_I : OP_RSB_I, rd, rn, 0, v); return;
  }
  if (op <= DP_EOR || op == DP_ADC || op == DP_SBC) { SETI(OP_DPG_I, rd, rn, op | (s ? 16u : 0u) | (cs ? 32u : 0u), v); return; }
  d->op = OP_UNDEF;
}

static int32_t sx(uint32_t v, int bits) { return (int32_t)(v << (32 - bits)) >> (32 - bits); }

static void dec16(uint32_t pc, uint32_t h, ins_t *d, int it)
{
  uint32_t rd = h & 7u, rm = (h >> 3) & 7u, i5 = (h >> 6) & 31u, r8 = (h >> 8) & 7u, i8 = h & 255u;
  int s = !it;
  switch (h >> 11) {
    case 0: if (!i5) SETI(s ? OP_MOVS_R : OP_MOV_R, rd, 0, rm, 0); else SETI(s ? OP_LSLS_I : OP_LSL_I, rd, rm, 0, i5); return;
    case 1: SETI(s ? OP_LSRS_I : OP_LSR_I, rd, rm, 0, i5 ? i5 : 32u); return;
    case 2: SETI(s ? OP_ASRS_I : OP_ASR_I, rd, rm, 0, i5 ? i5 : 32u); return;
    case 3: {
      uint32_t x = (h >> 6) & 7u;
      switch ((h >> 9) & 3u) {
        case 0: SETI(s ? OP_ADDS_R : OP_ADD_R, rd, rm, x, 0); return;
        case 1: SETI(s ? OP_SUBS_R : OP_SUB_R, rd, rm, x, 0); return;
        case 2: SETI(s ? OP_ADDS_I : OP_ADD_I, rd, rm, 0, x); return;
        default: if (s) SETI(OP_SUBS_I, rd, rm, 0, x); else SETI(OP_ADD_I, rd, rm, 0, 0u - x); return;
      }
    }
    case 4: SETI(s ? OP_MOVS_I : OP_MOV_I, r8, 0, 0, i8); return;
    case 5: SETI(OP_CMP_I, 0, r8, 0, i8); return;
    case 6: SETI(s ? OP_ADDS_I : OP_ADD_I, r8, r8, 0, i8); return;
    case 7: if (s) SETI(OP_SUBS_I, r8, r8, 0, i8); else SETI(OP_ADD_I, r8, r8, 0, 0u - i8); return;
    case 8:
      if (!(h & 0x400u)) switch ((h >> 6) & 15u) {
        case 0: SETI(s ? OP_ANDS_R : OP_AND_R, rd, rd, rm, 0); return;
        case 1: SETI(s ? OP_EORS_R : OP_EOR_R, rd, rd, rm, 0); return;
        case 2: SETI(s ? OP_SHRS : OP_SHR, rd, rd, rm, 0); return;
        case 3: SETI(s ? OP_SHRS : OP_SHR, rd, rd, rm, 1); return;
        case 4: SETI(s ? OP_SHRS : OP_SHR, rd, rd, rm, 2); return;
        case 5: SETI(s ? OP_ADCS_R : OP_ADC_R, rd, rd, rm, 0); return;
        case 6: SETI(s ? OP_SBCS_R : OP_SBC_R, rd, rd, rm, 0); return;
        case 7: SETI(s ? OP_SHRS : OP_SHR, rd, rd, rm, 3); return;
        case 8: SETI(OP_TST_R, 0, rd, rm, 0); return;
        case 9: SETI(s ? OP_RSBS_I : OP_RSB_I, rd, rm, 0, 0); return;
        case 10: SETI(OP_CMP_R, 0, rd, rm, 0); return;
        case 11: SETI(OP_CMN_R, 0, rd, rm, 0); return;
        case 12: SETI(s ? OP_ORRS_R : OP_ORR_R, rd, rd, rm, 0); return;
        case 13: SETI(s ? OP_MULS : OP_MUL, rd, rd, rm, 0); return;
        case 14: SETI(s ? OP_BICS_R : OP_BIC_R, rd, rd, rm, 0); return;
        default: SETI(s ? OP_MVNS_R : OP_MVN_R, rd, 0, rm, 0); return;
      }
      {
        uint32_t dn = (h & 7u) | ((h >> 4) & 8u), m = (h >> 3) & 15u;
        switch ((h >> 8) & 3u) {
          case 0:
            if (dn == 15) { SETI(OP_ADD_PC, 15, 15, m, pc + 4u); d->cy = 3; return; }
            if (m == 15) { SETI(OP_ADD_I, dn, dn, 0, pc + 4u); return; }
            SETI(OP_ADD_R, dn, dn, m, 0); return;
          case 1:
            if (m == 15) { SETI(OP_CMP_I, 0, dn, 0, pc + 4u); return; }
            SETI(OP_CMP_R, 0, dn, m, 0); return;
          case 2:
            if (dn == 15) { SETI(OP_MOV_PC, 15, 0, m, 0); d->cy = 3; return; }
            if (m == 15) { SETI(OP_MOV_I, dn, 0, 0, pc + 4u); return; }
            SETI(OP_MOV_R, dn, 0, m, 0); return;
          default:
            if (h & 7u) { d->op = OP_UNDEF; return; }
            if (h & 0x80u) SETI(OP_BLX, 0, 0, m, (pc + 2u) | 1u); else SETI(OP_BX, 0, 0, m, 0);
            d->cy = 3; return;
        }
      }
    case 9: SETI(OP_LDR_PC, r8, 0, 0, ((pc + 4u) & ~3u) + i8 * 4u); d->cy = 2; return;
    case 10: case 11: {
      static const uint8_t t[8] = {OP_STR_R, OP_STRH_R, OP_STRB_R, OP_LDRSB_R, OP_LDR_R, OP_LDRH_R, OP_LDRB_R, OP_LDRSH_R};
      uint32_t k = (h >> 9) & 7u;
      SETI(t[k], rd, rm, (h >> 6) & 7u, 0); d->cy = k < 3 ? 1 : 2; return;
    }
    case 12: SETI(OP_STR_I, rd, rm, 0, i5 * 4u); return;
    case 13: SETI(OP_LDR_I, rd, rm, 0, i5 * 4u); d->cy = 2; return;
    case 14: SETI(OP_STRB_I, rd, rm, 0, i5); return;
    case 15: SETI(OP_LDRB_I, rd, rm, 0, i5); d->cy = 2; return;
    case 16: SETI(OP_STRH_I, rd, rm, 0, i5 * 2u); return;
    case 17: SETI(OP_LDRH_I, rd, rm, 0, i5 * 2u); d->cy = 2; return;
    case 18: SETI(OP_STR_I, r8, 13, 0, i8 * 4u); return;
    case 19: SETI(OP_LDR_I, r8, 13, 0, i8 * 4u); d->cy = 2; return;
    case 20: SETI(OP_MOV_I, r8, 0, 0, ((pc + 4u) & ~3u) + i8 * 4u); return;
    case 21: SETI(OP_ADD_I, r8, 13, 0, i8 * 4u); return;
    case 22: case 23: {
      uint32_t k = (h >> 8) & 15u;
      if (k == 0) { uint32_t v = (h & 0x7Fu) * 4u; SETI(OP_ADD_I, 13, 13, 0, (h & 0x80u) ? 0u - v : v); return; }
      if ((k & 5u) == 1u) { SETI(k & 8u ? OP_CBNZ : OP_CBZ, 0, h & 7u, 0, pc + 4u + (((h >> 3) & 31u) << 1 | (h & 0x200u) >> 3)); return; }
      if (k == 2) { static const uint8_t t[4] = {OP_SXTH, OP_SXTB, OP_UXTH, OP_UXTB}; SETI(t[(h >> 6) & 3u], rd, 0, rm, 0); return; }
      if (k == 4 || k == 5) { uint32_t l = i8 | (k == 5 ? 1u << 14 : 0u); SETI(OP_PUSH, 0, 13, __builtin_popcount(l), l); d->cy = (uint8_t)(1 + d->c); return; }
      if (k == 6 && (h & 0xE8u) == 0x60u) { SETI(OP_CPS, (h >> 4) & 1u, 0, 0, h & 3u); return; }
      if (k == 10 && ((h >> 6) & 3u) != 2u) { static const uint8_t t[4] = {OP_REV, OP_REV16, 0, OP_REVSH}; SETI(t[(h >> 6) & 3u], rd, 0, rm, 0); return; }
      if (k == 12 || k == 13) { uint32_t l = i8 | (k == 13 ? 1u << 15 : 0u); SETI(k == 13 ? OP_POP_PC : OP_POP, 0, 13, __builtin_popcount(l), l); d->cy = (uint8_t)(1 + d->c + (k == 13 ? 2 : 0)); return; }
      if (k == 14) { SETI(OP_BKPT, 0, 0, 0, i8); return; }
      if (k == 15) {
        if (h & 15u) { SETI(OP_NOP, 0, 0, 0, h & 255u); d->op2 = 1; return; }   /* IT: lo gestisce decodifica() */
        static const uint8_t t[5] = {OP_NOP, OP_NOP, OP_WFE, OP_WFI, OP_SEV};
        uint32_t n = (h >> 4) & 15u; SETI(n < 5 ? t[n] : OP_NOP, 0, 0, 0, 0); return;
      }
      d->op = OP_UNDEF; return;
    }
    case 24: SETI(OP_STM, 1, r8, __builtin_popcount(i8), i8); d->cy = (uint8_t)(1 + d->c); return;
    case 25: SETI(OP_LDM, !((i8 >> r8) & 1u), r8, __builtin_popcount(i8), i8); d->cy = (uint8_t)(1 + d->c); return;
    case 26: case 27: {
      uint32_t c = (h >> 8) & 15u;
      if (c == 14) { d->op = OP_UNDEF; return; }
      if (c == 15) { SETI(OP_SVC, 0, 0, 0, i8); return; }
      SETI(OP_BEQ + c, 0, 0, 0, pc + 4u + (uint32_t)(sx(i8, 8) * 2)); return;
    }
    case 28: SETI(OP_B, 0, 0, 0, pc + 4u + (uint32_t)(sx(h & 0x7FFu, 11) * 2)); return;
  }
  d->op = OP_UNDEF;
}

/* DSP: op2 della voce = codice della funzione dsp() */
enum { DSP_QADD, DSP_QDADD, DSP_QSUB, DSP_QDSUB, DSP_PAR, DSP_SMLA, DSP_SMUL, DSP_SMLAW, DSP_SMULW, DSP_SMLAD, DSP_SMUAD, DSP_SMLSD, DSP_SMUSD,
       DSP_SMMLA, DSP_SMMUL, DSP_SMMLS, DSP_USADA8, DSP_USAD8, DSP_SMLALXY, DSP_SMLALD, DSP_SMLSLD };

static void dec32(uint32_t pc, uint32_t h1, uint32_t h2, ins_t *d)
{
  uint32_t rn = h1 & 15u, rd = (h2 >> 8) & 15u, rt = h2 >> 12, rm = h2 & 15u;
  uint32_t i12 = ((h1 & 0x400u) << 1) | ((h2 >> 4) & 0x700u) | (h2 & 0xFFu);
  int s = (h1 >> 4) & 1;
  uint32_t top = h1 >> 9;
  d->op = OP_UNDEF;
  if ((h1 & 0xFE40u) == 0xE800u) {                                       /* LDM / STM */
    uint32_t k = (h1 >> 7) & 3u, w = (h1 >> 5) & 1u, l = h2;
    if (k != 1 && k != 2) return;
    int load = s, n = __builtin_popcount(l);
    if (n < 1 || rn == 15) return;
    if (!load && k == 2 && w && rn == 13) { SETI(OP_PUSH, 0, 13, n, l); d->cy = (uint8_t)(1 + n); return; }
    if (load && k == 1 && w && rn == 13) { SETI(l >> 15 ? OP_POP_PC : OP_POP, 0, 13, n, l); d->cy = (uint8_t)(1 + n + (l >> 15 ? 2 : 0)); return; }
    SETI(load ? OP_LDM : OP_STM, w | (k == 2 ? 2u : 0u), rn, n, l); d->cy = (uint8_t)(1 + n + (load && l >> 15 ? 2 : 0)); return;
  }
  if ((h1 & 0xFE40u) == 0xE840u) {                                       /* LDRD/STRD, esclusivi, TBB/TBH */
    uint32_t p = (h1 >> 8) & 1u, u = (h1 >> 7) & 1u, w = (h1 >> 5) & 1u;
    if (p || w) {
      uint32_t off = (h2 & 255u) * 4u;
      if (!u) off = 0u - off;
      if (rn == 15) { if (!s) return; SETI(OP_LDRD, rt, 16, rd, ((pc + 4u) & ~3u) + off); d->op2 = 1; d->cy = 3; return; }
      SETI(s ? OP_LDRD : OP_STRD, rt, rn, rd, off); d->op2 = (uint8_t)(p | w << 1); d->cy = 3; return;
    }
    if (!u) { if (s) SETI(OP_LDREX, rt, rn, 4, (h2 & 255u) * 4u); else { SETI(OP_STREX, rt, rn, 4, (h2 & 255u) * 4u); d->op2 = (uint8_t)rd; } d->cy = 2; return; }
    uint32_t k = (h2 >> 4) & 15u;
    if (s && k == 0) { SETI(OP_TBB, 0, rn, rm, pc + 4u); d->cy = 4; return; }
    if (s && k == 1) { SETI(OP_TBH, 0, rn, rm, pc + 4u); d->cy = 4; return; }
    if (k == 4 || k == 5) { if (s) SETI(OP_LDREX, rt, rn, k == 4 ? 1 : 2, 0); else { SETI(OP_STREX, rt, rn, k == 4 ? 1 : 2, 0); d->op2 = (uint8_t)rm; } d->cy = 2; return; }
    return;
  }
  if (top == 0x75u) {                                                     /* 0xEA00: registri con scorrimento */
    uint32_t op = (h1 >> 5) & 15u, amt = ((h2 >> 10) & 0x1Cu) | ((h2 >> 6) & 3u), ty = (h2 >> 4) & 3u;
    if (op == 6) { SETI(OP_PKH, rd, rn, rm, amt | ((h2 >> 5) & 1u) << 8); return; }
    if (ty == 3 && !amt) ty = 4;                                          /* RRX */
    else if ((ty == 1 || ty == 2) && !amt) amt = 32;
    if (ty == 0 && !amt) {
      if (rd == 15 && s) switch (op) {
        case DP_AND: SETI(OP_TST_R, 0, rn, rm, 0); return;
        case DP_ADD: SETI(OP_CMN_R, 0, rn, rm, 0); return;
        case DP_SUB: SETI(OP_CMP_R, 0, rn, rm, 0); return;
      } else switch (op) {
        case DP_ORR: if (rn == 15) SETI(s ? OP_MOVS_R : OP_MOV_R, rd, 0, rm, 0); else SETI(s ? OP_ORRS_R : OP_ORR_R, rd, rn, rm, 0); return;
        case DP_ORN: if (rn == 15) { SETI(s ? OP_MVNS_R : OP_MVN_R, rd, 0, rm, 0); return; } break;
        case DP_AND: SETI(s ? OP_ANDS_R : OP_AND_R, rd, rn, rm, 0); return;
        case DP_BIC: SETI(s ? OP_BICS_R : OP_BIC_R, rd, rn, rm, 0); return;
        case DP_EOR: SETI(s ? OP_EORS_R : OP_EOR_R, rd, rn, rm, 0); return;
        case DP_ADD: SETI(s ? OP_ADDS_R : OP_ADD_R, rd, rn, rm, 0); return;
        case DP_SUB: SETI(s ? OP_SUBS_R : OP_SUB_R, rd, rn, rm, 0); return;
        case DP_ADC: SETI(s ? OP_ADCS_R : OP_ADC_R, rd, rn, rm, 0); return;
        case DP_SBC: SETI(s ? OP_SBCS_R : OP_SBC_R, rd, rn, rm, 0); return;
      }
    }
    if (op == DP_ORR && rn == 15 && rd != 15) {
      if (ty == 0) { SETI(s ? OP_LSLS_I : OP_LSL_I, rd, rm, 0, amt); return; }
      if (ty == 1) { SETI(s ? OP_LSRS_I : OP_LSR_I, rd, rm, 0, amt); return; }
      if (ty == 2) { SETI(s ? OP_ASRS_I : OP_ASR_I, rd, rm, 0, amt); return; }
    }
    if (!(op <= 4 || op == 8 || op == 10 || op == 11 || op == 13 || op == 14)) return;
    if (rd == 15 && !(s && (op == DP_AND || op == DP_EOR || op == DP_ADD || op == DP_SUB))) return;
    SETI(OP_DPG_R, rd == 15 ? 16 : rd, (op == DP_ORR || op == DP_ORN) && rn == 15 ? 16 : rn, rm, op | (uint32_t)s << 4 | ty << 5 | amt << 8);
    return;
  }
  if ((h1 & 0xF800u) == 0xF000u) {
    if (!(h2 & 0x8000u)) {
      if (!(h1 & 0x200u)) { int rot; uint32_t v = t32_imm(i12, &rot); dec_dpi(d, (h1 >> 5) & 15u, s, rn, rd, v, rot); return; }
      uint32_t op = (h1 >> 4) & 31u, lsb = ((h2 >> 10) & 0x1Cu) | ((h2 >> 6) & 3u), w = h2 & 31u;
      switch (op) {
        case 0: if (rn == 15) SETI(OP_MOV_I, rd, 0, 0, ((pc + 4u) & ~3u) + i12); else SETI(OP_ADD_I, rd, rn, 0, i12); return;
        case 10: if (rn == 15) SETI(OP_MOV_I, rd, 0, 0, ((pc + 4u) & ~3u) - i12); else SETI(OP_ADD_I, rd, rn, 0, 0u - i12); return;
        case 4: SETI(OP_MOV_I, rd, 0, 0, i12 | rn << 12); return;
        case 12: SETI(OP_MOVT, rd, 0, 0, (i12 | rn << 12) << 16); return;
        case 16: case 18: case 24: case 26: {                              /* SSAT, SSAT16, USAT, USAT16 */
          uint32_t sh = op & 2u, u = op >= 24, w16 = sh && !lsb;
          SETI(OP_SAT, rd, rn, u | w16 << 1 | (sh ? 4u : 0u), (h2 & (w16 ? 15u : 31u)) | lsb << 8); return;
        }
        case 20: SETI(OP_SBFX, rd, rn, w + 1u, lsb); return;
        case 28: SETI(OP_UBFX, rd, rn, lsb, w == 31u ? 0xFFFFFFFFu : (2u << w) - 1u); return;
        case 22: {
          if (w < lsb) return;
          uint32_t n = w - lsb + 1u, m = (n == 32u ? 0xFFFFFFFFu : (1u << n) - 1u) << lsb;
          SETI(rn == 15 ? OP_BFC : OP_BFI, rd, rn, lsb, m); return;
        }
      }
      return;
    }
    uint32_t S1 = (h1 >> 10) & 1u, J1 = (h2 >> 13) & 1u, J2 = (h2 >> 11) & 1u;
    if ((h2 & 0x5000u) == 0) {
      if (((h1 >> 7) & 7u) != 7u) {                                        /* Bcc.W */
        uint32_t off = S1 << 20 | J2 << 19 | J1 << 18 | (h1 & 63u) << 12 | (h2 & 0x7FFu) << 1;
        SETI(OP_BEQ + ((h1 >> 6) & 15u), 0, 0, 0, pc + 4u + (uint32_t)sx(off, 21)); return;
      }
      switch ((h1 >> 4) & 0x7Fu) {
        case 0x38: case 0x39: SETI(OP_MSR, 0, rn, (h2 >> 10) & 3u, h2 & 255u); d->cy = 2; return;
        case 0x3A: if (h2 & 0x700u) return; { static const uint8_t t[5] = {OP_NOP, OP_NOP, OP_WFE, OP_WFI, OP_SEV}; uint32_t n = h2 & 255u; SETI(n < 5 ? t[n] : OP_NOP, 0, 0, 0, 0); return; }
        case 0x3B: { uint32_t k = (h2 >> 4) & 15u; if (k == 2) SETI(OP_CLREX, 0, 0, 0, 0); else if (k >= 4 && k <= 6) SETI(OP_BARRIER, 0, 0, 0, 0); return; }
        case 0x3E: case 0x3F: SETI(OP_MRS, rd, 0, 0, h2 & 255u); d->cy = 2; return;
      }
      return;
    }
    uint32_t off = S1 << 24 | (~(J1 ^ S1) & 1u) << 23 | (~(J2 ^ S1) & 1u) << 22 | (h1 & 0x3FFu) << 12 | (h2 & 0x7FFu) << 1;
    uint32_t t = pc + 4u + (uint32_t)sx(off, 25);
    if ((h2 & 0x5000u) == 0x1000u) { SETI(OP_B, 0, 0, 0, t); return; }
    if ((h2 & 0x5000u) == 0x5000u) { SETI(OP_BL, 0, 0, 0, t); d->cy = 3; return; }
    return;
  }
  if ((h1 & 0xFE00u) == 0xF800u) {                                          /* carica/salva singolo */
    uint32_t size = (h1 >> 5) & 3u, load = (h1 >> 4) & 1u, sg = (h1 >> 8) & 1u;
    if (size == 3 || (sg && !load) || (sg && size == 2)) return;
    static const uint8_t ti[2][2][3] = {{{OP_STRB_I, OP_STRH_I, OP_STR_I}, {OP_LDRB_I, OP_LDRH_I, OP_LDR_I}}, {{0, 0, 0}, {OP_LDRSB_I, OP_LDRSH_I, 0}}};
    static const uint8_t tr[2][2][3] = {{{OP_STRB_R, OP_STRH_R, OP_STR_R}, {OP_LDRB_R, OP_LDRH_R, OP_LDR_R}}, {{0, 0, 0}, {OP_LDRSB_R, OP_LDRSH_R, 0}}};
    d->cy = load ? 2 : 1;
    if (load && rt == 15 && size != 2) { d->op = OP_NOP; return; }          /* PLD, PLI */
    if (rt == 15) d->cy = 4;
    if (rn == 15) {
      if (!load) return;
      uint32_t a = ((pc + 4u) & ~3u) + ((h1 & 0x80u) ? (h2 & 0xFFFu) : 0u - (h2 & 0xFFFu));
      if (size == 2) { SETI(OP_LDR_PC, rt, 0, 0, a); return; }
      SETI(ti[sg][1][size], rt, 16, 0, a); return;                          /* R[16]: vedi run(), vale 0 */
    }
    if (h1 & 0x80u) { SETI(ti[sg][load][size], rt, rn, 0, h2 & 0xFFFu); return; }
    if (h2 & 0x800u) {
      uint32_t p = (h2 >> 10) & 1u, u = (h2 >> 9) & 1u, w = (h2 >> 8) & 1u, off = h2 & 255u;
      if (!p && !w) return;
      if (!u) off = 0u - off;
      if (p && !w) { SETI(ti[sg][load][size], rt, rn, 0, off); return; }
      SETI(OP_LS_WB, rt, rn, size | load << 2 | sg << 3 | p << 4, off); return;
    }
    if (h2 & 0x7C0u) return;
    SETI(tr[sg][load][size], rt, rn, rm, (h2 >> 4) & 3u); return;
  }
  if ((h1 & 0xFF00u) == 0xFA00u) {
    uint32_t o1 = (h1 >> 4) & 15u, o2 = (h2 >> 4) & 15u;
    if ((h2 & 0xF000u) != 0xF000u) return;
    if (o1 < 8 && o2 == 0) { SETI(s ? OP_SHRS : OP_SHR, rd, rn, rm, o1 >> 1); return; }
    if (o1 < 6 && (o2 & 8u)) {
      uint32_t rot = (o2 & 3u) * 8u;
      if (rn == 15 && !rot) { static const uint8_t t[6] = {OP_SXTH, OP_UXTH, 0, 0, OP_SXTB, OP_UXTB}; if (t[o1]) { SETI(t[o1], rd, 0, rm, 0); return; } }
      SETI(OP_XTG, rd, rn == 15 ? 16 : rn, rm, o1 | rot << 8); return;
    }
    if (o1 >= 8 && !(o2 & 8u)) { uint32_t k = o1 & 7u; if (k == 3 || k == 7 || (o2 & 3u) == 3u) return; SETI(OP_DSP, rd, rn, rm, k | (o2 & 3u) << 4 | (o2 & 4u) << 4); d->op2 = DSP_PAR; return; }
    if ((o1 & 12u) == 8u && (o2 & 12u) == 8u) {
      uint32_t k = o2 & 3u;
      if (o1 == 8) { static const uint8_t t[4] = {DSP_QADD, DSP_QDADD, DSP_QSUB, DSP_QDSUB}; SETI(OP_DSP, rd, rn, rm, 0); d->op2 = t[k]; return; }
      if (o1 == 9) { static const uint8_t t[4] = {OP_REV, OP_REV16, OP_RBIT, OP_REVSH}; SETI(t[k], rd, 0, rm, 0); return; }
      if (o1 == 10 && k == 0) { SETI(OP_SEL, rd, rn, rm, 0); return; }
      if (o1 == 11 && k == 0) { SETI(OP_CLZ, rd, 0, rm, 0); return; }
    }
    return;
  }
  if ((h1 & 0xFF80u) == 0xFB00u) {
    uint32_t k = (h1 >> 4) & 7u, o2 = (h2 >> 4) & 15u;
    if (k == 0 && o2 == 0) { if (rt == 15) SETI(OP_MUL, rd, rn, rm, 0); else { SETI(OP_MLA, rd, rn, rm, rt); d->cy = 2; } return; }
    if (k == 0 && o2 == 1) { SETI(OP_MLS, rd, rn, rm, rt); d->cy = 2; return; }
    if (o2 & 12u) return;
    static const uint8_t t[8][2] = {{0, 0}, {DSP_SMLA, DSP_SMUL}, {DSP_SMLAD, DSP_SMUAD}, {DSP_SMLAW, DSP_SMULW}, {DSP_SMLSD, DSP_SMUSD}, {DSP_SMMLA, DSP_SMMUL}, {DSP_SMMLS, DSP_SMMLS}, {DSP_USADA8, DSP_USAD8}};
    if (k == 0 || (k != 1 && (o2 & 2u))) return;
    SETI(OP_DSP, rd, rn, rm, rt << 8 | (o2 & 3u)); d->op2 = t[k][rt == 15]; return;
  }
  if ((h1 & 0xFF80u) == 0xFB80u) {
    uint32_t k = (h1 >> 4) & 7u, o2 = (h2 >> 4) & 15u;                      /* rt = RdLo, rd = RdHi */
    if (k == 0 && o2 == 0) { SETI(OP_SMULL, rt, rn, rm, rd); return; }
    if (k == 2 && o2 == 0) { SETI(OP_UMULL, rt, rn, rm, rd); return; }
    if (k == 4 && o2 == 0) { SETI(OP_SMLAL, rt, rn, rm, rd); return; }
    if (k == 6 && o2 == 0) { SETI(OP_UMLAL, rt, rn, rm, rd); return; }
    if (k == 6 && o2 == 6) { SETI(OP_UMAAL, rt, rn, rm, rd); return; }
    if (k == 1 && o2 == 15) { SETI(OP_SDIV, rd, rn, rm, 0); d->cy = 6; return; }
    if (k == 3 && o2 == 15) { SETI(OP_UDIV, rd, rn, rm, 0); d->cy = 6; return; }
    if (k == 4 && (o2 & 12u) == 8u) { SETI(OP_DSP, rt, rn, rm, rd << 8 | (o2 & 3u)); d->op2 = DSP_SMLALXY; return; }
    if (k == 4 && (o2 & 14u) == 12u) { SETI(OP_DSP, rt, rn, rm, rd << 8 | (o2 & 1u)); d->op2 = DSP_SMLALD; return; }
    if (k == 5 && (o2 & 14u) == 12u) { SETI(OP_DSP, rt, rn, rm, rd << 8 | (o2 & 1u)); d->op2 = DSP_SMLSLD; return; }
    return;
  }
  /* FPU (coprocessori 10 e 11) */
  if ((h1 & 0xEC00u) == 0xEC00u && (h2 & 0x0E00u) == 0x0A00u && !(h1 & 0x1000u)) {
    uint32_t dbl = (h2 >> 8) & 1u, D = (h1 >> 6) & 1u, N = (h2 >> 7) & 1u, M = (h2 >> 5) & 1u;
    uint32_t sd = rt << 1 | D, sn = rn << 1 | N, sm = rm << 1 | M;
    uint32_t dd = (rt | D << 4) * 2u, dm = (rm | M << 4) * 2u;
    if ((h1 & 0xFE00u) == 0xEC00u) {
      if ((h1 & 0x1E0u) == 0x040u) {                                        /* VMOV di due registri */
        if ((h2 & 0xD0u) != 0x10u) return;
        uint32_t m = dbl ? dm : sm;
        if (m > 30) return;
        SETI(OP_VMOV2, rt, rn, m, s); d->cy = 2; return;
      }
      uint32_t p = (h1 >> 8) & 1u, u = (h1 >> 7) & 1u, w = (h1 >> 5) & 1u, off = (h2 & 255u) * 4u;
      if (p && !w) {
        uint32_t v = dbl ? dd : sd;
        if (v + dbl > 31) return;
        if (rn == 15) SETI(s ? OP_VLDR : OP_VSTR, v, 16, dbl, ((pc + 4u) & ~3u) + (u ? off : 0u - off));
        else SETI(s ? OP_VLDR : OP_VSTR, v, rn, dbl, u ? off : 0u - off);
        d->cy = (uint8_t)(2 + dbl); return;
      }
      if ((p && !u && w) || (!p && u)) {
        uint32_t n = h2 & 255u, v = dbl ? dd : sd;
        if (dbl) n &= ~1u;
        if (!n || v + n > 32) return;
        SETI(s ? OP_VLDM : OP_VSTM, v, rn, n, w | p << 1); d->cy = (uint8_t)(1 + n); return;
      }
      return;
    }
    if (h2 & 0x10u) {                                                       /* registri ARM <-> FPU */
      uint32_t k = (h1 >> 5) & 7u;
      if (!dbl && k == 0) { if (s) SETI(OP_VMOV_RS, rt, 0, sn, 0); else SETI(OP_VMOV_SR, sn, 0, rt, 0); return; }
      if (!dbl && k == 7 && rn == 1) { SETI(s ? OP_VMRS : OP_VMSR, rt, 0, 0, 0); return; }
      if (dbl && k < 2 && !(h2 & 0x60u)) { uint32_t x = (rn | N << 4) * 2u + k; if (x > 31) return; SETI(s ? OP_VMOV_RS : OP_VMOV_SR, s ? rt : x, 0, s ? x : rt, 0); return; }
      return;
    }
    if (dbl) return;                                                        /* la doppia precisione su questo micro non c'è */
    uint32_t k = ((h1 >> 5) & 4u) | ((h1 >> 4) & 3u), o6 = (h2 >> 6) & 1u;
    /* codice in imm: 0 VMLA 1 VMLS 2 VNMLS 3 VNMLA 4 VMUL 5 VNMUL 6 VADD 7 VSUB 8 VDIV 9 VFNMS 10 VFNMA 11 VFMA 12 VFMS, 16… un operando */
    uint32_t f;
    switch (k) {
      case 0: f = o6 ? 1 : 0; break;
      case 1: f = o6 ? 3 : 2; break;
      case 2: f = o6 ? 5 : 4; break;
      case 3: f = o6 ? 7 : 6; break;
      case 4: if (o6) return; f = 8; break;
      case 5: f = o6 ? 10 : 9; break;
      case 6: f = o6 ? 12 : 11; break;
      default: {
        uint32_t o7 = N;
        if (!o6) {                                                          /* VMOV.F32 Sd, #costante */
          uint32_t b = rn << 4 | rm;
          SETI(OP_VMOV_DX, sd, 0, 0, (b & 0x80u) << 24 | ((b & 0x40u) ? 0x3E000000u : 0x40000000u) | (b & 0x3Fu) << 19); return;
        }
        switch (rn) {
          case 0: f = o7 ? 17 : 16; break;                                  /* VABS, VMOV */
          case 1: f = o7 ? 19 : 18; break;                                  /* VSQRT, VNEG */
          case 2: f = o7 ? 21 : 20; break;                                  /* VCVTT/VCVTB f16 → f32 */
          case 3: f = o7 ? 23 : 22; break;                                  /* f32 → f16 */
          case 4: f = o7 ? 25 : 24; break;                                  /* VCMPE, VCMP */
          case 5: f = o7 ? 27 : 26; break;                                  /* con 0 */
          case 8: f = o7 ? 29 : 28; break;                                  /* int → float: con segno, senza */
          case 12: f = o7 ? 30 : 31; break;                                 /* float → senza segno: verso 0, arrotondato */
          case 13: f = o7 ? 32 : 33; break;                                 /* float → con segno */
          case 10: case 11: case 14: case 15: {                              /* virgola fissa */
            uint32_t sz = N ? 32u : 16u, fr = sz - (rm << 1 | M), uns = rn & 1u, to = (rn >> 2) & 1u;
            if (fr > 32) return;
            SETI(OP_VFP, sd, 0, sd, 40u | (sz == 32u ? 1u : 0u) | uns << 1 | to << 2 | fr << 8); return;
          }
          default: return;
        }
        SETI(OP_VFP, sd, sn, sm, f); d->cy = f == 19 ? 14 : 1; return;
      }
    }
    SETI(OP_VFP, sd, sn, sm, f); d->cy = f == 8 ? 14 : f <= 3 || f >= 9 ? 3 : 1; return;
  }
}

static int decodifica_una(uint32_t pc, ins_t *d, int it, int cond)
{
  uint32_t h1 = fetch16(pc);
  memset(d, 0, sizeof *d);
  d->cy = 1;
  int w = (h1 >> 11) >= 0x1Du;
  d->adv = w ? 2 : 1;
  if (w) dec32(pc, h1, fetch16(pc + 2u), d); else dec16(pc, h1, d, it);
  if (it) { d->op2 = d->op == OP_DSP || d->op == OP_LDRD || d->op == OP_STRD || d->op == OP_STREX ? d->op2 : 0; }
  d->cond = (uint8_t)cond;
  return w ? 4 : 2;
}
/* dentro un blocco IT il codice vero sta in cop[] e la voce diventa OP_COND (op2 serve a qualche istruzione) */
static uint8_t cop[NDEC + 4], cop_scr;
static void in_cond(ins_t *d, uint8_t *c) { *c = d->op; d->op = OP_COND; }

static void decodifica(uint32_t pc)                /* istruzione della flash */
{
  uint32_t k = (pc - FLASH0) >> 1;
  ins_t *d = &dec[k];
  decodifica_una(pc, d, 0, 14);
  if (d->op == OP_NOP && d->op2 == 1) {             /* IT: decodifica anche le (1–4) istruzioni del blocco */
    uint32_t fc = d->imm >> 4, m = d->imm & 15u, a = pc + 2u;
    int n = 4 - __builtin_ctz(m);
    d->op2 = 0;
    for (int j = 0; j < n && a - FLASH0 < FLASH_SZ; j++) {
      uint32_t c = j ? (fc & 14u) | ((m >> (4 - j)) & 1u) : fc, q = (a - FLASH0) >> 1;
      uint32_t l = (uint32_t)decodifica_una(a, &dec[q], 1, (int)c);
      in_cond(&dec[q], &cop[q]);
      int b = bp_trova(a); if (b >= 0) { bp_op[b] = dec[q].op; dec[q].op = OP_BP; }
      a += l;
    }
  }
  int b = bp_trova(pc); if (b >= 0) { bp_op[b] = d->op; d->op = OP_BP; }
}
static void decodifica_ram(uint32_t pc)             /* istruzione della RAM: in scr[0] */
{
  int cond = 14, it = 0;
  scr_pc = pc;
  scr[1].op = scr[2].op = OP_RAMNEXT; scr[1].cy = scr[2].cy = 0;
  for (int j = 0; j < it_n; j++) if (it_pc[j] == pc) { cond = it_c[j]; it = 1; }
  decodifica_una(pc, &scr[0], it, cond);
  if (it) in_cond(&scr[0], &cop_scr);
  else if (scr[0].op == OP_NOP && scr[0].op2 == 1) {
    uint32_t fc = scr[0].imm >> 4, m = scr[0].imm & 15u, a = pc + 2u;
    it_n = 4 - __builtin_ctz(m);
    for (int j = 0; j < it_n; j++) { it_pc[j] = a; it_c[j] = (uint8_t)(j ? (fc & 14u) | ((m >> (4 - j)) & 1u) : fc); a += (fetch16(a) >> 11) >= 0x1Du ? 4u : 2u; }
    scr[0].op2 = 0;
  }
  if (!fetch_ok(pc)) scr[0].op = OP_UNDEF;
  if (bp_trova(pc) >= 0) { bp_op[bp_trova(pc)] = scr[0].op; scr[0].op = OP_BP; }
}
/* la flash è cambiata (HAL_FLASH_Program, "load" di gdb): si ridecodifica */
static void dec_scorda(uint32_t a, uint32_t n)
{
  uint32_t k = (a - FLASH0) >> 1, k0 = k > 9 ? k - 9 : 0, k1 = k + n / 2u + 1u;
  if (k1 > NDEC) k1 = NDEC;
  memset(&dec[k0], 0, (k1 - k0) * sizeof(ins_t));
}

static inline const ins_t *ip_di(uint32_t pc)
{
  uint32_t o = pc - FLASH0;
  if (__builtin_expect(o < FLASH_SZ, 1)) return (const ins_t *)((const char *)dec + o * (sizeof(ins_t) / 2u));
  if (pc < FLASH_SZ) return &dec[pc >> 1];           /* la flash si vede anche da 0 */
  decodifica_ram(pc);
  return scr;
}
static inline uint32_t pc_di(const ins_t *i)
{
  uintptr_t o = (uintptr_t)i - (uintptr_t)dec;
  if (o < sizeof dec) return FLASH0 + (uint32_t)(o / sizeof(ins_t)) * 2u;
  return scr_pc + (uint32_t)(i - scr) * 2u;
}

/* ---- aritmetica ---- */
static uint32_t shift_c(uint32_t v, uint32_t ty, uint32_t n, uint32_t cin, uint32_t *co)
{
  *co = cin;
  if (ty == 4) { *co = v & 1u; return cin << 31 | v >> 1; }
  if (!n) return v;
  switch (ty) {
    case 0: if (n < 32) { *co = (v >> (32 - n)) & 1u; return v << n; } *co = n == 32 ? v & 1u : 0; return 0;
    case 1: if (n < 32) { *co = (v >> (n - 1)) & 1u; return v >> n; } *co = n == 32 ? v >> 31 : 0; return 0;
    case 2: if (n < 32) { *co = (v >> (n - 1)) & 1u; return (uint32_t)((int32_t)v >> n); } *co = v >> 31; return (uint32_t)((int32_t)v >> 31);
    default: n &= 31u; if (!n) { *co = v >> 31; return v; } v = v >> n | v << (32 - n); *co = v >> 31; return v;
  }
}
static int32_t sat_s(int64_t v, int bits, uint32_t *q)
{
  int64_t hi = ((int64_t)1 << (bits - 1)) - 1, lo = -hi - 1;
  if (v > hi) { *q = 1; return (int32_t)hi; }
  if (v < lo) { *q = 1; return (int32_t)lo; }
  return (int32_t)v;
}
static uint32_t sat_u(int64_t v, int bits, uint32_t *q)
{
  int64_t hi = ((int64_t)1 << bits) - 1;
  if (v > hi) { *q = 1; return (uint32_t)hi; }
  if (v < 0) { *q = 1; return 0; }
  return (uint32_t)v;
}
/* somme e differenze in parallelo su 4 byte o 2 mezze parole (SADD8 … UHSUB16) */
static uint32_t dsp_par(uint32_t a, uint32_t b, uint32_t im)
{
  uint32_t k = im & 7u, mod = (im >> 4) & 3u, uns = (im >> 6) & 1u, r = 0, ge = 0, nq = 0;
  int b8 = k == 0 || k == 4, w = b8 ? 8 : 16, n = b8 ? 4 : 2;
  for (int j = 0; j < n; j++) {
    int jb = j, sub;
    if (k == 2) { jb = 1 - j; sub = j == 0; } else if (k == 6) { jb = 1 - j; sub = j == 1; } else sub = k >= 4;   /* ASX, SAX: operandi incrociati */
    uint32_t xa = a >> (j * w), xb = b >> (jb * w);
    int32_t va = uns ? (int32_t)(xa & (b8 ? 0xFFu : 0xFFFFu)) : sx(xa, w), vb = uns ? (int32_t)(xb & (b8 ? 0xFFu : 0xFFFFu)) : sx(xb, w);
    int32_t t = sub ? va - vb : va + vb;
    int g = uns ? (sub ? t >= 0 : t >= (1 << w)) : t >= 0;
    if (mod == 1) t = uns ? (int32_t)sat_u(t, w, &nq) : sat_s(t, w, &nq);
    else if (mod == 2) t >>= 1;
    else if (g) ge |= (b8 ? 1u : 3u) << (b8 ? j : 2 * j);
    r |= ((uint32_t)t & (b8 ? 0xFFu : 0xFFFFu)) << (j * w);
  }
  if (mod == 0) G.ge = ge;
  return r;
}
static void dsp(const ins_t *i)
{
  uint32_t n = R[i->b], m = R[i->c], im = i->imm, ra = (im >> 8) & 15u, r = 0;
  int32_t p1, p2;
  int64_t t;
#define ACC(x) do { t = (int64_t)(x) + (int32_t)R[ra]; if (t != (int32_t)t) G.q = 1; r = (uint32_t)t; } while (0)
  switch (i->op2) {
    case DSP_QADD: r = (uint32_t)sat_s((int64_t)(int32_t)m + (int32_t)n, 32, &G.q); break;
    case DSP_QSUB: r = (uint32_t)sat_s((int64_t)(int32_t)m - (int32_t)n, 32, &G.q); break;
    case DSP_QDADD: r = (uint32_t)sat_s((int64_t)(int32_t)m + sat_s(2 * (int64_t)(int32_t)n, 32, &G.q), 32, &G.q); break;
    case DSP_QDSUB: r = (uint32_t)sat_s((int64_t)(int32_t)m - sat_s(2 * (int64_t)(int32_t)n, 32, &G.q), 32, &G.q); break;
    case DSP_PAR: r = dsp_par(n, m, im); break;
    case DSP_SMUL: case DSP_SMLA:
      p1 = (int32_t)(int16_t)(im & 2u ? n >> 16 : n) * (int16_t)(im & 1u ? m >> 16 : m);
      if (i->op2 == DSP_SMUL) r = (uint32_t)p1; else ACC(p1);
      break;
    case DSP_SMULW: case DSP_SMLAW:
      p1 = (int32_t)(((int64_t)(int32_t)n * (int16_t)(im & 1u ? m >> 16 : m)) >> 16);
      if (i->op2 == DSP_SMULW) r = (uint32_t)p1; else ACC(p1);
      break;
    case DSP_SMUAD: case DSP_SMLAD: case DSP_SMUSD: case DSP_SMLSD: case DSP_SMLALD: case DSP_SMLSLD: {
      uint32_t mm = im & 1u ? m >> 16 | m << 16 : m;
      p1 = (int32_t)(int16_t)n * (int16_t)mm; p2 = (int32_t)(int16_t)(n >> 16) * (int16_t)(mm >> 16);
      int64_t x = i->op2 == DSP_SMUSD || i->op2 == DSP_SMLSD || i->op2 == DSP_SMLSLD ? (int64_t)p1 - p2 : (int64_t)p1 + p2;
      if (i->op2 == DSP_SMLALD || i->op2 == DSP_SMLSLD) { uint64_t v = ((uint64_t)R[ra] << 32 | R[i->a]) + (uint64_t)x; R[i->a] = (uint32_t)v; R[ra] = (uint32_t)(v >> 32); return; }
      if (i->op2 == DSP_SMUAD || i->op2 == DSP_SMUSD) { if (x != (int32_t)x) G.q = 1; r = (uint32_t)x; } else { x += (int32_t)R[ra]; if (x != (int32_t)x) G.q = 1; r = (uint32_t)x; }
      break;
    }
    case DSP_SMMUL: r = (uint32_t)((uint64_t)((int64_t)(int32_t)n * (int32_t)m + (im & 1u ? 0x80000000ll : 0)) >> 32); break;
    case DSP_SMMLA: r = (uint32_t)(((uint64_t)R[ra] << 32) + (uint64_t)((int64_t)(int32_t)n * (int32_t)m) + (im & 1u ? 0x80000000ull : 0) >> 32); break;
    case DSP_SMMLS: r = (uint32_t)(((uint64_t)R[ra] << 32) - (uint64_t)((int64_t)(int32_t)n * (int32_t)m) + (im & 1u ? 0x80000000ull : 0) >> 32); break;
    case DSP_USAD8: case DSP_USADA8:
      for (int j = 0; j < 32; j += 8) { int x = (int)((n >> j) & 255u) - (int)((m >> j) & 255u); r += (uint32_t)(x < 0 ? -x : x); }
      if (i->op2 == DSP_USADA8) r += R[ra];
      break;
    case DSP_SMLALXY: {
      uint64_t v = ((uint64_t)R[ra] << 32 | R[i->a]) + (uint64_t)(int64_t)((int32_t)(int16_t)(im & 2u ? n >> 16 : n) * (int16_t)(im & 1u ? m >> 16 : m));
      R[i->a] = (uint32_t)v; R[ra] = (uint32_t)(v >> 32); return;
    }
  }
#undef ACC
  R[i->a] = r;
}

/* ---- FPU a precisione singola (arrotondamento al più vicino) ---- */
#define FQNAN 0x7FC00000u
static int isnan_u(uint32_t u) { return (u & 0x7FFFFFFFu) > 0x7F800000u; }
/* NaN come sulla FPU vera: quello che arriva da un operando (il primo "signaling", poi il primo) o quello standard */
static uint32_t nan_da(uint32_t a, uint32_t b, uint32_t c)
{
  uint32_t v[3] = {a, b, c};
  if (!(G.fpscr & (1u << 25))) {
    for (int i = 0; i < 3; i++) if (isnan_u(v[i]) && !(v[i] & 0x400000u)) return v[i] | 0x400000u;
    for (int i = 0; i < 3; i++) if (isnan_u(v[i])) return v[i];
  }
  return FQNAN;
}
static uint32_t fz(uint32_t u) { return (G.fpscr & (1u << 24)) && !(u & 0x7F800000u) ? u & 0x80000000u : u; }
static uint32_t fu(float f) { union { float f; uint32_t u; } x = {f}; return x.u; }
static float uf(uint32_t u) { union { uint32_t u; float f; } x = {u}; return x.f; }
static uint32_t fris(float r, uint32_t a, uint32_t b, uint32_t c) { uint32_t u = fu(r); return isnan_u(u) ? nan_da(a, b, c) : fz(u); }
/* a·b + c con un solo arrotondamento: in double il prodotto è esatto; la somma si arrotonda "al dispari" e poi a float */
static float ffma(float a, float b, float c)
{
  double p = (double)a * b, x = c, s = p + x;
  if (s != s || s - s != 0) return (float)s;
  double bb = s - p, e = (p - (s - bb)) + (x - bb);
  if (e != 0) { union { double d; int64_t i; } z = {s}; if (!(z.i & 1)) { z.i += (e > 0) == (s > 0) ? 1 : -1; s = z.d; } }
  return (float)s;
}
static uint32_t f2i(uint32_t u, int sg, int zero, int frac)
{
  if (isnan_u(u)) return 0;
  double v = (double)uf(fz(u));
  if (frac) v = ldexp(v, frac);
  v = zero ? trunc(v) : rint(v);
  if (sg) return v >= 2147483647.0 ? 0x7FFFFFFFu : v <= -2147483648.0 ? 0x80000000u : (uint32_t)(int32_t)v;
  return v >= 4294967295.0 ? 0xFFFFFFFFu : v <= 0 ? 0 : (uint32_t)v;
}
static void vfp(const ins_t *i)
{
  uint32_t f = i->imm & 255u, *d = &S.u[i->a], a = S.u[i->b & 31u], b = S.u[i->c & 31u], da = *d;
  if (G.fpscr & (3u << 22)) WARN_ONCE(120, "Il programma cambia il modo di arrotondamento della FPU (FPSCR.RMode): qui i calcoli restano «al più vicino».");
  if (f < 16) { a = fz(a); b = fz(b); }
#define NEG(x) ((x) ^ 0x80000000u)
  switch (f) {
    case 0: case 1: case 2: case 3: {
      uint32_t p = fris(uf(a) * uf(b), a, b, 0x3F800000u);
      if ((f == 1 || f == 3) && !0) p = NEG(p);
      uint32_t x = fz(f >= 2 ? NEG(da) : da);
      *d = fris(uf(x) + uf(p), x, p, 0x3F800000u); return;
    }
    case 4: *d = fris(uf(a) * uf(b), a, b, 0x3F800000u); return;
    case 5: *d = NEG(fris(uf(a) * uf(b), a, b, 0x3F800000u)); return;
    case 6: *d = fris(uf(a) + uf(b), a, b, 0x3F800000u); return;
    case 7: *d = fris(uf(a) - uf(b), a, b, 0x3F800000u); return;
    case 8: *d = fris(uf(a) / uf(b), a, b, 0x3F800000u); return;
    case 9: case 10: case 11: case 12: {
      uint32_t n = f == 10 || f == 12 ? NEG(a) : a, x = fz(f == 9 || f == 10 ? NEG(da) : da);
      *d = fris(ffma(uf(n), uf(b), uf(x)), x, n, b); return;
    }
    case 16: *d = b; return;
    case 17: *d = b & 0x7FFFFFFFu; return;
    case 18: *d = NEG(b); return;
    case 19: b = fz(b); *d = fris(__builtin_sqrtf(uf(b)), b, 0, 0); return;
    case 20: case 21: {                                     /* mezza precisione → singola */
      uint32_t h = f == 21 ? b >> 16 : b & 0xFFFFu, sg = (h & 0x8000u) << 16, e = (h >> 10) & 31u, m = h & 0x3FFu;
      if (e == 31) *d = m ? sg | 0x7FC00000u | m << 13 : sg | 0x7F800000u;
      else if (e) *d = sg | (e + 112u) << 23 | m << 13;
      else *d = sg | fu((float)m * 5.9604644775390625e-8f);
      return;
    }
    case 22: case 23: {                                     /* singola → mezza */
      uint32_t sg = (b >> 16) & 0x8000u, h; float x = uf(b & 0x7FFFFFFFu);
      if (isnan_u(b)) h = 0x7E00u | ((b >> 13) & 0x1FFu);
      else if (x >= 65520.0f) h = 0x7C00u;
      else if (x < 6.103515625e-5f) h = (uint32_t)rint((double)x * 16777216.0);
      else { uint32_t u = fu(x), r = u & 0x1FFFu; h = (u >> 13) - (112u << 10); if (r > 0x1000u || (r == 0x1000u && (h & 1u))) h++; }
      h |= sg;
      *d = f == 23 ? (da & 0xFFFFu) | h << 16 : (da & 0xFFFF0000u) | h; return;
    }
    case 24: case 25: case 26: case 27: {
      float x = uf(fz(da)), y = f >= 26 ? 0.0f : uf(fz(b));
      uint32_t n = x == y ? 6u : x < y ? 8u : x > y ? 2u : 3u;
      G.fpscr = (G.fpscr & 0x0FFFFFFFu) | n << 28; return;
    }
    case 28: *d = fu((float)b); return;
    case 29: *d = fu((float)(int32_t)b); return;
    case 30: *d = f2i(b, 0, 1, 0); return;
    case 31: *d = f2i(b, 0, 0, 0); return;
    case 32: *d = f2i(b, 1, 1, 0); return;
    case 33: *d = f2i(b, 1, 0, 0); return;
    default: {                                              /* virgola fissa: bit 0 = 32 bit, 1 = senza segno, 2 = da float */
      int w32 = f & 1u, uns = (f >> 1) & 1u, to = (f >> 2) & 1u, fr = (int)(i->imm >> 8);
      if (!to) { double v = w32 ? (uns ? (double)b : (double)(int32_t)b) : (uns ? (double)(uint16_t)b : (double)(int16_t)b); *d = fu((float)ldexp(v, -fr)); return; }
      uint32_t v = f2i(b, 1, 1, fr);
      if (w32) *d = uns ? f2i(b, 0, 1, fr) : v;
      else { int32_t x = (int32_t)v; *d = uns ? (uint32_t)(x < 0 ? 0 : x > 65535 ? 65535 : x) : (uint32_t)(x < -32768 ? -32768 : x > 32767 ? 32767 : x); }
      return;
    }
  }
}

/* ---- giri a vuoto ---- */
static int probing, probe_side;            /* probe_side: nel giro è successo qualcosa che impedisce di saltare */
static uint32_t probe_head, probe_r[16], probe_f[3], probe_s[32];
static uint64_t probe_t0, cicli_saltati;
static int loop_cnt = 8;
#define NLOG 96
static struct { uint32_t a, v; } probe_log[NLOG]; static int probe_n;
static uint8_t loop_fail[256];
static uint16_t loop_wait[256];

static void probe_store(uint32_t a)         /* prima di scrivere in RAM durante la prova: tiene il valore vecchio */
{
  a &= ~3u;
  for (int i = 0; i < probe_n; i++) if (probe_log[i].a == a) return;
  if (probe_n >= NLOG) { probe_side = 1; return; }
  probe_log[probe_n].a = a; probe_log[probe_n++].v = *(uint32_t *)(ram + (a - RAM0));
}
static void probe_fine(void) { probing = 0; lim_aggiorna(); }
static void lim_aggiorna(void) { ram_lim = wp_n ? 0 : 0x18000u - 3u; ram_wlim = wp_n || probing ? 0 : 0x18000u - 3u; }

static void loop_check(uint32_t t)
{
  uint32_t h = (t >> 1) & 255u;
  if (probing) {
    if (t == probe_head) {
      int uguale = !probe_side && probe_f[0] == G.nz && probe_f[1] == G.cf && probe_f[2] == G.vf
        && !memcmp(probe_r, R, 15 * 4) && !memcmp(probe_s, S.u, sizeof S.u);
      for (int i = 0; i < probe_n && uguale; i++) if (*(uint32_t *)(ram + (probe_log[i].a - RAM0)) != probe_log[i].v) uguale = 0;
      probe_fine();
      if (uguale) {
        uint64_t per = now() - probe_t0;
        if (G.left > 0 && per > 0) { uint32_t k = (uint32_t)((uint64_t)(G.left - 1) / per); G.left -= (int32_t)(k * per); cicli_saltati += k * per; }
        loop_fail[h] = 0; loop_cnt = 2;
      } else { if (loop_fail[h] < 10) loop_fail[h]++; loop_wait[h] = (uint16_t)(1u << loop_fail[h]); loop_cnt = 4; }
    } else if (t < probe_head || now() - probe_t0 > 20000) {
      uint32_t p = (probe_head >> 1) & 255u;
      probe_fine();
      if (loop_fail[p] < 10) loop_fail[p]++;
      loop_wait[p] = (uint16_t)(1u << loop_fail[p]); loop_cnt = 1;
    } else loop_cnt = 1;
    return;
  }
  if (loop_wait[h]) { loop_wait[h]--; loop_cnt = 2; return; }
  probing = 1; probe_side = 0; probe_n = 0; probe_head = t; probe_t0 = now();
  memcpy(probe_r, R, sizeof probe_r); memcpy(probe_s, S.u, sizeof S.u);
  probe_f[0] = G.nz; probe_f[1] = G.cf; probe_f[2] = G.vf;
  loop_cnt = 1;
  lim_aggiorna();
}

static uint32_t xpsr_flag(void)
{
  uint32_t n = G.nz >> 31, z = G.nz == 0;
  return n << 31 | z << 30 | G.cf << 29 | G.vf << 28 | G.q << 27 | G.ge << 16;
}
static void xpsr_metti(uint32_t v)
{
  G.nz = (v & 0x40000000u) ? 0 : (v & 0x80000000u) ? 0x80000000u : 1u;
  G.cf = (v >> 29) & 1u; G.vf = (v >> 28) & 1u; G.q = (v >> 27) & 1u; G.ge = (v >> 16) & 15u;
}
static int cond_vera(uint32_t c, uint32_t nz, uint32_t cf, uint32_t vf)
{
  uint32_t n = nz >> 31, r;
  switch (c >> 1) {
    case 0: r = nz == 0; break;
    case 1: r = cf; break;
    case 2: r = n; break;
    case 3: r = vf; break;
    case 4: r = cf && nz; break;
    case 5: r = n == vf; break;
    case 6: r = nz && n == vf; break;
    default: return 1;
  }
  return (int)(r ^ (c & 1u));
}

static uint32_t mrs(uint32_t sys);
static void msr(uint32_t sys, uint32_t mask, uint32_t v);
static void eccezione(int n);                 /* entra nell'eccezione n (R[15] = indirizzo di ritorno) */
static void eccezione_esci(uint32_t exc);
static int fpu_accesa(void);

/* esegue istruzioni finché G.left > 0. Entra ed esce con R[15] = prossima istruzione */
static void run(void)
{
  register int32_t left = G.left;
  register uint32_t nz = G.nz, cf = G.cf, vf = G.vf;
  register const ins_t *ip = ip_di(R[15] & ~1u), *i;
  register uint32_t t, u;
  uint8_t opc;
#define SPILL() (G.left = left, G.nz = nz, G.cf = cf, G.vf = vf, G.ci = i)
#define RELOAD() (left = G.left, nz = G.nz, cf = G.cf, vf = G.vf)
#define FUORI() do { left = G.left; if (__builtin_expect(G.fault, 0)) goto errore; } while (0)
#define GOTO(addr) (ip = ip_di(addr))
#define RDN(dst, addr, T, n) do { uint32_t _a = (addr), _o = _a - RAM0; if (__builtin_expect(_o < ram_lim, 1)) dst = *(T *)(ram + _o); else { G.left = left; G.ci = i; dst = (T)rd_slow(_a, n); FUORI(); } } while (0)
#define WRN(addr, val, T, n) do { uint32_t _a = (addr), _o = _a - RAM0, _v = (val); if (__builtin_expect(_o < ram_wlim, 1)) *(T *)(ram + _o) = (T)_v; else { G.left = left; G.ci = i; wr_slow(_a, _v, n); FUORI(); } } while (0)
#define ADDF(x, y) do { uint32_t _x = (x), _y = (y), _r = _x + _y; cf = _r < _x; vf = ((_x ^ _r) & (_y ^ _r)) >> 31; nz = _r; t = _r; } while (0)
#define SUBF(x, y) do { uint32_t _x = (x), _y = (y), _r = _x - _y; cf = _x >= _y; vf = ((_x ^ _y) & (_x ^ _r)) >> 31; nz = _r; t = _r; } while (0)
#define ADCF(x, y) do { uint32_t _x = (x), _y = (y); uint64_t _w = (uint64_t)_x + _y + cf; uint32_t _r = (uint32_t)_w; cf = (uint32_t)(_w >> 32); vf = ((_x ^ _r) & (_y ^ _r)) >> 31; nz = _r; t = _r; } while (0)
#define SALTA(cnd) if (cnd) { u = i->imm; left -= 2; goto salto; } break
  while (left > 0) {
    i = ip;
    ip = i + i->adv;
    left -= i->cy;
    opc = i->op;
  di_nuovo:
    switch (opc) {
      case OP_DECODE: decodifica(pc_di(i)); ip = i; break;
      case OP_COND:
        if (!cond_vera(i->cond, nz, cf, vf)) { left += i->cy - 1; break; }
        opc = i == scr ? cop_scr : cop[i - dec]; goto di_nuovo;
      case OP_BP: {
        uint32_t a = pc_di(i); int b = bp_trova(a);
        if (bp_salta != a) { left += i->cy; SPILL(); G.stop = STOP_BP; stop_addr = a; R[15] = a; kick(); return; }
        bp_salta = 1; opc = b >= 0 ? bp_op[b] : (uint8_t)OP_UNDEF; goto di_nuovo;
      }
      case OP_RAMNEXT: decodifica_ram(scr_pc + (uint32_t)(i - scr) * 2u); ip = scr; break;
      case OP_NOP: case OP_BARRIER: break;

      case OP_MOV_I: R[i->a] = i->imm; break;
      case OP_MOVS_I: R[i->a] = nz = i->imm; break;
      case OP_MOV_R: R[i->a] = R[i->c]; break;
      case OP_MOVS_R: R[i->a] = nz = R[i->c]; break;
      case OP_MVN_R: R[i->a] = ~R[i->c]; break;
      case OP_MVNS_R: R[i->a] = nz = ~R[i->c]; break;
      case OP_MOV_PC: u = R[i->c]; goto salto;
      case OP_ADD_PC: u = i->imm + R[i->c]; goto salto;
      case OP_MOVT: R[i->a] = (R[i->a] & 0xFFFFu) | i->imm; break;

      case OP_ADD_I: R[i->a] = R[i->b] + i->imm; break;
      case OP_ADDS_I: ADDF(R[i->b], i->imm); R[i->a] = t; break;
      case OP_SUBS_I: SUBF(R[i->b], i->imm); R[i->a] = t; break;
      case OP_RSB_I: R[i->a] = i->imm - R[i->b]; break;
      case OP_RSBS_I: SUBF(i->imm, R[i->b]); R[i->a] = t; break;
      case OP_CMP_I: SUBF(R[i->b], i->imm); break;
      case OP_CMN_I: ADDF(R[i->b], i->imm); break;
      case OP_TST_I: nz = R[i->b] & i->imm; break;
      case OP_AND_I: R[i->a] = R[i->b] & i->imm; break;
      case OP_ANDS_I: R[i->a] = nz = R[i->b] & i->imm; break;
      case OP_ORR_I: R[i->a] = R[i->b] | i->imm; break;
      case OP_ORRS_I: R[i->a] = nz = R[i->b] | i->imm; break;
      case OP_EOR_I: R[i->a] = R[i->b] ^ i->imm; break;
      case OP_EORS_I: R[i->a] = nz = R[i->b] ^ i->imm; break;

      case OP_ADD_R: R[i->a] = R[i->b] + R[i->c]; break;
      case OP_ADDS_R: ADDF(R[i->b], R[i->c]); R[i->a] = t; break;
      case OP_SUB_R: R[i->a] = R[i->b] - R[i->c]; break;
      case OP_SUBS_R: SUBF(R[i->b], R[i->c]); R[i->a] = t; break;
      case OP_CMP_R: SUBF(R[i->b], R[i->c]); break;
      case OP_CMN_R: ADDF(R[i->b], R[i->c]); break;
      case OP_TST_R: nz = R[i->b] & R[i->c]; break;
      case OP_ADC_R: R[i->a] = R[i->b] + R[i->c] + cf; break;
      case OP_ADCS_R: ADCF(R[i->b], R[i->c]); R[i->a] = t; break;
      case OP_SBC_R: R[i->a] = R[i->b] + ~R[i->c] + cf; break;
      case OP_SBCS_R: ADCF(R[i->b], ~R[i->c]); R[i->a] = t; break;
      case OP_AND_R: R[i->a] = R[i->b] & R[i->c]; break;
      case OP_ANDS_R: R[i->a] = nz = R[i->b] & R[i->c]; break;
      case OP_ORR_R: R[i->a] = R[i->b] | R[i->c]; break;
      case OP_ORRS_R: R[i->a] = nz = R[i->b] | R[i->c]; break;
      case OP_EOR_R: R[i->a] = R[i->b] ^ R[i->c]; break;
      case OP_EORS_R: R[i->a] = nz = R[i->b] ^ R[i->c]; break;
      case OP_BIC_R: R[i->a] = R[i->b] & ~R[i->c]; break;
      case OP_BICS_R: R[i->a] = nz = R[i->b] & ~R[i->c]; break;

      case OP_LSL_I: R[i->a] = R[i->b] << i->imm; break;
      case OP_LSLS_I: t = R[i->b]; cf = (t >> (32u - i->imm)) & 1u; R[i->a] = nz = t << i->imm; break;
      case OP_LSR_I: R[i->a] = i->imm > 31u ? 0 : R[i->b] >> i->imm; break;
      case OP_LSRS_I: t = R[i->b]; cf = (t >> (i->imm - 1u)) & 1u; R[i->a] = nz = i->imm > 31u ? 0 : t >> i->imm; break;
      case OP_ASR_I: R[i->a] = (uint32_t)((int32_t)R[i->b] >> (i->imm > 31u ? 31u : i->imm)); break;
      case OP_ASRS_I: t = R[i->b]; cf = (t >> (i->imm - 1u)) & 1u; R[i->a] = nz = (uint32_t)((int32_t)t >> (i->imm > 31u ? 31u : i->imm)); break;
      case OP_SHR: { uint32_t c; R[i->a] = shift_c(R[i->b], i->imm, R[i->c] & 255u, cf, &c); break; }
      case OP_SHRS: { uint32_t c; R[i->a] = nz = shift_c(R[i->b], i->imm, R[i->c] & 255u, cf, &c); cf = c; break; }

      case OP_DPG_R: case OP_DPG_I: {
        uint32_t op, s, c, y, x = i->b == 16 ? 0 : R[i->b];
        if (opc == OP_DPG_R) { op = i->imm & 15u; s = i->imm & 16u; y = shift_c(R[i->c], (i->imm >> 5) & 7u, (i->imm >> 8) & 63u, cf, &c); }
        else { op = i->c & 15u; s = i->c & 16u; y = i->imm; c = i->c & 32u ? y >> 31 : cf; if (i->c & 64u) c ^= 1u; }
        switch (op) {
          case DP_AND: t = x & y; break;
          case DP_BIC: t = x & ~y; break;
          case DP_ORR: t = x | y; break;
          case DP_ORN: t = x | ~y; break;
          case DP_EOR: t = x ^ y; break;
          case DP_ADD: if (s) ADDF(x, y); else t = x + y; goto dp_ar;
          case DP_ADC: if (s) ADCF(x, y); else t = x + y + cf; goto dp_ar;
          case DP_SBC: if (s) ADCF(x, ~y); else t = x + ~y + cf; goto dp_ar;
          case DP_SUB: if (s) SUBF(x, y); else t = x - y; goto dp_ar;
          default: if (s) SUBF(y, x); else t = y - x; goto dp_ar;
        }
        if (s) { nz = t; cf = c; }
      dp_ar:
        if (i->a != 16) R[i->a] = t;
        break;
      }

      case OP_MUL: R[i->a] = R[i->b] * R[i->c]; break;
      case OP_MULS: R[i->a] = nz = R[i->b] * R[i->c]; break;
      case OP_MLA: R[i->a] = R[i->b] * R[i->c] + R[i->imm]; break;
      case OP_MLS: R[i->a] = R[i->imm] - R[i->b] * R[i->c]; break;
      case OP_UMULL: { uint64_t w = (uint64_t)R[i->b] * R[i->c]; R[i->a] = (uint32_t)w; R[i->imm] = (uint32_t)(w >> 32); break; }
      case OP_SMULL: { int64_t w = (int64_t)(int32_t)R[i->b] * (int32_t)R[i->c]; R[i->a] = (uint32_t)w; R[i->imm] = (uint32_t)((uint64_t)w >> 32); break; }
      case OP_UMLAL: { uint64_t w = (uint64_t)R[i->b] * R[i->c] + ((uint64_t)R[i->imm] << 32 | R[i->a]); R[i->a] = (uint32_t)w; R[i->imm] = (uint32_t)(w >> 32); break; }
      case OP_SMLAL: { uint64_t w = (uint64_t)((int64_t)(int32_t)R[i->b] * (int32_t)R[i->c]) + ((uint64_t)R[i->imm] << 32 | R[i->a]); R[i->a] = (uint32_t)w; R[i->imm] = (uint32_t)(w >> 32); break; }
      case OP_UMAAL: { uint64_t w = (uint64_t)R[i->b] * R[i->c] + R[i->imm] + R[i->a]; R[i->a] = (uint32_t)w; R[i->imm] = (uint32_t)(w >> 32); break; }
      case OP_UDIV: case OP_SDIV:
        t = R[i->c];
        if (!t) {
          if (SCB->CCR & SCB_CCR_DIV_0_TRP_Msk) { SPILL(); usage_fault(1u << 25, "divisione intera per zero"); goto errore; }
          SPILL(); WARN_ONCE(121, "Divisione intera per zero (@%08x@): il Cortex-M4 non si ferma, il risultato è 0.", (unsigned)pc_di(i));
          R[i->a] = 0; break;
        }
        if (opc == OP_UDIV) R[i->a] = R[i->b] / t;
        else R[i->a] = t == 0xFFFFFFFFu ? 0u - R[i->b] : (uint32_t)((int32_t)R[i->b] / (int32_t)t);
        break;

      case OP_UXTB: R[i->a] = R[i->c] & 0xFFu; break;
      case OP_UXTH: R[i->a] = R[i->c] & 0xFFFFu; break;
      case OP_SXTB: R[i->a] = (uint32_t)(int32_t)(int8_t)R[i->c]; break;
      case OP_SXTH: R[i->a] = (uint32_t)(int32_t)(int16_t)R[i->c]; break;
      case OP_XTG: {
        uint32_t r = i->imm >> 8, v = R[i->c], x = i->b == 16 ? 0 : R[i->b];
        if (r) v = v >> r | v << (32u - r);
        switch (i->imm & 7u) {
          case 0: t = x + (uint32_t)(int32_t)(int16_t)v; break;
          case 1: t = x + (v & 0xFFFFu); break;
          case 2: t = ((x + (uint32_t)(int32_t)(int8_t)v) & 0xFFFFu) | ((x >> 16) + (uint32_t)(int32_t)(int8_t)(v >> 16)) << 16; break;
          case 3: t = ((x + (v & 0xFFu)) & 0xFFFFu) | ((x >> 16) + ((v >> 16) & 0xFFu)) << 16; break;
          case 4: t = x + (uint32_t)(int32_t)(int8_t)v; break;
          default: t = x + (v & 0xFFu); break;
        }
        R[i->a] = t; break;
      }
      case OP_UBFX: R[i->a] = (R[i->b] >> i->c) & i->imm; break;
      case OP_SBFX: R[i->a] = (uint32_t)((int32_t)(R[i->b] << ((32u - i->c - i->imm) & 31u)) >> (32u - i->c)); break;
      case OP_BFI: R[i->a] = (R[i->a] & ~i->imm) | ((R[i->b] << i->c) & i->imm); break;
      case OP_BFC: R[i->a] &= ~i->imm; break;
      case OP_CLZ: t = R[i->c]; R[i->a] = t ? (uint32_t)__builtin_clz(t) : 32u; break;
      case OP_RBIT: R[i->a] = __builtin_bitreverse32(R[i->c]); break;
      case OP_REV: R[i->a] = __builtin_bswap32(R[i->c]); break;
      case OP_REV16: t = R[i->c]; R[i->a] = (t & 0x00FF00FFu) << 8 | ((t >> 8) & 0x00FF00FFu); break;
      case OP_REVSH: R[i->a] = (uint32_t)(int32_t)(int16_t)__builtin_bswap16((uint16_t)R[i->c]); break;
      case OP_DSP: dsp(i); break;
      case OP_SEL: { uint32_t m = (G.ge & 1u ? 0xFFu : 0) | (G.ge & 2u ? 0xFF00u : 0) | (G.ge & 4u ? 0xFF0000u : 0) | (G.ge & 8u ? 0xFF000000u : 0); R[i->a] = (R[i->b] & m) | (R[i->c] & ~m); break; }
      case OP_PKH: {
        uint32_t c, n = i->imm & 31u, tb = i->imm >> 8;
        t = shift_c(R[i->c], tb ? 2 : 0, tb && !n ? 32 : n, 0, &c);
        R[i->a] = tb ? (R[i->b] & 0xFFFF0000u) | (t & 0xFFFFu) : (R[i->b] & 0xFFFFu) | (t & 0xFFFF0000u);
        break;
      }
      case OP_SAT: {
        uint32_t c, n = i->imm & 31u, sh = i->imm >> 8, v = R[i->b], un = i->c & 1u;
        if (i->c & 2u) {
          int32_t lo = (int16_t)v, hi = (int16_t)(v >> 16);
          t = un ? sat_u(lo, (int)n, &G.q) | sat_u(hi, (int)n, &G.q) << 16 : ((uint32_t)sat_s(lo, (int)n + 1, &G.q) & 0xFFFFu) | (uint32_t)sat_s(hi, (int)n + 1, &G.q) << 16;
        } else {
          v = shift_c(v, i->c & 4u ? 2 : 0, sh, 0, &c);
          t = un ? sat_u((int32_t)v, (int)n, &G.q) : (uint32_t)sat_s((int32_t)v, (int)n + 1, &G.q);
        }
        R[i->a] = t; break;
      }

      /* ---- memoria ---- (R16() = base 0 per gli indirizzi già calcolati dal PC) */
#define BASE() (i->b == 16 ? 0u : R[i->b])
      case OP_LDR_I: RDN(t, R[i->b] + i->imm, u32u, 4); if (i->a == 15) { u = t; goto salto_x; } R[i->a] = t; break;
      case OP_LDRB_I: RDN(t, BASE() + i->imm, uint8_t, 1); R[i->a] = t; break;
      case OP_LDRH_I: RDN(t, BASE() + i->imm, u16u, 2); R[i->a] = t; break;
      case OP_LDRSB_I: RDN(t, BASE() + i->imm, uint8_t, 1); R[i->a] = (uint32_t)(int32_t)(int8_t)t; break;
      case OP_LDRSH_I: RDN(t, BASE() + i->imm, u16u, 2); R[i->a] = (uint32_t)(int32_t)(int16_t)t; break;
      case OP_STR_I: WRN(R[i->b] + i->imm, R[i->a], u32u, 4); break;
      case OP_STRB_I: WRN(R[i->b] + i->imm, R[i->a], uint8_t, 1); break;
      case OP_STRH_I: WRN(R[i->b] + i->imm, R[i->a], u16u, 2); break;
      case OP_LDR_R: RDN(t, R[i->b] + (R[i->c] << i->imm), u32u, 4); if (i->a == 15) { u = t; goto salto_x; } R[i->a] = t; break;
      case OP_LDRB_R: RDN(t, R[i->b] + (R[i->c] << i->imm), uint8_t, 1); R[i->a] = t; break;
      case OP_LDRH_R: RDN(t, R[i->b] + (R[i->c] << i->imm), u16u, 2); R[i->a] = t; break;
      case OP_LDRSB_R: RDN(t, R[i->b] + (R[i->c] << i->imm), uint8_t, 1); R[i->a] = (uint32_t)(int32_t)(int8_t)t; break;
      case OP_LDRSH_R: RDN(t, R[i->b] + (R[i->c] << i->imm), u16u, 2); R[i->a] = (uint32_t)(int32_t)(int16_t)t; break;
      case OP_STR_R: WRN(R[i->b] + (R[i->c] << i->imm), R[i->a], u32u, 4); break;
      case OP_STRB_R: WRN(R[i->b] + (R[i->c] << i->imm), R[i->a], uint8_t, 1); break;
      case OP_STRH_R: WRN(R[i->b] + (R[i->c] << i->imm), R[i->a], u16u, 2); break;
      case OP_LDR_PC: RDN(t, i->imm, u32u, 4); if (i->a == 15) { u = t; goto salto_x; } R[i->a] = t; break;
      case OP_LS_WB: {                                      /* indirizzo che si aggiorna: prima (P) o dopo */
        uint32_t base = R[i->b], nb = base + i->imm, a = i->c & 16u ? nb : base;
        if (i->c & 4u) {
          switch (i->c & 11u) {
            case 0: RDN(t, a, uint8_t, 1); break;
            case 1: RDN(t, a, u16u, 2); break;
            case 2: RDN(t, a, u32u, 4); break;
            case 8: RDN(t, a, uint8_t, 1); t = (uint32_t)(int32_t)(int8_t)t; break;
            default: RDN(t, a, u16u, 2); t = (uint32_t)(int32_t)(int16_t)t; break;
          }
          R[i->b] = nb;
          if (i->a == 15) { u = t; goto salto_x; }
          R[i->a] = t;
        } else {
          t = R[i->a];
          switch (i->c & 3u) { case 0: WRN(a, t, uint8_t, 1); break; case 1: WRN(a, t, u16u, 2); break; default: WRN(a, t, u32u, 4); break; }
          R[i->b] = nb;
        }
        break;
      }
      case OP_LDRD: case OP_STRD: {
        uint32_t base = BASE(), nb = base + i->imm, a = i->op2 & 1u ? nb : base;
        if (a & 3u) { SPILL(); usage_fault(1u << 24, "LDRD/STRD a un indirizzo non multiplo di 4"); goto errore; }
        if (opc == OP_LDRD) { RDN(t, a, u32u, 4); RDN(u, a + 4u, u32u, 4); if (i->op2 & 2u) R[i->b] = nb; R[i->a] = t; R[i->c] = u; }
        else { WRN(a, R[i->a], u32u, 4); WRN(a + 4u, R[i->c], u32u, 4); if (i->op2 & 2u) R[i->b] = nb; }
        break;
      }
      case OP_PUSH: {
        uint32_t a = R[13] - 4u * i->c, sp = a;
        if (a & 3u) { SPILL(); usage_fault(1u << 24, "stack non allineato a 4"); goto errore; }
        for (uint32_t l = i->imm; l; l &= l - 1u, a += 4u) WRN(a, R[__builtin_ctz(l)], u32u, 4);
        R[13] = sp; break;
      }
      case OP_POP: case OP_POP_PC: {
        uint32_t a = R[13], l = i->imm & 0x7FFFu, v[16]; int n = 0;
        if (a & 3u) { SPILL(); usage_fault(1u << 24, "stack non allineato a 4"); goto errore; }
        for (uint32_t k = l; k; k &= k - 1u, a += 4u) { RDN(t, a, u32u, 4); v[n++] = t; }
        if (opc == OP_POP_PC) { RDN(u, a, u32u, 4); a += 4u; }
        n = 0; for (uint32_t k = l; k; k &= k - 1u) R[__builtin_ctz(k)] = v[n++];
        R[13] = a;
        if (opc == OP_POP_PC) goto salto_x;
        break;
      }
      case OP_LDM: {
        uint32_t base = R[i->b], a = i->a & 2u ? base - 4u * i->c : base, v[16]; int n = 0;
        uint32_t nb = i->a & 2u ? a : base + 4u * i->c;
        if (a & 3u) { SPILL(); usage_fault(1u << 24, "LDM a un indirizzo non multiplo di 4"); goto errore; }
        for (uint32_t k = i->imm; k; k &= k - 1u, a += 4u) { RDN(t, a, u32u, 4); v[n++] = t; }
        if (i->a & 1u) R[i->b] = nb;
        n = 0; u = 0; for (uint32_t k = i->imm; k; k &= k - 1u) { uint32_t r = (uint32_t)__builtin_ctz(k); if (r == 15) u = v[n++]; else R[r] = v[n++]; }
        if (i->imm >> 15) goto salto_x;
        break;
      }
      case OP_STM: {
        uint32_t base = R[i->b], a = i->a & 2u ? base - 4u * i->c : base, nb = i->a & 2u ? a : base + 4u * i->c;
        if (a & 3u) { SPILL(); usage_fault(1u << 24, "STM a un indirizzo non multiplo di 4"); goto errore; }
        for (uint32_t k = i->imm; k; k &= k - 1u, a += 4u) WRN(a, R[__builtin_ctz(k)], u32u, 4);
        if (i->a & 1u) R[i->b] = nb;
        break;
      }
      case OP_LDREX: { uint32_t a = R[i->b] + i->imm; if (i->c == 4) RDN(t, a, u32u, 4); else if (i->c == 2) RDN(t, a, u16u, 2); else RDN(t, a, uint8_t, 1); R[i->a] = t; G.excl = a; G.excl_ok = 1; probe_side = 1; break; }
      case OP_STREX: {
        uint32_t a = R[i->b] + i->imm;
        if (!G.excl_ok || G.excl != a) { R[i->op2] = 1; G.excl_ok = 0; break; }
        if (i->c == 4) WRN(a, R[i->a], u32u, 4); else if (i->c == 2) WRN(a, R[i->a], u16u, 2); else WRN(a, R[i->a], uint8_t, 1);
        G.excl_ok = 0; R[i->op2] = 0; break;
      }
      case OP_CLREX: G.excl_ok = 0; break;
      case OP_TBB: t = i->b == 15 ? i->imm : R[i->b]; RDN(t, t + R[i->c], uint8_t, 1); u = i->imm + 2u * t; goto salto;
      case OP_TBH: t = i->b == 15 ? i->imm : R[i->b]; RDN(t, t + 2u * R[i->c], u16u, 2); u = i->imm + 2u * t; goto salto;

      /* ---- salti ---- */
      case OP_B: u = i->imm; left -= 2; goto salto;
      case OP_BEQ: SALTA(nz == 0);
      case OP_BNE: SALTA(nz != 0);
      case OP_BCS: SALTA(cf);
      case OP_BCC: SALTA(!cf);
      case OP_BMI: SALTA(nz >> 31);
      case OP_BPL: SALTA(!(nz >> 31));
      case OP_BVS: SALTA(vf);
      case OP_BVC: SALTA(!vf);
      case OP_BHI: SALTA(cf && nz);
      case OP_BLS: SALTA(!cf || !nz);
      case OP_BGE: SALTA((nz >> 31) == vf);
      case OP_BLT: SALTA((nz >> 31) != vf);
      case OP_BGT: SALTA(nz && (nz >> 31) == vf);
      case OP_BLE: SALTA(!nz || (nz >> 31) != vf);
      case OP_CBZ: SALTA(R[i->b] == 0);
      case OP_CBNZ: SALTA(R[i->b] != 0);
      case OP_BL: R[14] = pc_di(ip) | 1u; GOTO(i->imm); break;
      case OP_BLX: u = R[i->c]; R[14] = i->imm; goto salto_x;
      case OP_BX: u = R[i->c]; goto salto_x;

      /* ---- sistema ---- */
      case OP_MRS: SPILL(); R[i->a] = mrs(i->imm); break;
      case OP_MSR: SPILL(); msr(i->imm, i->c, R[i->b]); RELOAD(); break;
      case OP_CPS:                                          /* a = 1: disabilita */
        if ((G.control & 1u) && !G.ipsr) break;             /* senza privilegi non fa niente */
        SPILL();
        if (i->imm & 2u) G.primask = i->a;
        if (i->imm & 1u) G.faultmask = i->a;
        emu_irq_chiedi(); left = G.left; probe_side = 1; break;
      case OP_WFI: SPILL(); G.sleep = 1; kick(); left = G.left; break;
      case OP_WFE: if (G.event) { G.event = 0; break; } SPILL(); G.sleep = 2; kick(); left = G.left; break;
      case OP_SEV: G.event = 1; break;
      case OP_SVC: SPILL(); R[15] = pc_di(ip); eccezione(11); RELOAD(); GOTO(R[15]); break;
      case OP_BKPT: left += i->cy; SPILL(); G.stop = STOP_BKPT; stop_addr = R[15] = pc_di(i); kick(); return;
      case OP_UNDEF: {
        uint32_t a = pc_di(i), h = fetch16(a);
        SPILL();
        if (h == 0xDEFFu || !fetch_ok(a)) emit("X Il programma è saltato a 0x%08x, dove non c'è codice.", (unsigned)a);
        else if ((h >> 11) >= 0x1Du) emit("X Istruzione che questo emulatore non esegue (o che il Cortex-M4 non ha): codice %04x %04x all'indirizzo 0x%08x (@%08x@).", (unsigned)h, (unsigned)fetch16(a + 2u), (unsigned)a, (unsigned)a);
        else emit("X Istruzione che questo emulatore non esegue (o che il Cortex-M4 non ha): codice %04x all'indirizzo 0x%08x (@%08x@).", (unsigned)h, (unsigned)a, (unsigned)a);
        usage_fault(1u << 16, "istruzione non valida"); goto errore;
      }

      /* ---- FPU ---- */
#define FPU() do { if (!(G.control & 4u)) { if (!fpu_accesa()) { SPILL(); usage_fault(1u << 19, "istruzione della FPU con la FPU spenta (CPACR)"); goto errore; } G.control |= 4u; } } while (0)
      case OP_VLDR: { FPU(); uint32_t a = BASE() + i->imm; RDN(t, a, u32u, 4); if (i->c) { RDN(u, a + 4u, u32u, 4); S.u[i->a + 1] = u; } S.u[i->a] = t; break; }
      case OP_VSTR: { FPU(); uint32_t a = BASE() + i->imm; WRN(a, S.u[i->a], u32u, 4); if (i->c) WRN(a + 4u, S.u[i->a + 1], u32u, 4); break; }
      case OP_VLDM: case OP_VSTM: {
        FPU();
        uint32_t base = R[i->b], a = i->imm & 2u ? base - 4u * i->c : base, nb = i->imm & 2u ? a : base + 4u * i->c;
        for (uint32_t k = 0; k < i->c; k++, a += 4u) { if (opc == OP_VLDM) { RDN(t, a, u32u, 4); S.u[i->a + k] = t; } else WRN(a, S.u[i->a + k], u32u, 4); }
        if (i->imm & 1u) R[i->b] = nb;
        break;
      }
      case OP_VMOV_SR: FPU(); S.u[i->a] = R[i->c]; break;
      case OP_VMOV_RS: FPU(); R[i->a] = S.u[i->c]; break;
      case OP_VMOV2: FPU(); if (i->imm) { R[i->a] = S.u[i->c]; R[i->b] = S.u[i->c + 1]; } else { S.u[i->c] = R[i->a]; S.u[i->c + 1] = R[i->b]; } break;
      case OP_VMOV_DX: FPU(); S.u[i->a] = i->imm; break;
      case OP_VMRS: FPU(); if (i->a == 15) { uint32_t f = G.fpscr >> 28; nz = f & 4u ? 0 : f & 8u ? 0x80000000u : 1u; cf = (f >> 1) & 1u; vf = f & 1u; } else R[i->a] = G.fpscr; break;
      case OP_VMSR: FPU(); G.fpscr = R[i->a] & 0xF7C0009Fu; break;
      case OP_VFP: FPU(); vfp(i); break;
      default: __builtin_unreachable();
    }
    continue;
  salto_x:                                                   /* salto con indirizzo da un registro: bit 0 = Thumb, 0xF… = ritorno da un'eccezione */
    if (u >= 0xF0000000u && G.ipsr) { SPILL(); eccezione_esci(u); RELOAD(); if (G.fault) { G.fault = 0; } GOTO(R[15]); continue; }
    if (!(u & 1u)) { SPILL(); R[15] = u; emit("X Salto a 0x%08x (@%08x@): non è l'indirizzo di una funzione Thumb (puntatore a funzione sbagliato o stack rovinato).", (unsigned)u, (unsigned)pc_di(i)); usage_fault(1u << 17, "salto a un indirizzo non valido"); goto errore; }
    u &= ~1u;
    if (u < 0x08000000u || (u - FLASH0 >= FLASH_SZ && u - RAM0 >= ram_sz)) if (u >= FLASH_SZ) { SPILL(); R[15] = u; emit("X Il programma salta a 0x%08x (@%08x@), dove non c'è codice.", (unsigned)u, (unsigned)pc_di(i)); usage_fault(1u << 0, "salto fuori dalla memoria"); goto errore; }
  salto:
    if (u <= pc_di(i) && --loop_cnt <= 0) { SPILL(); loop_check(u); left = G.left; }
    GOTO(u);
  }
  SPILL();
  R[15] = pc_di(ip);
  return;
errore:                                                       /* fault: il gestore ha già messo R[15] */
  G.fault = 0;
}
