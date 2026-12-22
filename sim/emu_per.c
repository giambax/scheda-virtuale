/*
 * emu_per.c — le periferiche dello STM32F401 a livello di registri, per il modo «.elf» (21/12/2026). Incluso da emu.c.
 *
 * I registri stanno nella stessa zona della memoria lineare usata dalla modalità .c (GPIOA->ODR ecc. sono quelli),
 * così dispositivi e livelli dei pin sono lo stesso codice. Qui c'è l'effetto di leggere e scrivere ogni registro
 * (manuale RM0368) e il tempo di ogni operazione, in cicli di HCLK (agenda ev[]: vedi emu.c).
 */
#define PER(a) (*(volatile uint32_t *)hp(a))
static void uart_spingi(int i);
static void spi_spingi(int i);
static void i2c_spingi(int i);
static void adc_trigger(int ext);

/* ---- DMA ---- */
enum { RQ_ADC, RQ_I2C1_RX, RQ_I2C1_TX, RQ_I2C2_RX, RQ_I2C2_TX, RQ_I2C3_RX, RQ_I2C3_TX,
       RQ_SPI1_RX, RQ_SPI1_TX, RQ_SPI2_RX, RQ_SPI2_TX, RQ_SPI3_RX, RQ_SPI3_TX, RQ_SPI4_RX, RQ_SPI4_TX,
       RQ_U1_RX, RQ_U1_TX, RQ_U2_RX, RQ_U2_TX, RQ_U6_RX, RQ_U6_TX, RQ_TIM };   /* RQ_TIM + timer·8 + (0–3 canale, 4 update, 5 trigger) */
#define TQ(t, k) (RQ_TIM + (t) * 8 + (k))
/* {controller, stream, canale, richiesta} — tabelle 28 e 29 del manuale (controllate con i dati di CubeMX) */
static const uint8_t dma_tab[][4] = {
  {0,0,0,RQ_SPI3_RX},{0,0,1,RQ_I2C1_RX},{0,0,2,TQ(3,0)},{0,0,6,TQ(4,2)},{0,0,6,TQ(4,4)},
  {0,1,1,RQ_I2C3_RX},{0,1,3,TQ(1,2)},{0,1,3,TQ(1,4)},{0,1,6,TQ(4,3)},{0,1,6,TQ(4,5)},
  {0,2,0,RQ_SPI3_RX},{0,2,3,RQ_I2C3_RX},{0,2,5,TQ(2,3)},{0,2,5,TQ(2,4)},{0,2,6,TQ(4,0)},{0,2,7,RQ_I2C2_RX},
  {0,3,0,RQ_SPI2_RX},{0,3,2,TQ(3,1)},{0,3,6,TQ(4,3)},{0,3,6,TQ(4,5)},{0,3,7,RQ_I2C2_RX},
  {0,4,0,RQ_SPI2_TX},{0,4,3,RQ_I2C3_TX},{0,4,5,TQ(2,0)},{0,4,5,TQ(2,5)},{0,4,6,TQ(4,1)},
  {0,5,0,RQ_SPI3_TX},{0,5,1,RQ_I2C1_RX},{0,5,3,TQ(1,0)},{0,5,4,RQ_U2_RX},{0,5,5,TQ(2,1)},{0,5,6,RQ_I2C3_TX},
  {0,6,1,RQ_I2C1_TX},{0,6,2,TQ(3,4)},{0,6,3,TQ(1,1)},{0,6,3,TQ(1,3)},{0,6,4,RQ_U2_TX},{0,6,6,TQ(4,4)},
  {0,7,0,RQ_SPI3_TX},{0,7,1,RQ_I2C1_TX},{0,7,2,TQ(3,2)},{0,7,3,TQ(1,4)},{0,7,3,TQ(1,3)},{0,7,5,TQ(2,2)},{0,7,7,RQ_I2C2_TX},
  {1,0,0,RQ_ADC},{1,0,3,RQ_SPI1_RX},{1,0,4,RQ_SPI4_RX},{1,0,6,TQ(0,5)},
  {1,1,4,RQ_SPI4_TX},{1,1,5,RQ_U6_RX},{1,1,6,TQ(0,0)},
  {1,2,3,RQ_SPI1_RX},{1,2,4,RQ_U1_RX},{1,2,5,RQ_U6_RX},{1,2,6,TQ(0,1)},
  {1,3,3,RQ_SPI1_TX},{1,3,5,RQ_SPI4_RX},{1,3,6,TQ(0,0)},
  {1,4,0,RQ_ADC},{1,4,5,RQ_SPI4_TX},{1,4,6,TQ(0,3)},{1,4,6,TQ(0,5)},
  {1,5,3,RQ_SPI1_TX},{1,5,4,RQ_U1_RX},{1,5,6,TQ(0,4)},
  {1,6,0,TQ(0,0)},{1,6,0,TQ(0,1)},{1,6,0,TQ(0,2)},{1,6,5,RQ_U6_TX},{1,6,6,TQ(0,2)},
  {1,7,4,RQ_U1_TX},{1,7,5,RQ_U6_TX},
};
static DMA_TypeDef *const dmac[2] = {DMA1, DMA2};
#define DST(d, s) ((DMA_Stream_TypeDef *)((uintptr_t)dmac[d] + 0x10u + 0x18u * (uint32_t)(s)))
static const uint8_t dma_irqn[2][8] = {{11, 12, 13, 14, 15, 16, 17, 47}, {56, 57, 58, 59, 60, 68, 69, 70}};
static const uint8_t dma_sh[4] = {0, 6, 16, 22};
static struct { uint32_t n0, par, mem; uint8_t fifo[16]; int nf; } dst[2][8];

static void dma_irq_calc(int d, int s)
{
  uint32_t f = ((&dmac[d]->LISR)[s >> 2] >> dma_sh[s & 3]) & 0x3Du, cr = DST(d, s)->CR, a = 0;
  if ((f & 0x20u) && (cr & DMA_SxCR_TCIE)) a = 1;
  if ((f & 0x10u) && (cr & DMA_SxCR_HTIE)) a = 1;
  if ((f & 0x08u) && (cr & DMA_SxCR_TEIE)) a = 1;
  if ((f & 0x04u) && (cr & DMA_SxCR_DMEIE)) a = 1;
  if ((f & 0x01u) && (DST(d, s)->FCR & DMA_SxFCR_FEIE)) a = 1;
  irq_line(dma_irqn[d][s], 1, (int)a);
}
static void dma_flag(int d, int s, uint32_t f) { (&dmac[d]->LISR)[s >> 2] |= f << dma_sh[s & 3]; dma_irq_calc(d, s); }
static int dma_err;
static uint32_t dma_rd(uint32_t a, int n) { G.in_dma = 1; uint32_t v = rd_slow(a, n); if (G.in_dma > 1) dma_err = 1; G.in_dma = 0; return n == 4 ? v : v & ((1u << (8 * n)) - 1u); }
static void dma_wr(uint32_t a, uint32_t v, int n) { G.in_dma = 1; wr_slow(a, v, n); if (G.in_dma > 1) dma_err = 1; G.in_dma = 0; }

/* un trasferimento (un dato della periferica). 1 = c'è ancora da fare */
static int dma_uno(int d, int s)
{
  DMA_Stream_TypeDef *st = DST(d, s);
  uint32_t cr = st->CR, dir = (cr >> 6) & 3u, ps = 1u << ((cr >> 11) & 3u), ms = 1u << ((cr >> 13) & 3u);
  if (ps == 8) ps = 4;
  if (ms == 8 || !(st->FCR & DMA_SxFCR_DMDIS)) ms = ps;             /* modo diretto: la memoria usa la misura della periferica */
  uint8_t *f = dst[d][s].fifo; int *nf = &dst[d][s].nf;
  uint32_t pinc = cr & DMA_SxCR_PINC ? ((cr & DMA_SxCR_PINCOS) ? 4u : ps) : 0, minc = cr & DMA_SxCR_MINC ? ms : 0;
  dma_err = 0;
  probe_side = 1;
  if (dir == 1) {                                                     /* memoria → periferica */
    while (*nf < (int)ps) { uint32_t v = dma_rd(dst[d][s].mem, (int)ms); memcpy(f + *nf, &v, ms); *nf += (int)ms; dst[d][s].mem += minc; }
    uint32_t v = 0; memcpy(&v, f, ps); *nf -= (int)ps; memmove(f, f + ps, (size_t)*nf);
    st->NDTR--;                                                       /* prima della scrittura: la periferica può chiedere subito il dato dopo */
    uint32_t p = dst[d][s].par; dst[d][s].par += pinc;
    dma_wr(p, v, (int)ps);
  } else {
    uint32_t v = dma_rd(dst[d][s].par, (int)ps); memcpy(f + *nf, &v, ps); *nf += (int)ps; dst[d][s].par += pinc;
    st->NDTR--;
    while (*nf >= (int)ms || (*nf && !st->NDTR)) { v = 0; uint32_t k = *nf < (int)ms ? (uint32_t)*nf : ms; memcpy(&v, f, k); *nf -= (int)k; memmove(f, f + k, (size_t)*nf); dma_wr(dst[d][s].mem, v, (int)ms); dst[d][s].mem += minc; }
  }
  if (dma_err) {
    emit("X DMA%d Stream%d: indirizzo non valido (periferica 0x%08x, memoria 0x%08x): il trasferimento si ferma con l'errore TEIF.", d + 1, s, (unsigned)st->PAR, (unsigned)st->M0AR);
    st->CR &= ~DMA_SxCR_EN; dma_flag(d, s, 0x08u); return 0;
  }
  uint32_t n = st->NDTR & 0xFFFFu;
  if (n == dst[d][s].n0 / 2u && dst[d][s].n0 > 1) dma_flag(d, s, 0x10u);
  if (n) return 1;
  if ((st->CR & (DMA_SxCR_CIRC | DMA_SxCR_DBM)) && dir != 2) {
    if (st->CR & DMA_SxCR_DBM) st->CR ^= DMA_SxCR_CT;
    st->NDTR = dst[d][s].n0; dst[d][s].par = st->PAR; dst[d][s].mem = (st->CR & DMA_SxCR_DBM) && (st->CR & DMA_SxCR_CT) ? st->M1AR : st->M0AR;
    dma_flag(d, s, 0x20u); return 1;
  }
  st->CR &= ~DMA_SxCR_EN;
  dma_flag(d, s, 0x20u);
  return 0;
}
/* la periferica chiede un dato: 0 = nessuno stream lo serve, 1 = fatto, 2 = fatto e lo stream si è fermato */
static int dma_req(int rq)
{
  for (size_t i = 0; i < sizeof dma_tab / sizeof dma_tab[0]; i++) {
    if (dma_tab[i][3] != rq) continue;
    int d = dma_tab[i][0], s = dma_tab[i][1]; uint32_t cr = DST(d, s)->CR;
    if (!(cr & DMA_SxCR_EN) || ((cr >> 25) & 7u) != dma_tab[i][2] || ((cr >> 6) & 3u) == 2u) continue;
    return dma_uno(d, s) ? 1 : 2;
  }
  return 0;
}
static void dma_parti(int d, int s)
{
  DMA_Stream_TypeDef *st = DST(d, s);
  if (!(st->NDTR & 0xFFFFu)) { st->CR &= ~DMA_SxCR_EN; return; }
  dst[d][s].n0 = st->NDTR & 0xFFFFu; dst[d][s].par = st->PAR; dst[d][s].nf = 0;
  dst[d][s].mem = (st->CR & DMA_SxCR_DBM) && (st->CR & DMA_SxCR_CT) ? st->M1AR : st->M0AR;
  if (((st->CR >> 6) & 3u) == 2u) {
    if (!d) { WARN_ONCE(110, "DMA1 non può fare trasferimenti memoria-memoria: sullo STM32F4 li fa solo il DMA2."); st->CR &= ~DMA_SxCR_EN; dma_flag(d, s, 0x08u); return; }
    ev_set(EV_DMA + s, now() + 8u + 4ull * dst[d][s].n0); return;
  }
  uint32_t ch = (st->CR >> 25) & 7u; int ok = 0;
  for (size_t i = 0; i < sizeof dma_tab / sizeof dma_tab[0]; i++) ok |= dma_tab[i][0] == d && dma_tab[i][1] == s && dma_tab[i][2] == ch;
  if (!ok) WARN_ONCE(111, "DMA%d Stream%d: al canale %u non è collegata nessuna periferica che l'emulatore conosce, il trasferimento non parte.", d + 1, s, (unsigned)ch);
  for (int i = 0; i < 3; i++) { uart_spingi(i); i2c_spingi(i); }
  for (int i = 0; i < 4; i++) spi_spingi(i);
}
static void dma_w(int d, uint32_t o, uint32_t v)
{
  if (o < 0x08) return;
  if (o < 0x10) {                                                     /* LIFCR, HIFCR */
    int h = (int)((o - 8u) >> 2); (&dmac[d]->LISR)[h] &= ~v;
    for (int s = 0; s < 4; s++) dma_irq_calc(d, h * 4 + s);
    return;
  }
  int s = (int)((o - 0x10u) / 0x18u); uint32_t r = (o - 0x10u) % 0x18u;
  if (s > 7) return;
  DMA_Stream_TypeDef *st = DST(d, s);
  int en = st->CR & DMA_SxCR_EN;
  if (r == 0) {
    if (en && (v & DMA_SxCR_EN)) { st->CR = (st->CR & ~0x1Eu) | (v & 0x1Eu); dma_irq_calc(d, s); return; }   /* acceso: si cambiano solo gli interrupt */
    st->CR = v & 0x0FEFFFFFu;
    if (!en && (v & DMA_SxCR_EN)) dma_parti(d, s);
    else if (en) { ev[EV_DMA + s] = d ? MAI : ev[EV_DMA + s]; dma_flag(d, s, 0x20u); }                        /* spento a metà: TCIF, come dice il manuale */
    dma_irq_calc(d, s);
  } else if (r == 4) { if (!en) st->NDTR = v & 0xFFFFu; }
  else if (r == 0x14) st->FCR = (st->FCR & 0x38u) | (v & 0x87u);
  else if (!en || r == 0x0C || r == 0x10) (&st->CR)[r >> 2] = v;
}

