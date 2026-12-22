/* Incluso automaticamente (-include) prima di ogni file del progetto.
 * - ogni giro di while/for "consuma" tempo di CPU simulato (così un while(1)
 *   vuoto non occupa tutta la CPU e i cicli di ritardo durano circa come sulla scheda)
 * - printf/puts/putchar passano dal simulatore (come la libc della scheda). */
#ifndef SIM_PRE_H
#define SIM_PRE_H
/* __weak della HAL (come in GCC) */
#undef __weak
#define __weak __attribute__((weak))
/* le intestazioni della libc vanno lette prima delle macro qui sotto,
 * altrimenti le loro dichiarazioni verrebbero riscritte */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int __sim_loop(const char *func);
int sim_printf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
int sim_puts(const char *s);
int sim_putchar(int c);

#define while(...) while (__sim_loop(__func__) && (__VA_ARGS__))
#define for(...)   for (__VA_ARGS__) if (!__sim_loop(__func__)) {} else
#ifdef SIM_NOFLOAT
/* il .cproject usa la libc ridotta (newlib-nano) senza "-u _printf_float": %f, %e e %g non scrivono niente, come sulla scheda */
#include <stdarg.h>
int sim_nf_printf(const char *fmt, ...);
int sim_nf_sprintf(char *s, const char *fmt, ...);
int sim_nf_snprintf(char *s, size_t n, const char *fmt, ...);
int sim_nf_vsnprintf(char *s, size_t n, const char *fmt, va_list ap);
#define printf(...)          sim_nf_printf(__VA_ARGS__)
#define sprintf(...)         sim_nf_sprintf(__VA_ARGS__)
#define snprintf(...)        sim_nf_snprintf(__VA_ARGS__)
#define vsnprintf(s,n,f,a)   sim_nf_vsnprintf(s, n, f, a)
#define vsprintf(s,f,a)      sim_nf_vsnprintf(s, 0x7FFFFFFF, f, a)
#else
#define printf(...)  sim_printf(__VA_ARGS__)
#endif
#define puts(s)      sim_puts(s)
#define putchar(c)   sim_putchar(c)
#endif