/* ---- timer ---- */
static struct { uint64_t c0; uint32_t tick, psc, arr, ccr[4], rep, pol, trg, icp[4], xpsc; int on; } et[8];
static void tim_trgo(int i);
static void tim_agenda(int i);
static int tim_ncc(int i) { return i <= 4 ? 4 : i == 5 ? 2 : 1; }
static uint32_t tim_cms(int i) { return (tims[i].t->CR1 >> 5) & 3u; }
static void tim_irq(int i)
{
  TIM_TypeDef *t = tims[i].t; uint32_t a = t->SR & t->DIER;
  if (i == 0) {
    irq_line(25, 1, (a & 1u) != 0); irq_line(27, 1, (a & 0x1Eu) != 0); irq_line(26, 1, (a & 0x60u) != 0); irq_line(24, 1, (a & 0x80u) != 0);
  } else irq_line(tims[i].irq_up, i > 4 ? 2 : 1, (a & 0x5Fu) != 0);
}
static void tim_setflag(simtim_t *s, uint32_t f) { s->t->SR |= f; tim_irq((int)(s - tims)); }
/* posizione nel periodo: 0 = appena dopo l'evento di aggiornamento (su, giù o su-e-giù) */
static void tim_pos(int i, uint32_t *P, uint32_t *pos)
{
  TIM_TypeDef *t = tims[i].t; uint32_t arr = et[i].arr, c = t->CNT;
  if (tim_cms(i)) { *P = arr * 2u; *pos = t->CR1 & TIM_CR1_DIR ? 2u * arr - c : c; if (*pos >= *P) *pos = 0; }
  else { *P = arr + 1u; *pos = t->CR1 & TIM_CR1_DIR ? arr - c : c; }
}
static void tim_metti(int i, uint32_t pos)
{
  TIM_TypeDef *t = tims[i].t; uint32_t arr = et[i].arr;
  if (tim_cms(i)) { if (pos < arr) { t->CR1 &= ~TIM_CR1_DIR; t->CNT = pos; } else { t->CR1 |= TIM_CR1_DIR; t->CNT = 2u * arr - pos; } }
  else t->CNT = t->CR1 & TIM_CR1_DIR ? arr - pos : pos;
}
/* le (al massimo 2) posizioni in cui succede l'evento k: 0–3 confronto, 4 aggiornamento */
static int tim_bersagli(int i, int k, uint32_t *b)
{
  uint32_t arr = et[i].arr, cms = tim_cms(i);
  if (k == 4) { b[0] = 0; if (cms) { b[1] = arr; return 2; } return 1; }
  uint32_t c = et[i].ccr[k];
  if (c > arr || tim_ocm(&tims[i], k) == 99) return 0;
  if (!cms) { b[0] = tims[i].t->CR1 & TIM_CR1_DIR ? arr - c : c; return 1; }
  int n = 0; uint32_t giu = (2u * arr - c) % (2u * arr);
  if (cms & 2u) b[n++] = c;
  if ((cms & 1u) && !(n && giu == c)) b[n++] = giu;
  return n;
}
static uint32_t tim_dist(int i, int k)                                /* conteggi fino al prossimo evento k (0 = mai) */
{
  uint32_t P, pos, b[2], m = 0; tim_pos(i, &P, &pos);
  if (!P) return 0;
  if (pos >= P) return k == 4 ? (tims[i].bits32 ? 0xFFFFFFFFu : 0x10000u) - tims[i].t->CNT : 0;
  int n = tim_bersagli(i, k, b);
  for (int j = 0; j < n; j++) { uint32_t d = b[j] > pos ? b[j] - pos : b[j] + P - pos; if (!m || d < m) m = d; }
  return m;
}
static void tim_ombre(int i)                                          /* i valori scritti in PSC, ARR e CCRx entrano in funzione */
{
  TIM_TypeDef *t = tims[i].t;
  et[i].psc = t->PSC & 0xFFFFu; et[i].arr = tim_arr(&tims[i]);
  for (int c = 0; c < 4; c++) et[i].ccr[c] = (&t->CCR1)[c];
}
static void tim_tick(int i) { uint32_t f = tims[i].apb2 ? clk_tim2() : clk_tim1(), h = clk_hclk(); et[i].tick = (f ? h / f : 1u) * (et[i].psc + 1u); if (!et[i].tick) et[i].tick = 1; }
static void tim_uev(int i)
{
  TIM_TypeDef *t = tims[i].t;
  if (t->CR1 & TIM_CR1_UDIS) return;
  if (i == 0 && et[i].rep) { et[i].rep--; return; }
  et[i].rep = i == 0 ? t->RCR & 0xFFu : 0;
  tim_ombre(i); tim_tick(i);
  tim_setflag(&tims[i], TIM_SR_UIF);
  if (t->DIER & TIM_DIER_UDE) dma_req(TQ(i, 4));
  if (((t->CR2 >> 4) & 7u) == 2u) tim_trgo(i);
  if (t->CR1 & TIM_CR1_OPM) { t->CR1 &= ~TIM_CR1_CEN; et[i].on = 0; }
}
static void tim_match(int i, int c)
{
  TIM_TypeDef *t = tims[i].t; uint32_t m = tim_ocm(&tims[i], c);
  if (m == 99) return;
  if (m == 1) tims[i].ocref[c] = 1; else if (m == 2) tims[i].ocref[c] = 0; else if (m == 3) tims[i].ocref[c] ^= 1;
  if (c < tim_ncc(i)) tim_setflag(&tims[i], TIM_SR_CC1IF << c);
  if (t->DIER & (TIM_DIER_CC1DE << c)) dma_req(TQ(i, c));
  uint32_t mms = (t->CR2 >> 4) & 7u;
  if ((mms == 3 && c == 0) || (mms >= 4 && (int)mms - 4 == c)) tim_trgo(i);
  static const uint8_t ext[5][4] = {{0, 1, 2, 99}, {99, 3, 4, 5}, {7, 99, 99, 99}, {99, 99, 99, 9}, {10, 11, 12, 99}};
  if (i < 5 && ext[i][c] != 99 && (et[i].trg & (1u << c))) adc_trigger(ext[i][c]);
}
static void tim_sync(int i)
{
  if (!et[i].on) return;
  for (int guardia = 0; guardia < 200000 && et[i].on; guardia++) {
    uint64_t n = (now() - et[i].c0) / et[i].tick;
    if (!n) return;
    TIM_TypeDef *t = tims[i].t; uint32_t P, pos; tim_pos(i, &P, &pos);
    if (et[i].arr == 0) { et[i].c0 += n * et[i].tick; return; }        /* ARR = 0: il contatore sta fermo */
    int ombre = et[i].psc != (t->PSC & 0xFFFFu) || et[i].arr != tim_arr(&tims[i]);
    for (int c = 0; c < tim_ncc(i); c++) ombre |= et[i].ccr[c] != (&t->CCR1)[c];
    if (pos < P && n >= 3ull * P && !ombre && !(t->CR1 & (TIM_CR1_OPM | TIM_CR1_UDIS)) && !et[i].trg && !(t->DIER & 0x5F00u) && !(i == 0 && (t->RCR & 0xFFu))) {
      uint64_t k = n / P - 1u; uint32_t b[2], f = TIM_SR_UIF;         /* tanti periodi interi tutti uguali: in un colpo */
      for (int c = 0; c < tim_ncc(i); c++) {
        int nb = tim_bersagli(i, c, b); if (!nb) continue;
        f |= TIM_SR_CC1IF << c; uint32_t m = tim_ocm(&tims[i], c);
        if (m == 1) tims[i].ocref[c] = 1; else if (m == 2) tims[i].ocref[c] = 0; else if (m == 3 && ((k * (uint64_t)nb) & 1u)) tims[i].ocref[c] ^= 1;
      }
      et[i].c0 += k * P * et[i].tick; tim_setflag(&tims[i], f); continue;
    }
    uint32_t d[5], m = 0;
    for (int k = 0; k < 5; k++) { d[k] = k < 4 && k >= tim_ncc(i) ? 0 : tim_dist(i, k); if (d[k] && (!m || d[k] < m)) m = d[k]; }
    if (!m || n < m) { et[i].c0 += n * et[i].tick; if (pos < P) tim_metti(i, (uint32_t)((pos + n) % P)); else t->CNT += (uint32_t)n; return; }
    et[i].c0 += (uint64_t)m * et[i].tick;
    if (pos >= P) { t->CNT = 0; continue; }                            /* ARR abbassato sotto CNT: gira al massimo, senza aggiornamento */
    tim_metti(i, (pos + m) % P);
    for (int k = 0; k < 4; k++) if (d[k] == m) tim_match(i, k);
    if (d[4] == m) tim_uev(i);
  }
}
static void tim_agenda(int i)
{
  TIM_TypeDef *t = tims[i].t; uint32_t v = t->DIER, vuole = 0;
  if (!et[i].on) { ev[EV_TIM + i] = MAI; return; }
  for (int k = 0; k < 5; k++) {
    uint32_t b = k == 4 ? 1u : 2u << k;
    if (((v & b) || (et[i].pol & b)) && !(t->SR & b)) vuole |= 1u << k;
    if (v & (b << 8)) vuole |= 1u << k;
  }
  if ((et[i].pol & 1u) && (t->CR1 & TIM_CR1_OPM)) vuole |= 16u;
  vuole |= et[i].trg;
  if (vuole) vuole |= 16u;
  uint32_t m = 0;
  for (int k = 0; k < 5; k++) if (vuole & (1u << k)) { uint32_t d = k < 4 && k >= tim_ncc(i) ? 0 : tim_dist(i, k); if (d && (!m || d < m)) m = d; }
  if (m && et[i].arr) ev_set(EV_TIM + i, et[i].c0 + (uint64_t)m * et[i].tick); else ev[EV_TIM + i] = MAI;
}
static int tim_sms(int i) { return (int)(tims[i].t->SMCR & 7u); }
static void tim_onoff(int i)                                           /* conta con il clock interno? */
{
  TIM_TypeDef *t = tims[i].t; int sms = tim_sms(i), prima = et[i].on;
  et[i].on = (t->CR1 & TIM_CR1_CEN) && !(sms >= 1 && sms <= 3) && sms != 7;
  if (et[i].on && !prima) et[i].c0 = now();
  if (!prima && et[i].on && ((t->CR2 >> 4) & 7u) == 1u) tim_trgo(i);
  tim_tick(i);
  if ((t->SMCR & TIM_SMCR_ECE) || (sms == 5)) WARN_ONCE(112, "%s: clock esterno su ETR e modo «gated» non sono emulati: il timer conta come se non ci fossero.", tims[i].name);
}
static int tim_itr(int i)                                              /* timer collegato al trigger scelto in SMCR.TS, -1 nessuno */
{
  static const int8_t m[8][4] = {{4, 1, 2, 3}, {0, -1, 2, 3}, {0, 1, 4, 3}, {0, 1, 2, -1}, {1, 2, 3, -1}, {1, 2, 6, 7}, {-1, -1, -1, -1}, {-1, -1, -1, -1}};
  uint32_t ts = (tims[i].t->SMCR >> 4) & 7u; return ts < 4 ? m[i][ts] : -1;
}
static void tim_trg_calc(void)                                          /* quali eventi di ogni timer servono a un altro timer o all'ADC */
{
  uint32_t e = (ADC1->CR2 >> 28) & 3u, x = (ADC1->CR2 >> 24) & 15u;
  static const uint8_t cc[16][2] = {{0, 1}, {0, 2}, {0, 4}, {1, 2}, {1, 4}, {1, 8}, {1, 0}, {2, 1}, {2, 0}, {3, 8}, {4, 1}, {4, 2}, {4, 4}, {9, 0}, {9, 0}, {9, 0}};
  for (int i = 0; i < 8; i++) {
    uint32_t mms = (tims[i].t->CR2 >> 4) & 7u, m = mms == 2 ? 16u : mms == 3 ? 1u : mms >= 4 ? 1u << (mms - 4) : 0, n = 0;
    for (int j = 0; j < 8; j++) if (tim_sms(j) >= 4 && tim_itr(j) == i) n |= m;
    if (e && cc[x][0] == i) n |= cc[x][1] ? cc[x][1] : m;
    if (n != et[i].trg) { tim_sync(i); et[i].trg = n; tim_agenda(i); }
  }
}
static void tim_azzera(int i, int uif)
{
  TIM_TypeDef *t = tims[i].t;
  tim_ombre(i); tim_tick(i);
  t->CNT = !tim_cms(i) && (t->CR1 & TIM_CR1_DIR) ? et[i].arr : 0;
  if (tim_cms(i)) t->CR1 &= ~TIM_CR1_DIR;
  et[i].c0 = now(); et[i].rep = i == 0 ? t->RCR & 0xFFu : 0; et[i].xpsc = 0;
  if (uif && !(t->CR1 & TIM_CR1_UDIS)) { tim_setflag(&tims[i], TIM_SR_UIF); if (t->DIER & TIM_DIER_UDE) dma_req(TQ(i, 4)); }
  uint32_t mms = (t->CR2 >> 4) & 7u; if (mms == 0 || mms == 2) tim_trgo(i);
}
static void tim_innesco(int j)                                          /* arriva il trigger del modo slave */
{
  TIM_TypeDef *t = tims[j].t; int sms = tim_sms(j);
  tim_sync(j);
  tim_setflag(&tims[j], TIM_SR_TIF);
  if (t->DIER & TIM_DIER_TDE) dma_req(TQ(j, 5));
  if (sms == 4) tim_azzera(j, !(t->CR1 & TIM_CR1_URS));
  else if (sms == 6) { t->CR1 |= TIM_CR1_CEN; tim_onoff(j); }
  else if (sms == 7 && (t->CR1 & TIM_CR1_CEN)) {                        /* clock esterno: un impulso */
    if (et[j].xpsc++ >= et[j].psc) {
      et[j].xpsc = 0;
      uint32_t P, pos, d[5]; tim_pos(j, &P, &pos);
      if (P && pos < P) { for (int k = 0; k < 5; k++) d[k] = tim_dist(j, k); tim_metti(j, (pos + 1u) % P); for (int k = 0; k < 4; k++) if (d[k] == 1) tim_match(j, k); if (d[4] == 1) tim_uev(j); }
    }
  }
  tim_agenda(j);
}
static void tim_trgo(int i)
{
  for (int j = 0; j < 8; j++) if (j != i && tim_sms(j) >= 4 && tim_itr(j) == i) tim_innesco(j);
  if (i == 1) adc_trigger(6); else if (i == 2) adc_trigger(8);
}
/* fronte sul pin TI(ch+1): input capture e trigger */
static void tim_fronte(int i, int ti, int v)
{
  TIM_TypeDef *t = tims[i].t;
  tim_sync(i);
  for (int c = 0; c < tim_ncc(i); c++) {
    uint32_t ccs = ((c < 2 ? t->CCMR1 : t->CCMR2) >> ((c & 1) * 8)) & 0xFFu, e = (t->CCER >> (4 * c)) & 15u, pol = e & 0xAu;
    if (!((ccs & 3u) == 1u && c == ti) && !((ccs & 3u) == 2u && (c ^ 1) == ti)) continue;
    if (!(e & 1u) || !(pol == 0xAu || (pol == 0 && v) || (pol == 2u && !v))) continue;
    if (tim_sms(i) >= 1 && tim_sms(i) <= 3) continue;                  /* encoder: ci pensa enc_capture */
    if (++et[i].icp[c] < (1u << ((ccs >> 2) & 3u))) continue;
    et[i].icp[c] = 0;
    (&t->CCR1)[c] = t->CNT;
    tim_setflag(&tims[i], (TIM_SR_CC1IF << c) | (t->SR & (TIM_SR_CC1IF << c) ? TIM_SR_CC1OF << c : 0));
    if (t->DIER & (TIM_DIER_CC1DE << c)) dma_req(TQ(i, c));
  }
  uint32_t ts = (t->SMCR >> 4) & 7u, pol = ti < 2 ? (t->CCER >> (4 * ti)) & 0xAu : 0;
  int fr = pol == 0xAu || (pol == 0 && v) || (pol == 2u && !v);
  if (tim_sms(i) >= 4 && ((ts == 4 && ti == 0) || (ts == 5 && ti == 0 && fr) || (ts == 6 && ti == 1 && fr))) tim_innesco(i);
  tim_agenda(i);
}
static uint32_t tim_r(int i, uint32_t o)
{
  TIM_TypeDef *t = tims[i].t;
  tim_sync(i);
  if (o == 0x24) probe_side = 1;
  else if (o == 0x10 || o == 0x00) { et[i].pol = 0x1Fu; tim_agenda(i); }
  else if (o >= 0x34 && o <= 0x40) { uint32_t c = (o - 0x34u) >> 2; if (tim_ocm(&tims[i], (int)c) == 99 && (t->SR & (TIM_SR_CC1IF << c))) { t->SR &= ~(TIM_SR_CC1IF << c); tim_irq(i); probe_side = 1; } }
  else if (o == 0x4C) WARN_ONCE(113, "%s: il DMA a raffica dei timer (registro DMAR) non è emulato.", tims[i].name);
  return (&t->CR1)[o >> 2];
}
static void tim_w(int i, uint32_t o, uint32_t v)
{
  TIM_TypeDef *t = tims[i].t; uint32_t m = tims[i].bits32 ? 0xFFFFFFFFu : 0xFFFFu;
  tim_sync(i);
  switch (o) {
    case 0x00: t->CR1 = (v & 0x3EFu) | (tim_cms(i) && ((v >> 5) & 3u) ? t->CR1 & TIM_CR1_DIR : v & TIM_CR1_DIR); if (!(v & TIM_CR1_ARPE)) et[i].arr = tim_arr(&tims[i]); tim_onoff(i); break;
    case 0x04: t->CR2 = v; tim_trg_calc(); break;
    case 0x08: t->SMCR = v & 0xFFFFu; tim_onoff(i); tim_trg_calc(); break;
    case 0x0C: t->DIER = v & 0x7FFFu; tim_irq(i); break;
    case 0x10: t->SR &= v; et[i].pol = 0; tim_irq(i); break;
    case 0x14:
      if (v & 1u) tim_azzera(i, !(t->CR1 & TIM_CR1_URS));
      for (int c = 0; c < 4; c++) if (v & (2u << c)) { if (tim_ocm(&tims[i], c) == 99) (&t->CCR1)[c] = t->CNT; tim_setflag(&tims[i], 2u << c); if (t->DIER & (0x200u << c)) dma_req(TQ(i, c)); }
      if (v & 0x40u) tim_setflag(&tims[i], TIM_SR_TIF);
      if (v & 0x20u) tim_setflag(&tims[i], TIM_SR_COMIF);
      break;
    case 0x18: case 0x1C:
      (&t->CR1)[o >> 2] = v;
      for (int c = 0; c < 4; c++) { uint32_t cm = ((c < 2 ? t->CCMR1 : t->CCMR2) >> ((c & 1) * 8)) & 0xFFu; if (!(cm & 8u)) et[i].ccr[c] = (&t->CCR1)[c]; if (!(cm & 3u)) { if ((cm >> 4 & 7u) == 4u) tims[i].ocref[c] = 0; if ((cm >> 4 & 7u) == 5u) tims[i].ocref[c] = 1; } }
      break;
    case 0x20: t->CCER = v & 0xFFFFu; break;
    case 0x24: t->CNT = v & m; et[i].c0 = now(); break;
    case 0x28: t->PSC = v & 0xFFFFu; break;
    case 0x2C: t->ARR = v & m; if (!(t->CR1 & TIM_CR1_ARPE)) et[i].arr = v & m; break;
    case 0x30: t->RCR = v & 0xFFu; break;
    case 0x34: case 0x38: case 0x3C: case 0x40: {
      int c = (int)(o - 0x34u) >> 2; if (tim_ocm(&tims[i], c) == 99) break;
      (&t->CCR1)[c] = v & m;
      if (!((c < 2 ? t->CCMR1 : t->CCMR2) >> ((c & 1) * 8) & 8u)) et[i].ccr[c] = v & m;
      break;
    }
    case 0x4C: WARN_ONCE(113, "%s: il DMA a raffica dei timer (registro DMAR) non è emulato.", tims[i].name); break;
    default: if (o <= 0x50) (&t->CR1)[o >> 2] = v;
  }
  tim_agenda(i);
}
static void tim_sync_all(void) { for (int i = 0; i < 8; i++) tim_sync(i); }
static void tim_reset(int i) { memset(&et[i], 0, sizeof et[i]); memset((void *)tims[i].t, 0, 0x54); tims[i].t->ARR = et[i].arr = tims[i].bits32 ? 0xFFFFFFFFu : 0xFFFFu; et[i].tick = 1; ev[EV_TIM + i] = MAI; tim_irq(i); }

/* ---- USART 1, 2, 6 ---- */
static USART_TypeDef *const uu[3] = {USART1, USART2, USART6};
static const uint8_t uu_num[3] = {1, 2, 6}, uu_irq[3] = {37, 38, 71};
static struct { uint8_t f[4096]; uint32_t fh, ft; int tx, dr, dr_pieno, letto, baud, rx_on; } us[3];
static void uart_irq(int i)
{
  uint32_t s = uu[i]->SR, c = uu[i]->CR1, a = 0;
  a |= (s & USART_SR_TXE) && (c & USART_CR1_TXEIE); a |= (s & USART_SR_TC) && (c & USART_CR1_TCIE);
  a |= (s & (USART_SR_RXNE | USART_SR_ORE)) && (c & USART_CR1_RXNEIE); a |= (s & USART_SR_IDLE) && (c & USART_CR1_IDLEIE);
  a |= (s & USART_SR_ORE) && (uu[i]->CR3 & USART_CR3_EIE);
  irq_line(uu_irq[i], 1, a != 0);
}
static uint64_t uart_bit(int i)                                       /* cicli di HCLK per bit */
{
  uint32_t b = uu[i]->BRR & 0xFFFFu, p = i == 1 ? clk_pclk1() : clk_pclk2();
  if (uu[i]->CR1 & USART_CR1_OVER8) b = (b >> 4) * 8u + (b & 7u);
  if (!b) b = 16; return (uint64_t)b * (clk_hclk() / (p ? p : 1u));
}
static uint64_t uart_byte(int i) { return uart_bit(i) * (10u + ((uu[i]->CR1 >> 12) & 1u) + (((uu[i]->CR2 >> 12) & 3u) == 2u)); }
static int uart_pin(int i, int rx)
{
  static const uint8_t m[][5] = {{0,0,0,9,7},{0,0,1,6,7},{0,0,0,15,7},{0,1,0,10,7},{0,1,1,7,7},{0,1,1,3,7},{1,0,0,2,7},{1,0,3,5,7},{1,1,0,3,7},{1,1,3,6,7},{2,0,2,6,8},{2,0,0,11,8},{2,1,2,7,8},{2,1,0,12,8}};
  return bus_pin(m, sizeof m / sizeof m[0], i, rx);
}
static void uart_baud(int i)                                          /* velocità verso la pagina (il monitor seriale controlla che sia uguale) */
{
  static const int std[] = {1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000};
  if (!(uu[i]->CR1 & USART_CR1_UE) || !uu[i]->BRR) return;
  double b = (double)clk_hclk() / (double)uart_bit(i); int r = (int)(b + 0.5);
  for (size_t k = 0; k < sizeof std / sizeof std[0]; k++) if (fabs(b / std[k] - 1) < 0.02) r = std[k];
  if (r != us[i].baud) { us[i].baud = r; emit("N %d %d", uu_num[i], r); }
}
static void uart_parti(int i)                                         /* il dato in DR passa nel registro che trasmette */
{
  us[i].tx = us[i].dr; us[i].dr_pieno = 0; uu[i]->SR = (uu[i]->SR | USART_SR_TXE) & ~USART_SR_TC;
  ev_set(EV_UTX + i, now() + uart_byte(i));
}
static void uart_spingi(int i)
{
  static const uint8_t q[3] = {RQ_U1_RX, RQ_U2_RX, RQ_U6_RX};
  while ((uu[i]->SR & USART_SR_RXNE) && (uu[i]->CR3 & USART_CR3_DMAR)) if (!dma_req(q[i])) break;
  for (int k = 0; k < 4 && (uu[i]->SR & USART_SR_TXE) && (uu[i]->CR3 & USART_CR3_DMAT) && (uu[i]->CR1 & USART_CR1_TE); k++) if (!dma_req(q[i] + 1)) break;
  uart_irq(i);
}
static void uart_tx_fatto(int i)
{
  if (uu[i]->CR1 & USART_CR1_TE) {
    if (uart_pin(i, 0) < 0) WARN_ONCE(114, "USART%d trasmette ma nessun pin è configurato come TX (funzione alternativa): il segnale non esce dal micro.", uu_num[i]);
    else { char pre[8]; uint8_t b = (uint8_t)us[i].tx; snprintf(pre, sizeof pre, "U %d", uu_num[i]); tx_add(pre, &b, 1); }
  }
  us[i].tx = -1; ev[EV_UTX + i] = MAI;
  if (us[i].dr_pieno) uart_parti(i); else uu[i]->SR |= USART_SR_TC;
  uart_spingi(i);
}
static void uart_rx_agenda(int i) { if (ev[EV_URX + i] == MAI && us[i].fh != us[i].ft) { us[i].rx_on = 1; ev_set(EV_URX + i, now() + uart_byte(i)); } }
static void uart_rx_fatto(int i)
{
  ev[EV_URX + i] = MAI;
  int on = (uu[i]->CR1 & (USART_CR1_UE | USART_CR1_RE)) == (USART_CR1_UE | USART_CR1_RE) && per_acceso(0x40000000u + (uint32_t)((uintptr_t)uu[i] - 0x700000u));
  if (us[i].fh == us[i].ft) {                                         /* un byte di silenzio dopo l'ultimo: linea libera */
    us[i].rx_on = 0; if (on) { uu[i]->SR |= USART_SR_IDLE; uart_irq(i); } return;
  }
  uint8_t b = us[i].f[us[i].ft++ & 4095u];
  if (on) {
    if (uart_pin(i, 1) < 0) WARN_ONCE(115, "Arrivano dati alla USART%d ma nessun pin è configurato come RX (funzione alternativa): il micro non li vede.", uu_num[i]);
    else if (uu[i]->SR & USART_SR_RXNE) uu[i]->SR |= USART_SR_ORE;
    else { uu[i]->DR = b; uu[i]->SR |= USART_SR_RXNE; uart_spingi(i); }
    uart_irq(i);
  }
  ev_set(EV_URX + i, now() + uart_byte(i));
}
static void emu_uart_rx(int num, const uint8_t *d, int n)
{
  for (int i = 0; i < 3; i++) if (uu_num[i] == num) { for (int k = 0; k < n; k++) if (us[i].fh - us[i].ft < 4096u) us[i].f[us[i].fh++ & 4095u] = d[k]; uart_rx_agenda(i); }
}
static uint32_t uart_r(int i, uint32_t o)
{
  USART_TypeDef *u = uu[i];
  if (o == 0) { us[i].letto = (int)(u->SR & 0x1Fu) | (u->SR & USART_SR_TC ? 0x40 : 0); return u->SR; }
  if (o == 4) { u->SR &= ~(USART_SR_RXNE | ((uint32_t)us[i].letto & 0x1Fu)); us[i].letto = 0; probe_side = 1; uart_irq(i); }
  return (&u->SR)[o >> 2];
}
static void uart_w(int i, uint32_t o, uint32_t v)
{
  USART_TypeDef *u = uu[i];
  switch (o) {
    case 0: u->SR &= v | ~0x360u; break;                               /* si azzerano scrivendo 0: CTS, LBD, TC, RXNE */
    case 4:
      if ((u->CR1 & (USART_CR1_UE | USART_CR1_TE)) != (USART_CR1_UE | USART_CR1_TE)) break;
      us[i].dr = (int)(v & 0x1FFu); us[i].dr_pieno = 1;
      if (us[i].letto & 0x40) u->SR &= ~USART_SR_TC;
      if (us[i].tx < 0) uart_parti(i); else u->SR &= ~USART_SR_TXE;
      break;
    default: if (o <= 0x18) (&u->SR)[o >> 2] = v & 0xFFFFu; if (o == 8 || o == 0xC) uart_baud(i); uart_spingi(i);
  }
  uart_irq(i);
}
static void uart_reset(int i) { memset((void *)uu[i], 0, 0x1C); uu[i]->SR = 0xC0u; us[i].tx = -1; us[i].dr_pieno = us[i].letto = 0; ev[EV_UTX + i] = MAI; uart_irq(i); }

/* ---- ADC1 ---- */
static struct { int att, rank, dfine; uint32_t ch; } ad;
static void adc_irq(void)
{
  uint32_t s = ADC1->SR, c = ADC1->CR1;
  irq_line(18, 1, ((s & 2u) && (c & ADC_CR1_EOCIE)) || ((s & 1u) && (c & ADC_CR1_AWDIE)) || ((s & 32u) && (c & ADC_CR1_OVRIE)));
}
static uint32_t emu_adc(int ch)
{
  uint32_t v = ch < 16 ? adc_in[ch] : ch == 17 ? 1502u : ch == 18 || ch == 16 ? 943u : 0;   /* stessi valori della modalità .c: sensore ~25 °C, Vrefint 1,21 V */
  return v >> (2u * ((ADC1->CR1 >> 24) & 3u));
}
static void adc_conv(void)                                             /* parte la conversione del canale ad.rank */
{
  static const uint16_t smp[8] = {3, 15, 28, 56, 84, 112, 144, 480};
  int r = ad.rank; uint32_t q = r < 6 ? ADC1->SQR3 >> (5 * r) : r < 12 ? ADC1->SQR2 >> (5 * (r - 6)) : ADC1->SQR1 >> (5 * (r - 12));
  ad.ch = q & 31u;
  uint32_t t = ad.ch < 10 ? (ADC1->SMPR2 >> (3u * ad.ch)) & 7u : (ADC1->SMPR1 >> (3u * (ad.ch - 10u))) & 7u, p = clk_pclk2();
  uint32_t div = (((ADC1_COMMON->CCR >> 16) & 3u) + 1u) * 2u;
  ad.att = 1;
  ev_set(EV_ADC, now() + (uint64_t)(smp[t] + 12u - 2u * ((ADC1->CR1 >> 24) & 3u)) * div * (clk_hclk() / (p ? p : 1u)));
  static uint32_t visto;
  if (ad.ch < 16 && !(visto & (1u << ad.ch))) { visto |= 1u << ad.ch; emit("A %u %d %d", (unsigned)ad.ch, adc_pin[ad.ch][0], adc_pin[ad.ch][1]); }
}
static void adc_via(void) { if (!(ADC1->CR2 & ADC_CR2_ADON) || ad.att || (ADC1->SR & 32u)) return; ADC1->SR |= ADC_SR_STRT; adc_conv(); }
static void adc_trigger(int ext) { if (((ADC1->CR2 >> 28) & 3u) && ((ADC1->CR2 >> 24) & 15u) == (uint32_t)ext && per_acceso(ADC1_VERO)) adc_via(); }
static void adc_fatto(void)
{
  ev[EV_ADC] = MAI; ad.att = 0;
  if (!(ADC1->CR2 & ADC_CR2_ADON)) return;
  uint32_t v = emu_adc((int)ad.ch), n = ADC1->CR1 & ADC_CR1_SCAN ? ((ADC1->SQR1 >> 20) & 15u) + 1u : 1u, eocs = ADC1->CR2 & ADC_CR2_EOCS;
  if (eocs && !(ADC1->CR2 & ADC_CR2_DMA) && (ADC1->SR & ADC_SR_EOC)) { ADC1->SR |= 32u; adc_irq(); return; }   /* OVR: il dato di prima non è stato letto, l'ADC si ferma */
  ADC1->DR = ADC1->CR2 & ADC_CR2_ALIGN ? v << 4 : v;
  if ((ADC1->CR1 & ADC_CR1_AWDEN) && (!(ADC1->CR1 & ADC_CR1_AWDSGL) || (ADC1->CR1 & 31u) == ad.ch) && (v > ADC1->HTR || v < ADC1->LTR)) ADC1->SR |= ADC_SR_AWD;
  int ultimo = (uint32_t)++ad.rank >= n;
  if (ultimo) ad.rank = 0;
  if (eocs || ultimo) ADC1->SR |= ADC_SR_EOC;
  if ((ADC1->CR2 & ADC_CR2_DMA) && !ad.dfine) { int r = dma_req(RQ_ADC); if (r) ADC1->SR &= ~ADC_SR_EOC; if (r == 2 && !(ADC1->CR2 & ADC_CR2_DDS)) ad.dfine = 1; }
  adc_irq();
  uint32_t disc = ADC1->CR1 & ADC_CR1_DISCEN ? ((ADC1->CR1 >> 13) & 7u) + 1u : 0;
  if ((!ultimo && !(disc && (uint32_t)ad.rank % disc == 0)) || (ultimo && (ADC1->CR2 & ADC_CR2_CONT))) adc_conv();
}
static uint32_t adc_r(uint32_t o)
{
  if (o == 0x4C) { ADC1->SR &= ~ADC_SR_EOC; probe_side = 1; adc_irq(); }
  return *(volatile uint32_t *)((uintptr_t)ADC1 + o);
}
static void adc_w(uint32_t o, uint32_t v)
{
  if (o == 0x00) { ADC1->SR &= v; adc_irq(); return; }
  if (o == 0x08) {
    uint32_t p = ADC1->CR2; ADC1->CR2 = v & ~(ADC_CR2_SWSTART | ADC_CR2_JSWSTART);
    if (!(v & ADC_CR2_DMA) || !(p & ADC_CR2_DMA)) ad.dfine = 0;
    if (!(v & ADC_CR2_ADON)) { ad.att = 0; ad.rank = 0; ev[EV_ADC] = MAI; }
    if (v & (ADC_CR2_JSWSTART | ADC_CR2_JEXTEN)) WARN_ONCE(116, "ADC: i canali «injected» non sono emulati, usa quelli normali (regular).");
    tim_trg_calc();
    if (v & ADC_CR2_SWSTART) { if (!(v & ADC_CR2_ADON)) WARN_ONCE(117, "ADC: conversione avviata con l'ADC spento (ADON = 0): sulla scheda non parte."); else { ev[EV_ADC] = MAI; ad.att = 0; ad.rank = 0; adc_via(); } }
    return;
  }
  if (o == 0x4C) return;
  *(volatile uint32_t *)((uintptr_t)ADC1 + o) = v;
  adc_irq();
}

/* ---- I2C (solo master) ---- */
static I2C_TypeDef *const ii[3] = {I2C1, I2C2, I2C3};
enum { IF_NIENTE, IF_START, IF_IND, IF_TX, IF_RX, IF_STOP };
static struct { int fase, rd, shift, pieno, letto1, ackok, primo, scl, sda, aperta, ultimo; busdev_t *d; uint8_t dr, sr; } ic[3];
static void i2c_irq(int i)
{
  uint32_t s = ii[i]->SR1, c = ii[i]->CR2;
  irq_line(i == 2 ? 72 : i ? 33 : 31, 1, (c & I2C_CR2_ITEVTEN) && ((s & 0x1Fu) || ((c & I2C_CR2_ITBUFEN) && (s & 0xC0u))));
  irq_line(i == 2 ? 73 : i ? 34 : 32, 1, (c & I2C_CR2_ITERREN) && (s & 0xDF00u));
}
static uint64_t i2c_bit(int i)
{
  uint32_t c = ii[i]->CCR, n = c & 0xFFFu, p = clk_pclk1(), k = c & I2C_CCR_FS ? (c & I2C_CCR_DUTY ? 25u : 3u) : 2u;
  return (uint64_t)(n ? n : 1u) * k * (clk_hclk() / (p ? p : 1u));
}
static int i2c_bus_ok(int i)                                           /* pin e pull-up a posto? se no il bus sembra occupato, come sulla scheda */
{
  int k = i + 1;
  ic[i].scl = bus_pin(i2cmap, sizeof i2cmap / sizeof i2cmap[0], i, 0); ic[i].sda = bus_pin(i2cmap, sizeof i2cmap / sizeof i2cmap[0], i, 1);
  if (ic[i].scl < 0 || ic[i].sda < 0) { WARN_ONCE(95, "I2C%d: SCL e SDA non sono configurati come funzione alternativa I2C (GPIO in AF4 open-drain, di solito in HAL_I2C_MspInit): il segnale non esce dai pin.", k); return 0; }
  if (!i2c_pullup(ic[i].scl, ic[i].sda)) { WARN_ONCE(96, "I2C%d: sul bus non ci sono resistenze di pull-up (SDA e SCL verso 3,3 V, di solito 4,7 kΩ): le linee restano basse, la HAL vede il bus occupato e dopo 25 ms restituisce HAL_BUSY.", k); return 0; }
  for (int j = 0; j < 2; j++) { int pk = j ? ic[i].sda : ic[i].scl; if (!((gp[pk >> 4]->OTYPER >> (pk & 15)) & 1u)) WARN_ONCE(97, "I2C%d: i pin sono in push-pull: per l'I2C vanno open-drain (GPIO_MODE_AF_OD), se no il dispositivo che tira giù SDA fa un corto con il micro.", k); }
  return 1;
}
static void i2c_ev(int i, int fase, uint64_t bit) { ic[i].fase = fase; ev_set(EV_I2C + i, now() + bit * i2c_bit(i)); }
static void i2c_rx_via(int i) { ic[i].primo++; i2c_ev(i, IF_RX, 9); }
static void i2c_fine(int i)                                            /* STOP sul bus */
{
  if (ic[i].aperta) { if (ic[i].d) dv_stop(ic[i].d, dev_now()); q_tok("P", 1); q_flush(); }
  ic[i].aperta = 0; ic[i].d = NULL; ic[i].fase = IF_NIENTE; ic[i].pieno = 0; ev[EV_I2C + i] = MAI;
  ii[i]->CR1 &= ~I2C_CR1_STOP; ii[i]->SR2 &= ~(I2C_SR2_MSL | I2C_SR2_BUSY | I2C_SR2_TRA); ii[i]->SR1 &= ~(I2C_SR1_TXE | I2C_SR1_BTF);
}
static void i2c_agg(int i)                                             /* START o STOP scritti: partono quando il byte in corso è finito */
{
  uint32_t c = ii[i]->CR1;
  if (!(c & I2C_CR1_PE) || ic[i].fase == IF_START || ic[i].fase == IF_IND || ic[i].fase == IF_TX || ic[i].fase == IF_RX) return;
  if ((c & I2C_CR1_STOP) && ic[i].aperta) { i2c_ev(i, IF_STOP, 1); return; }
  if (c & I2C_CR1_STOP) ii[i]->CR1 &= ~I2C_CR1_STOP;
  if (c & I2C_CR1_START) { if (!i2c_bus_ok(i)) { ii[i]->SR2 |= I2C_SR2_BUSY; return; } i2c_ev(i, IF_START, 1); }
}
static void i2c_spingi(int i)
{
  static const uint8_t q[3] = {RQ_I2C1_RX, RQ_I2C2_RX, RQ_I2C3_RX};
  if (ii[i]->CR2 & I2C_CR2_DMAEN) {
    for (int k = 0; k < 2 && (ii[i]->SR1 & I2C_SR1_RXNE); k++) if (!dma_req(q[i])) break;
    for (int k = 0; k < 2 && (ii[i]->SR1 & I2C_SR1_TXE) && (ii[i]->SR2 & I2C_SR2_TRA); k++) if (!dma_req(q[i] + 1)) break;
  }
  i2c_irq(i);
}
static void i2c_tx_via(int i) { ic[i].shift = ic[i].dr; ic[i].pieno = 0; ii[i]->SR1 = (ii[i]->SR1 | I2C_SR1_TXE) & ~I2C_SR1_BTF; i2c_ev(i, IF_TX, 9); }
static void i2c_passo(int i)
{
  I2C_TypeDef *u = ii[i]; int f = ic[i].fase; char tk[8]; double t = dev_now();
  ev[EV_I2C + i] = MAI; ic[i].fase = IF_NIENTE;
  if (f == IF_START) {
    if (!ic[i].aperta) { qbus = i + 1; qscl = ic[i].scl; qsda = ic[i].sda; qbit = (double)i2c_bit(i) * 1e6 / clk_hclk(); qt0 = t * 1000.0 - qbit; qn = 0; qbits = 0; q_tok("S", 1); }
    else q_tok("R", 1);
    ic[i].aperta = 1; ic[i].d = NULL;
    u->CR1 &= ~I2C_CR1_START; u->SR1 = (u->SR1 | I2C_SR1_SB) & ~(I2C_SR1_TXE | I2C_SR1_BTF); u->SR2 |= I2C_SR2_MSL | I2C_SR2_BUSY; u->SR2 &= ~I2C_SR2_TRA;
  } else if (f == IF_IND) {
    int a = ic[i].shift; ic[i].rd = a & 1;
    busdev_t *d = i2c_find(ic[i].scl, ic[i].sda, (a >> 1) & 0x7F); int ack = d && dv_start(d, a & 1, t);
    snprintf(tk, sizeof tk, "%02x%c", (unsigned)a, ack ? 'A' : 'N'); q_tok(tk, 9);
    if (ack) { ic[i].d = d; u->SR1 |= I2C_SR1_ADDR; if (a & 1) u->SR2 &= ~I2C_SR2_TRA; else u->SR2 |= I2C_SR2_TRA; } else u->SR1 |= I2C_SR1_AF;
  } else if (f == IF_TX) {
    int ack = ic[i].d ? dv_write(ic[i].d, (uint8_t)ic[i].shift, t) : 0;
    snprintf(tk, sizeof tk, "%02x%c", (unsigned)ic[i].shift & 255u, ack ? 'A' : 'N'); q_tok(tk, 9);
    if (!ack) u->SR1 |= I2C_SR1_AF;
    else if (ic[i].pieno && !(u->CR1 & I2C_CR1_STOP)) i2c_tx_via(i);
    else u->SR1 |= I2C_SR1_BTF;
  } else if (f == IF_RX) {
    uint8_t v = ic[i].d ? dv_read(ic[i].d) : 0xFF;
    int ack = (u->CR1 & I2C_CR1_ACK) != 0;
    if ((u->CR1 & I2C_CR1_POS) && ic[i].primo == 1) ack = 1;             /* POS: ACK vale per il byte dopo */
    if ((u->CR2 & I2C_CR2_DMAEN) && (u->CR2 & I2C_CR2_LAST) && i2c_dma_resta(i) == 1) ack = 0;
    ic[i].ackok = ack;
    snprintf(tk, sizeof tk, "%02x%c", v, ack ? 'A' : 'N'); q_tok(tk, 9);
    if (u->SR1 & I2C_SR1_RXNE) { ic[i].shift = v; ic[i].pieno = 1; u->SR1 |= I2C_SR1_BTF; }   /* DR ancora da leggere: SCL resta bassa */
    else { u->DR = v; u->SR1 |= I2C_SR1_RXNE; if (ack && !(u->CR1 & (I2C_CR1_STOP | I2C_CR1_START))) i2c_rx_via(i); }
  } else if (f == IF_STOP) i2c_fine(i);
  i2c_spingi(i); i2c_agg(i); i2c_irq(i);
}
static uint32_t i2c_r(int i, uint32_t o)
{
  I2C_TypeDef *u = ii[i];
  if (o == 0x14) { ic[i].letto1 = (int)u->SR1; return u->SR1; }
  if (o == 0x18) {
    uint32_t v = u->SR2;
    if ((u->SR1 & I2C_SR1_ADDR) && (ic[i].letto1 & (int)I2C_SR1_ADDR)) {
      u->SR1 &= ~I2C_SR1_ADDR; ic[i].primo = 0; ic[i].pieno = 0; probe_side = 1;
      if (ic[i].rd) i2c_rx_via(i); else u->SR1 |= I2C_SR1_TXE;
      i2c_spingi(i);
    }
    ic[i].letto1 = 0; i2c_irq(i); return v;
  }
  if (o == 0x10) {
    uint32_t v = u->DR; probe_side = 1;
    if (ic[i].rd) {
      u->SR1 &= ~(I2C_SR1_RXNE | I2C_SR1_BTF);
      if (ic[i].pieno) { ic[i].pieno = 0; u->DR = (uint32_t)ic[i].shift; u->SR1 |= I2C_SR1_RXNE; if (ic[i].ackok && ic[i].fase == IF_NIENTE && !(u->CR1 & (I2C_CR1_STOP | I2C_CR1_START))) i2c_rx_via(i); }
    } else u->SR1 &= ~I2C_SR1_BTF;
    i2c_irq(i); return v;
  }
  return (&u->CR1)[o >> 2];
}
static void i2c_reset(int i)
{
  if (ic[i].aperta) i2c_fine(i);
  memset((void *)ii[i], 0, 0x28); memset(&ic[i], 0, sizeof ic[i]); ii[i]->TRISE = 2; ev[EV_I2C + i] = MAI; i2c_irq(i);
}
static void i2c_w(int i, uint32_t o, uint32_t v)
{
  I2C_TypeDef *u = ii[i];
  if (o == 0) {
    if (v & I2C_CR1_SWRST) { i2c_reset(i); u->CR1 = I2C_CR1_SWRST; return; }
    uint32_t p = u->CR1; u->CR1 = v & 0xFFFFu;
    if (!(v & I2C_CR1_PE)) { if (ic[i].aperta) i2c_fine(i); u->SR1 = u->SR2 = 0; ic[i].fase = IF_NIENTE; ev[EV_I2C + i] = MAI; }
    else { if (!(p & I2C_CR1_PE) && !i2c_bus_ok(i)) u->SR2 |= I2C_SR2_BUSY; i2c_agg(i); }
  } else if (o == 0x10) {
    if (u->SR1 & I2C_SR1_SB) { u->SR1 &= ~I2C_SR1_SB; ic[i].shift = (int)(v & 255u); i2c_ev(i, IF_IND, 9); }
    else if (u->SR2 & I2C_SR2_TRA) {
      ic[i].dr = (uint8_t)v; u->SR1 &= ~(I2C_SR1_BTF | I2C_SR1_TXE); ic[i].pieno = 1;
      if (ic[i].fase == IF_NIENTE && !(u->SR1 & (I2C_SR1_AF | I2C_SR1_ADDR))) i2c_tx_via(i);
    }
    i2c_spingi(i);
  } else if (o == 0x14) u->SR1 &= v | 0xFFu;
  else if (o == 0x18) {}
  else { (&u->CR1)[o >> 2] = v & 0xFFFFu; if (o == 4) i2c_spingi(i); if (o == 8 && (v & 0xFEu)) WARN_ONCE(118, "I2C%d: l'emulatore fa solo il master, l'indirizzo dello slave (OAR1) non serve a niente.", i + 1); }
  i2c_irq(i);
}

/* ---- SPI (solo master) ---- */
static SPI_TypeDef *const ss[4] = {SPI1, SPI2, SPI3, SPI4};
static const uint8_t ss_irq[4] = {35, 36, 51, 84};
static struct { int occ, tx, dr, pieno, letto; uint8_t m[500], s[500]; int n; double t0, fine, bit; } sp[4];
static void spi_irq(int i)
{
  uint32_t s = ss[i]->SR, c = ss[i]->CR2;
  irq_line(ss_irq[i], 1, ((s & 1u) && (c & SPI_CR2_RXNEIE)) || ((s & 2u) && (c & SPI_CR2_TXEIE)) || ((s & 0x70u) && (c & SPI_CR2_ERRIE)));
}
static void spi_manda(int i)                                            /* i byte raccolti vanno all'analizzatore */
{
  if (!sp[i].n) return;
  char h[2][1002]; hexbytes(h[0], sp[i].m, sp[i].n); hexbytes(h[1], sp[i].s, sp[i].n);
  int k = i < 3 ? bus_pin(spimap, sizeof spimap / sizeof spimap[0], i, 0) : -1, mi = i < 3 ? bus_pin(spimap, sizeof spimap / sizeof spimap[0], i, 1) : -1, mo = i < 3 ? bus_pin(spimap, sizeof spimap / sizeof spimap[0], i, 2) : -1;
  if (k >= 0) emit("O S %d %.3f %.4f %d %d %d %d %d %s %s", i + 1, sp[i].t0, sp[i].bit, k, mo, mi, (int)((ss[i]->CR1 >> 1) & 1u), (int)(ss[i]->CR1 & 1u), h[0], h[1]);
  sp[i].n = 0;
}
static void spi_via(int i)
{
  uint32_t c = ss[i]->CR1, p = i == 1 || i == 2 ? clk_pclk1() : clk_pclk2(), w = c & SPI_CR1_DFF ? 16 : 8;
  sp[i].tx = sp[i].dr; sp[i].pieno = 0; sp[i].occ = 1; ss[i]->SR |= SPI_SR_BSY | SPI_SR_TXE;
  uint64_t cyc = (uint64_t)w * (2u << ((c >> 3) & 7u)) * (clk_hclk() / (p ? p : 1u));
  double t = dev_now() * 1000.0, bit = (double)cyc / w * 1e6 / clk_hclk();
  if (sp[i].n && (sp[i].n > 490 || t > sp[i].fine + bit * w || bit != sp[i].bit)) spi_manda(i);
  if (!sp[i].n) { sp[i].t0 = t; sp[i].bit = bit; }
  sp[i].fine = sp[i].t0 + (sp[i].n * 8 + (int)w) * bit;
  ev_set(EV_SPI + i, now() + cyc);
}
static void spi_spingi(int i)
{
  static const uint8_t q[4] = {RQ_SPI1_RX, RQ_SPI2_RX, RQ_SPI3_RX, RQ_SPI4_RX};
  for (int k = 0; k < 2 && (ss[i]->SR & SPI_SR_RXNE) && (ss[i]->CR2 & SPI_CR2_RXDMAEN); k++) if (!dma_req(q[i])) break;
  for (int k = 0; k < 2 && (ss[i]->SR & SPI_SR_TXE) && (ss[i]->CR2 & SPI_CR2_TXDMAEN) && (ss[i]->CR1 & SPI_CR1_SPE); k++) if (!dma_req(q[i] + 1)) break;
  spi_irq(i);
}
static void spi_fatto(int i)
{
  uint32_t c = ss[i]->CR1; int nb = c & SPI_CR1_DFF ? 2 : 1;
  ev[EV_SPI + i] = MAI; sp[i].occ = 0;
  int sck = i < 3 ? bus_pin(spimap, sizeof spimap / sizeof spimap[0], i, 0) : -1, mosi = i < 3 ? bus_pin(spimap, sizeof spimap / sizeof spimap[0], i, 2) : -1;
  if (sck < 0) WARN_ONCE(102, "SPI%d: SCK/MOSI non sono configurati come funzione alternativa SPI (di solito in HAL_SPI_MspInit): il segnale non esce dai pin.", i + 1);
  for (int k = nb - 1; k >= 0; k--) {
    uint8_t b = (uint8_t)(sp[i].tx >> (8 * k));
    for (int j = 0; j < NBUS && sck >= 0; j++) {
      busdev_t *d = &bdev[j];
      if (d->type != 'O' || d->cs < 0 && d->dc < 0 || d->scl != sck || d->sda != mosi || !d->ok) continue;
      if (d->cs >= 0 && pin_out_level(d->cs) != 0) continue;
      if (d->rst >= 0 && pin_out_level(d->rst) == 0) continue;
      if (sp[i].bit < 0.0952) WARN_ONCE(103, "SPI%d a %.1f MHz: l'SSD1306 regge al massimo 10 MHz, sul display vero i dati arriverebbero sbagliati. Aumenta il prescaler.", i + 1, 1.0 / sp[i].bit);
      if (d->dc >= 0 && pin_out_level(d->dc) > 0) oled_data(d, b); else oled_cmd(d, b);
    }
    if (sp[i].n < 500) { sp[i].m[sp[i].n] = b; sp[i].s[sp[i].n++] = 0xFF; }
  }
  if (!((c & SPI_CR1_BIDIMODE) && (c & SPI_CR1_BIDIOE))) {
    if (ss[i]->SR & SPI_SR_RXNE) ss[i]->SR |= SPI_SR_OVR;
    else { ss[i]->DR = nb == 2 ? 0xFFFFu : 0xFFu; ss[i]->SR |= SPI_SR_RXNE; }
  }
  if (sp[i].pieno) spi_via(i);
  else if ((c & SPI_CR1_RXONLY) && (c & SPI_CR1_SPE)) { sp[i].dr = 0xFFFF; spi_via(i); }
  else ss[i]->SR &= ~SPI_SR_BSY;
  spi_spingi(i);
}
static uint32_t spi_r(int i, uint32_t o)
{
  if (o == 0x0C) { uint32_t v = ss[i]->DR; ss[i]->SR &= ~SPI_SR_RXNE; sp[i].letto = 1; probe_side = 1; spi_irq(i); return v; }
  if (o == 0x08) { uint32_t v = ss[i]->SR; if (sp[i].letto && (v & SPI_SR_OVR)) { ss[i]->SR &= ~SPI_SR_OVR; probe_side = 1; spi_irq(i); } sp[i].letto = 0; return v; }
  return (&ss[i]->CR1)[o >> 2];
}
static void spi_w(int i, uint32_t o, uint32_t v)
{
  if (o == 0x0C) {
    sp[i].dr = (int)(v & 0xFFFFu); sp[i].pieno = 1;
    if (!(ss[i]->CR1 & SPI_CR1_SPE)) { ss[i]->SR &= ~SPI_SR_TXE; return; }
    if (!(ss[i]->CR1 & SPI_CR1_MSTR)) { WARN_ONCE(101, "SPI%d in modo slave: l'emulatore fa solo il master (il micro che genera il clock).", i + 1); return; }
    if (sp[i].occ) ss[i]->SR &= ~SPI_SR_TXE; else spi_via(i);
    spi_spingi(i);
  } else if (o == 0x08) {}
  else {
    (&ss[i]->CR1)[o >> 2] = v;
    if (o == 0x1C && (v & SPI_I2SCFGR_I2SMOD)) WARN_ONCE(119, "SPI%d in modo I2S (audio): non è emulato.", i + 1);
    if (o == 0 && (v & SPI_CR1_SPE) && !sp[i].occ && (v & SPI_CR1_MSTR)) { if (sp[i].pieno) spi_via(i); else if ((v & SPI_CR1_RXONLY) || ((v & SPI_CR1_BIDIMODE) && !(v & SPI_CR1_BIDIOE))) { sp[i].dr = 0xFFFF; spi_via(i); } }
    spi_spingi(i);
  }
}
static void spi_reset(int i) { memset((void *)ss[i], 0, 0x24); ss[i]->SR = 2; ss[i]->CRCPR = 7; memset(&sp[i], 0, sizeof sp[i]); ev[EV_SPI + i] = MAI; spi_irq(i); }

/* ---- GPIO, EXTI, SYSCFG ---- */
static void exti_linee(void)
{
  uint32_t a = EXTI->PR & EXTI->IMR;
  for (int k = 0; k < 5; k++) irq_line(6 + k, 1, (a >> k) & 1u);
  irq_line(23, 1, (a & 0x3E0u) != 0); irq_line(40, 1, (a & 0xFC00u) != 0);
}
static void exti_fronti(int p, uint32_t camb, uint32_t nuovo)
{
  uint32_t c = camb & ((EXTI->RTSR & nuovo) | (EXTI->FTSR & ~nuovo)) & (EXTI->IMR | EXTI->EMR);
  for (; c; c &= c - 1u) {
    int k = __builtin_ctz(c);
    if ((int)((SYSCFG->EXTICR[k >> 2] >> ((k & 3) * 4)) & 15u) != p) continue;
    if (EXTI->EMR & (1u << k)) G.event = 1;
    if (EXTI->IMR & (1u << k)) EXTI->PR |= 1u << k;
    if (k == 11) adc_trigger(15);
  }
  exti_linee();
}
/* chiamata da update_pins prima di aggiornare lvl[]: EXTI li ha già visti lui, qui input capture dei timer */
static void emu_fronti(const uint16_t *nl)
{
  for (int p = 0; p < 8; p++) {
    uint32_t c = gp[p] ? (uint32_t)(lvl[p] ^ nl[p]) : 0;
    for (; c; c &= c - 1u) {
      int b = __builtin_ctz(c);
      if (((gp[p]->MODER >> (2 * b)) & 3u) != 2u) continue;
      uint32_t af = (gp[p]->AFR[b >> 3] >> ((b & 7) * 4)) & 15u;
      for (size_t i = 0; i < sizeof tmap / sizeof tmap[0]; i++)
        if (tmap[i][3] == p && tmap[i][4] == b && !tmap[i][2] && (uint32_t)tims[tmap[i][0]].af == af && tim_input_pin(p, b, af)) tim_fronte(tmap[i][0], tmap[i][1], (nl[p] >> b) & 1);
    }
  }
  exti_linee();
}
static void pin_edge_now(int p, int pin, int v)                         /* eco dell'HC-SR04 */
{
  if (!gp[p] || !port_clock_on(p) || ((lvl[p] >> pin) & 1) == v) return;
  uint32_t bit = 1u << pin, m = (gp[p]->MODER >> (2 * pin)) & 3u;
  uint16_t nl[8]; memcpy(nl, lvl, sizeof nl); nl[p] ^= (uint16_t)bit;
  if (m == 0 || m == 2) gp[p]->IDR = v ? gp[p]->IDR | bit : gp[p]->IDR & ~bit;
  if (m == 0) exti_fronti(p, bit, nl[p]);
  emu_fronti(nl); lvl[p] = nl[p];
}
static void gpio_odr(int p, uint32_t n)
{
  GPIO_TypeDef *g = gp[p]; uint32_t c = (g->ODR ^ n) & 0xFFFFu;
  if (!c) return;
  probe_side = 1;
  g->ODR = n & 0xFFFFu;
  uint32_t pp = 0, od = 0;
  for (uint32_t k = c; k; k &= k - 1u) { int b = __builtin_ctz(k); if (((g->MODER >> (2 * b)) & 3u) == 1u) { if ((g->OTYPER >> b) & 1u) od = 1; pp |= 1u << b; } }
  if (od) update_pins(1);
  else if (pp) {                                                         /* uscite push-pull: il livello cambia subito */
    uint32_t nl = (lvl[p] & ~pp) | (n & pp);
    g->IDR = (g->IDR & ~pp) | (n & pp);
    lvl[p] = (uint16_t)nl;
    exti_fronti(p, pp, nl);
  }
  gpio_fine_emit(g); dev_gpio_changed(g, c);
  if (bus_h) bus_gpio();
}
static void gpio_w(int p, uint32_t o, uint32_t v)
{
  GPIO_TypeDef *g = gp[p];
  if (o == 0x14) { gpio_odr(p, v); return; }
  if (o == 0x18) { gpio_odr(p, (g->ODR & ~(v >> 16)) | (v & 0xFFFFu)); return; }
  if (o == 0x10 || o > 0x24) return;
  if (o == 0x1C) { g->LCKR = v; return; }
  if ((&g->MODER)[o >> 2] == v) return;
  (&g->MODER)[o >> 2] = v;
  if (o == 0x08) return;                                                 /* velocità: non cambia il livello */
  update_pins(1);
  if (dev_mask[p]) dev_update(dev_now());
  if (bus_h) bus_gpio();
}
static void exti_w(uint32_t o, uint32_t v)
{
  if (o == 0x14) EXTI->PR &= ~v;
  else if (o == 0x10) { EXTI->PR |= v & EXTI->IMR & 0xFFFFu; }
  else if (o < 0x10) (&EXTI->IMR)[o >> 2] = v & 0x7FFFFFu;
  exti_linee();
}

/* ---- RCC, FLASH, IWDG, CRC ---- */
static void per_reset(uint32_t off);
static void rcc_w(uint32_t o, uint32_t v)
{
  volatile uint32_t *r = (volatile uint32_t *)((uintptr_t)RCC + o);
  if (o == 0x00 || o == 0x04 || o == 0x08) {
    if (*r == v) return;
    tim_sync_all(); syst_sync();
    if (o == 0) {
      if ((v & RCC_CR_HSEBYP) == 0 && (v & RCC_CR_HSEON) && !(*r & RCC_CR_HSEON)) WARN_ONCE(122, "HSE con quarzo (RCC_HSE_ON): sulla NUCLEO il quarzo esterno non c'è, l'HSE arriva dall'ST-LINK (8 MHz) e va usato in «bypass» (BYPASS Clock Source).");
      if (((RCC->CFGR >> 2) & 3u) == 2u) v |= RCC_CR_PLLON;                /* il PLL in uso non si spegne */
      v = (v & ~(RCC_CR_HSIRDY | RCC_CR_HSERDY | RCC_CR_PLLRDY | RCC_CR_PLLI2SRDY)) | (v & RCC_CR_HSION ? RCC_CR_HSIRDY : 0) | (v & RCC_CR_HSEON ? RCC_CR_HSERDY : 0) | (v & RCC_CR_PLLON ? RCC_CR_PLLRDY : 0) | (v & RCC_CR_PLLI2SON ? RCC_CR_PLLI2SRDY : 0);
      *r = v;
    } else if (o == 8) {
      uint32_t sw = v & 3u, rdy = sw == 0 ? RCC_CR_HSIRDY : sw == 1 ? RCC_CR_HSERDY : sw == 2 ? RCC_CR_PLLRDY : 0;
      *r = (v & ~0xCu) | (RCC->CR & rdy ? sw << 2 : *r & 0xCu);
    } else *r = v;
    clock_cambia();
    return;
  }
  if (o >= 0x10 && o <= 0x24) {                                           /* reset delle periferiche (HAL_…_DeInit, HAL_DeInit) */
    uint32_t base = o == 0x10 ? 0x20000u : o == 0x20 ? 0 : o == 0x24 ? 0x10000u : 0xFFFFFFu, m = v & ~*r;
    *r = v;
    if (base != 0xFFFFFFu) for (size_t i = 0; i < NBLK; i++) if (blk[i].reg == o + 0x20u && (m & (1u << blk[i].bit))) per_reset(blk[i].off);
    return;
  }
  if (o == 0x70) v = (v & ~2u) | (v & 1u ? 2u : 0);                        /* LSE */
  if (o == 0x74) { v = (v & ~2u) | (v & 1u ? 2u : 0); if (v & RCC_CSR_RMVF) v &= 0x00FFFFFFu & ~RCC_CSR_RMVF; else v |= *r & 0xFE000000u; }
  *r = v;
  if (o >= 0x30 && o <= 0x44) { update_pins(1); }
}
static void flash_w(uint32_t o, uint32_t v)
{
  static int k;
  if (o == 0) { FLASH->ACR = v; return; }
  if (o == 4) { if (v == 0x45670123u) k = 1; else { if (v == 0xCDEF89ABu && k) FLASH->CR &= ~FLASH_CR_LOCK; k = 0; } return; }
  if (o == 0x0C) { FLASH->SR &= ~v; return; }
  if (o == 0x10) {
    if (FLASH->CR & FLASH_CR_LOCK) { WARN_ONCE(123, "Scrittura in FLASH->CR con la flash bloccata: prima serve HAL_FLASH_Unlock()."); return; }
    FLASH->CR = v & ~FLASH_CR_STRT;
    if (v & FLASH_CR_STRT) {
      uint32_t s = (v >> 3) & 15u, a = s < 4 ? s * 0x4000u : s == 4 ? 0x10000u : (s - 4u) * 0x20000u, n = s < 4 ? 0x4000u : s == 4 ? 0x10000u : 0x20000u;
      if (v & FLASH_CR_MER) { a = 0; n = FLASH_SZ; }
      if (((v & FLASH_CR_SER) && s < 8) || (v & FLASH_CR_MER)) { memset(flash + a, 0xFF, n); dec_scorda(FLASH0 + a, n); G.left -= (int32_t)(clk_hclk() / 1000u * 20u) ; }
      FLASH->SR |= FLASH_SR_EOP;
    }
    return;
  }
  if (o == 0x14 || o == 8) return;
}
static uint32_t crc_v = 0xFFFFFFFFu, iwdg_ok, iwdg_on;
static void iwdg_carica(void) { if (iwdg_on) ev_set(EV_IWDG, now() + (uint64_t)((IWDG->RLR & 0xFFFu) + 1u) * (4u << (IWDG->PR & 7u)) * clk_hclk() / 32000u); }

/* ---- quale periferica è: indirizzo, clock, nome ---- */
static const blk_t blk[] = {
  {0x20000, 0x30, 0, B_GPIO, 0, "GPIOA"}, {0x20400, 0x30, 1, B_GPIO, 1, "GPIOB"}, {0x20800, 0x30, 2, B_GPIO, 2, "GPIOC"}, {0x20C00, 0x30, 3, B_GPIO, 3, "GPIOD"},
  {0x21000, 0x30, 4, B_GPIO, 4, "GPIOE"}, {0x21C00, 0x30, 7, B_GPIO, 7, "GPIOH"}, {0x23000, 0x30, 12, B_CRC, 0, "CRC"},
  {0x23800, 0, 0, B_RCC, 0, "RCC"}, {0x23C00, 0, 0, B_FLASH, 0, "FLASH"}, {0x26000, 0x30, 21, B_DMA, 0, "DMA1"}, {0x26400, 0x30, 22, B_DMA, 1, "DMA2"},
  {0x00000, 0x40, 0, B_TIM, 1, "TIM2"}, {0x00400, 0x40, 1, B_TIM, 2, "TIM3"}, {0x00800, 0x40, 2, B_TIM, 3, "TIM4"}, {0x00C00, 0x40, 3, B_TIM, 4, "TIM5"},
  {0x02800, 0, 0, B_NO, 0, "RTC"}, {0x02C00, 0x40, 11, B_NO, 0, "WWDG"}, {0x03000, 0, 0, B_IWDG, 0, "IWDG"}, {0x03400, 0x40, 14, B_NO, 0, "I2S2"},
  {0x03800, 0x40, 14, B_SPI, 1, "SPI2"}, {0x03C00, 0x40, 15, B_SPI, 2, "SPI3"}, {0x04000, 0x40, 15, B_NO, 0, "I2S3"}, {0x04400, 0x40, 17, B_USART, 1, "USART2"},
  {0x05400, 0x40, 21, B_I2C, 0, "I2C1"}, {0x05800, 0x40, 22, B_I2C, 1, "I2C2"}, {0x05C00, 0x40, 23, B_I2C, 2, "I2C3"}, {0x07000, 0x40, 28, B_PWR, 0, "PWR"},
  {0x10000, 0x44, 0, B_TIM, 0, "TIM1"}, {0x11000, 0x44, 4, B_USART, 0, "USART1"}, {0x11400, 0x44, 5, B_USART, 2, "USART6"}, {0x12000, 0x44, 8, B_ADC, 0, "ADC1"},
  {0x12C00, 0x44, 11, B_NO, 0, "SDIO"}, {0x13000, 0x44, 12, B_SPI, 0, "SPI1"}, {0x13400, 0x44, 13, B_SPI, 3, "SPI4"}, {0x13800, 0x44, 14, B_MEM, 0, "SYSCFG"},
  {0x13C00, 0, 0, B_EXTI, 0, "EXTI"}, {0x14000, 0x44, 16, B_TIM, 5, "TIM9"}, {0x14400, 0x44, 17, B_TIM, 6, "TIM10"}, {0x14800, 0x44, 18, B_TIM, 7, "TIM11"},
};
static uint8_t blk_di[0x9C];                                               /* (indirizzo >> 10) → riga di blk + 1 */
static void blk_init(void) { for (size_t i = 0; i < NBLK; i++) blk_di[blk[i].off >> 10] = (uint8_t)(i + 1); }
static const blk_t *blk_cerca(uint32_t off) { uint32_t k = off >> 10; return k < sizeof blk_di && blk_di[k] ? &blk[blk_di[k] - 1] : NULL; }
static int blk_acceso(const blk_t *b) { return !b->reg || ((*(volatile uint32_t *)((uintptr_t)RCC + b->reg) >> b->bit) & 1u); }
static int per_acceso(uint32_t a) { const blk_t *b = blk_cerca(a - 0x40000000u); return b && blk_acceso(b); }

static void per_reset(uint32_t off)
{
  const blk_t *b = blk_cerca(off);
  if (!b) return;
  int i = b->idx;
  switch (b->tipo) {
    case B_GPIO: memset((void *)gp[i], 0, 0x28); gp[i]->MODER = gp_rst_moder[i]; gp[i]->PUPDR = gp_rst_pupdr[i]; update_pins(1); break;
    case B_TIM: tim_reset(i); break;
    case B_USART: uart_reset(i); break;
    case B_I2C: i2c_reset(i); break;
    case B_SPI: spi_reset(i); break;
    case B_ADC: memset((void *)ADC1, 0, 0x50); ADC1->HTR = 0xFFF; memset(&ad, 0, sizeof ad); ev[EV_ADC] = MAI; adc_irq(); break;
    case B_DMA: memset((void *)dmac[i], 0, 0xD0); for (int s = 0; s < 8; s++) { DST(i, s)->FCR = 0x21u; dma_irq_calc(i, s); } break;
    case B_CRC: crc_v = 0xFFFFFFFFu; break;
    default: if (b->tipo == B_MEM) memset((void *)SYSCFG, 0, 0x24);
  }
}
static void per_manca(const blk_t *b, uint32_t a, int scrive)
{
  static uint8_t visto[0x9C + 1]; uint32_t k = (a - 0x40000000u) >> 10; if (k > 0x9C) k = 0x9C;
  if (visto[k]) return;
  visto[k] = 1;
  if (b) emit("X Il programma usa %s (registro 0x%08x, @%08x@), che questo emulatore non ha: da qui in poi quella parte non funziona come sulla scheda.", b->nome, (unsigned)a, (unsigned)G_PC);
  else emit("X Il programma %s il registro 0x%08x (@%08x@): sullo STM32F401 o in questo emulatore lì non c'è nessuna periferica.", scrive ? "scrive" : "legge", (unsigned)a, (unsigned)G_PC);
}
static void per_spenta(const blk_t *b)
{
  static uint64_t visto; uint64_t m = 1ull << (b - blk);
  if (visto & m) return;
  visto |= m;
  emit("X %s usata senza il suo clock (manca __HAL_RCC_%s_CLK_ENABLE, @%08x@): sulla scheda vera le scritture non hanno effetto e le letture danno 0.", b->nome, b->nome, (unsigned)G_PC);
}
static uint32_t per_r(uint32_t a)                                          /* a multiplo di 4, 0x4000 0000–0x4002 67FF */
{
  uint32_t off = a - 0x40000000u, o = a & 0x3FFu; const blk_t *b = blk_cerca(off);
  if (!b || b->tipo == B_NO) { per_manca(b, a, 0); return b ? PER(a) : 0; }
  if (!blk_acceso(b)) { per_spenta(b); return 0; }
  switch (b->tipo) {
    case B_TIM: return o <= 0x50 ? tim_r(b->idx, o) : 0;
    case B_USART: return o <= 0x18 ? uart_r(b->idx, o) : 0;
    case B_I2C: return o <= 0x24 ? i2c_r(b->idx, o) : 0;
    case B_SPI: return o <= 0x20 ? spi_r(b->idx, o) : 0;
    case B_ADC: return adc_r(o);
    case B_GPIO: return o == 0x18 ? 0 : PER(a);
    case B_CRC: return o ? PER(a) : crc_v;
    case B_PWR: return o == 4 ? (PWR->CSR | PWR_CSR_VOSRDY | (PWR->CSR & PWR_CSR_BRE ? PWR_CSR_BRR : 0)) : PER(a);
    case B_IWDG: return o == 0xC ? 0 : PER(a);
    default: return PER(a);
  }
}
static void per_w(uint32_t a, uint32_t v)
{
  uint32_t off = a - 0x40000000u, o = a & 0x3FFu; const blk_t *b = blk_cerca(off);
  if (!b || b->tipo == B_NO) { per_manca(b, a, 1); if (b) PER(a) = v; return; }
  if (!blk_acceso(b)) { per_spenta(b); return; }
  if (b->tipo != B_GPIO) probe_side = 1;                                    /* i GPIO lo dicono solo se cambia qualcosa */
  switch (b->tipo) {
    case B_GPIO: gpio_w(b->idx, o, v); return;
    case B_TIM: tim_w(b->idx, o, v); return;
    case B_USART: uart_w(b->idx, o, v); return;
    case B_I2C: if (o <= 0x24) i2c_w(b->idx, o, v); return;
    case B_SPI: if (o <= 0x20) spi_w(b->idx, o, v); return;
    case B_ADC: adc_w(o, v); return;
    case B_DMA: dma_w(b->idx, o, v); return;
    case B_RCC: rcc_w(o, v); return;
    case B_FLASH: flash_w(o, v); return;
    case B_EXTI: exti_w(o, v); return;
    case B_CRC:
      if (o == 0) { crc_v ^= v; for (int i = 0; i < 32; i++) crc_v = crc_v & 0x80000000u ? crc_v << 1 ^ 0x04C11DB7u : crc_v << 1; }
      else if (o == 8) { if (v & 1u) crc_v = 0xFFFFFFFFu; } else PER(a) = v;
      return;
    case B_IWDG:
      if (o == 0) { if (v == 0x5555u) iwdg_ok = 1; else { iwdg_ok = 0; if (v == 0xCCCCu) { iwdg_on = 1; iwdg_carica(); } if (v == 0xAAAAu) iwdg_carica(); } }
      else if (o < 0xC && iwdg_ok) PER(a) = v;
      return;
    case B_MEM: PER(a) = v; update_pins(1); return;                          /* SYSCFG: EXTICR sceglie la porta */
    default: PER(a) = v;
  }
}
static int i2c_dma_resta(int i)                                              /* dati che il DMA deve ancora ricevere */
{
  for (size_t k = 0; k < sizeof dma_tab / sizeof dma_tab[0]; k++) if (dma_tab[k][3] == RQ_I2C1_RX + 2 * i) { DMA_Stream_TypeDef *st = DST(dma_tab[k][0], dma_tab[k][1]); if ((st->CR & 1u) && ((st->CR >> 25) & 7u) == dma_tab[k][2]) return (int)(st->NDTR & 0xFFFFu); }
  return 0;
}
