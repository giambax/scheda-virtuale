// disasm.js — istruzioni macchina del Cortex-M4 (Thumb-2, DSP, FPU a precisione singola) in testo, per la vista
// «Istruzioni» del debug. Dal manuale ARMv7-M; strumenti/prova-disasm.mjs lo confronta con objdump su file .elf veri.
//   disassembla(h1, h2, ind) → { n: 2 o 4, t: 'ldr r3, [r7, #4]', a: indirizzo citato (salto o dato) o undefined }
const RN = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'sl', 'fp', 'ip', 'sp', 'lr', 'pc'];
const CC = ['eq', 'ne', 'cs', 'cc', 'mi', 'pl', 'vs', 'vc', 'hi', 'ls', 'ge', 'lt', 'gt', 'le', '', ''], SH = ['lsl', 'lsr', 'asr', 'ror'];
const x8 = n => (n >>> 0).toString(16), imm = n => '#' + n, se = (v, b) => v << 32 - b >> 32 - b;
const lista = m => { const o = []; for (let i = 0; i < 16; i++) if (m >> i & 1) o.push(RN[i]); return '{' + o.join(', ') + '}'; };
const sys = { 0: 'APSR', 1: 'IAPSR', 2: 'EAPSR', 3: 'PSR', 5: 'IPSR', 6: 'EPSR', 7: 'IEPSR', 8: 'MSP', 9: 'PSP', 16: 'PRIMASK', 17: 'BASEPRI', 18: 'BASEPRI_MAX', 19: 'FAULTMASK', 20: 'CONTROL' };
export const lunga = h => (h & 0xE000) === 0xE000 && (h & 0x1800) !== 0;
function corta(h, pc, it) {
  const s = it ? '' : 's', d = h & 7, m = h >> 3 & 7, n6 = h >> 6 & 7, i5 = h >> 6 & 31, r8 = h >> 8 & 7, i8 = h & 255, R = i => RN[i];
  const L = (o, a) => ({ t: `${o} ${a}` });
  switch (h >> 11) {
    case 0: return i5 ? L('lsl' + s, `${R(d)}, ${R(m)}, ${imm(i5)}`) : L('mov' + (it ? '' : 's'), `${R(d)}, ${R(m)}`);
    case 1: case 2: return L(['', 'lsr', 'asr'][h >> 11] + s, `${R(d)}, ${R(m)}, ${imm(i5 || 32)}`);
    case 3: return L((h >> 9 & 1 ? 'sub' : 'add') + s, `${R(d)}, ${R(m)}, ${h >> 10 & 1 ? imm(n6) : R(n6)}`);
    case 4: return L('mov' + s, `${R(r8)}, ${imm(i8)}`); case 5: return L('cmp', `${R(r8)}, ${imm(i8)}`); case 6: return L('add' + s, `${R(r8)}, ${imm(i8)}`); case 7: return L('sub' + s, `${R(r8)}, ${imm(i8)}`);
    case 8: {
      if (h < 0x4400) { const o = ['and', 'eor', 'lsl', 'lsr', 'asr', 'adc', 'sbc', 'ror', 'tst', 'rsb', 'cmp', 'cmn', 'orr', 'mul', 'bic', 'mvn'][h >> 6 & 15], ns = ['tst', 'cmp', 'cmn'].includes(o); return L(o + (ns ? '' : s), o === 'rsb' ? `${R(d)}, ${R(m)}, #0` : o === 'mul' ? `${R(d)}, ${R(m)}, ${R(d)}` : `${R(d)}, ${R(m)}`); }
      const D = d | h >> 4 & 8, M = h >> 3 & 15; switch (h >> 8 & 3) { case 0: return L('add', `${R(D)}, ${R(M)}`); case 1: return L('cmp', `${R(D)}, ${R(M)}`); case 2: return h === 0x46C0 ? { t: 'nop' } : L('mov', `${R(D)}, ${R(M)}`); default: return L(h & 128 ? 'blx' : 'bx', R(M)); }
    }
    case 9: { const a = (pc + 4 & ~3) + i8 * 4; return { t: `ldr ${R(r8)}, [pc, #${i8 * 4}]`, a: a >>> 0 }; }
    case 10: case 11: return L(['str', 'strh', 'strb', 'ldrsb', 'ldr', 'ldrh', 'ldrb', 'ldrsh'][h >> 9 & 7], `${R(d)}, [${R(m)}, ${R(n6)}]`);
  }
  const mem = (o, k) => L(o, `${R(d)}, [${R(m)}, ${imm(i5 * k)}]`), op = h >> 11;
  if (op === 12) return mem('str', 4); if (op === 13) return mem('ldr', 4); if (op === 14) return mem('strb', 1); if (op === 15) return mem('ldrb', 1); if (op === 16) return mem('strh', 2); if (op === 17) return mem('ldrh', 2);
  if (op === 18 || op === 19) return L(op === 18 ? 'str' : 'ldr', `${R(r8)}, [sp, ${imm(i8 * 4)}]`);
  if (op === 20) return { t: `add ${R(r8)}, pc, ${imm(i8 * 4)}`, a: (pc + 4 & ~3) + i8 * 4 >>> 0 }; if (op === 21) return L('add', `${R(r8)}, sp, ${imm(i8 * 4)}`);
  if (op === 22 || op === 23) {
    if ((h & 0xFF00) === 0xB000) return L(h & 128 ? 'sub' : 'add', `sp, ${imm((h & 127) * 4)}`);
    if ((h & 0xF500) === 0xB100) { const a = pc + 4 + ((h >> 3 & 31) << 1 | (h >> 9 & 1) << 6); return { t: `${h & 0x800 ? 'cbnz' : 'cbz'} ${R(d)}, ${x8(a)}`, a }; }
    if ((h & 0xFF00) === 0xB200) return L(['sxth', 'sxtb', 'uxth', 'uxtb'][h >> 6 & 3], `${R(d)}, ${R(m)}`);
    if ((h & 0xFE00) === 0xB400) return L('push', lista(h & 255 | (h & 256) << 6)); if ((h & 0xFE00) === 0xBC00) return L('pop', lista(h & 255 | (h & 256) << 7));
    if ((h & 0xFFE8) === 0xB660) return L(h & 16 ? 'cpsid' : 'cpsie', (h & 2 ? 'i' : '') + (h & 1 ? 'f' : ''));
    if ((h & 0xFF00) === 0xBA00 && (h >> 6 & 3) !== 2) return L(['rev', 'rev16', '', 'revsh'][h >> 6 & 3], `${R(d)}, ${R(m)}`);
    if ((h & 0xFF00) === 0xBE00) return L('bkpt', '0x' + i8.toString(16).padStart(4, '0'));
    if ((h & 0xFF00) === 0xBF00) { if (h & 15) { const c = h >> 4 & 15; let t = 'it', k = h & 15; for (let i = 3; i > 0 && k & (1 << i) - 1; i--) t += (k >> i & 1) === (c & 1) ? 't' : 'e'; return { t: `${t} ${CC[c] || 'al'}`, it: [c, k] }; } return { t: ['nop', 'yield', 'wfe', 'wfi', 'sev'][h >> 4 & 15] || 'nop' }; }
    return null;
  }
  if (op === 24) return L('stmia', `${R(r8)}!, ${lista(i8)}`); if (op === 25) return L('ldmia', `${R(r8)}${i8 >> r8 & 1 ? '' : '!'}, ${lista(i8)}`);
  if (op === 26 || op === 27) { const c = h >> 8 & 15; if (c === 14) return L('udf', '#' + i8); if (c === 15) return L('svc', String(i8)); const a = pc + 4 + se(i8, 8) * 2 >>> 0; return { t: `b${CC[c]}.n ${x8(a)}`, a }; }
  if (op === 28) { const a = pc + 4 + se(h & 2047, 11) * 2 >>> 0; return { t: `b.n ${x8(a)}`, a }; }
  return null;
}
const espandi = i12 => { const b = i12 & 255; switch (i12 >> 8) { case 0: return b; case 1: return (b << 16 | b) >>> 0; case 2: return (b << 24 | b << 8) >>> 0; case 3: return (b << 24 | b << 16 | b << 8 | b) >>> 0; } const r = i12 >> 7, v = 128 | i12 & 127; return (v >>> r | v << 32 - r) >>> 0; };
const spost = (ty, n) => ty === 0 && !n ? '' : ty === 3 && !n ? ', rrx' : `, ${SH[ty]} #${n || 32}`;
function lungaD(a, b, pc) {
  const n = a & 15, d = b >> 8 & 15, t = b >> 12, m = b & 15, R = i => RN[i], L = (o, x, k) => ({ t: `${o} ${x}`, a: k });
  const op1 = a >> 11 & 3, op2 = a >> 4 & 127;
  if ((a & 0xEC00) === 0xEC00) return fpu(a, b, pc);
  if (op1 === 1) {
    if ((op2 & 0x64) === 0) { const w = a & 32 ? '!' : '', l = a & 16; if (n === 13 && w && ((l && (a & 0x180) === 0x80) || (!l && (a & 0x180) === 0x100))) return L(l ? 'ldmia.w' : 'stmdb', `sp!, ${lista(b)}`); return L((l ? 'ldm' : 'stm') + ((a & 0x180) === 0x80 ? 'ia' : 'db') + '.w', `${R(n)}${w}, ${lista(b)}`); }
    if ((op2 & 0x64) === 4) {
      const o = b & 255;
      if ((op2 & 0x7f) === 0x4 || (op2 & 0x7f) === 0x5) return op2 & 1 ? L('ldrex', `${R(t)}, [${R(n)}${o ? ', #' + o * 4 : ''}]`) : L('strex', `${R(d)}, ${R(t)}, [${R(n)}${o ? ', #' + o * 4 : ''}]`);
      if ((op2 & 0x7f) === 0xc || (op2 & 0x7f) === 0xd) { const k = b >> 4 & 15; if (op2 & 1) { if (k < 2) return L(k ? 'tbh' : 'tbb', `[${R(n)}, ${R(m)}${k ? ', lsl #1' : ''}]`); return L(k === 4 ? 'ldrexb' : 'ldrexh', `${R(t)}, [${R(n)}]`); } return L(k === 4 ? 'strexb' : 'strexh', `${R(m)}, ${R(t)}, [${R(n)}]`); }
      const s = a & 128 ? '#' : '#-', k = o * 4, nm = a & 16 ? 'ldrd' : 'strd', i = k || !(a & 128) ? `, ${s}${k}` : '';
      return L(nm, `${R(t)}, ${R(d)}, [${R(n)}` + (!(a & 256) ? `], ${s}${k}` : i + ']' + (a & 32 ? '!' : '')));
    }
    if (op2 & 0x20 && !(op2 & 0x40)) {
      const o = a >> 5 & 15, S = a & 16 ? 's' : '', i = (b >> 12 & 7) << 2 | b >> 6 & 3, ty = b >> 4 & 3, sh = spost(ty, i);
      if (o === 0 && d === 15 && S) return L('tst.w', `${R(n)}, ${R(m)}${sh}`); if (o === 4 && d === 15 && S) return L('teq', `${R(n)}, ${R(m)}${sh}`); if (o === 8 && d === 15 && S) return L('cmn.w', `${R(n)}, ${R(m)}${sh}`); if (o === 13 && d === 15 && S) return L('cmp.w', `${R(n)}, ${R(m)}${sh}`);
      if (o === 2 && n === 15) return i || ty === 3 ? ty === 3 && !i ? L('rrx' + S, `${R(d)}, ${R(m)}`) : L(`${SH[ty]}${S}.w`, `${R(d)}, ${R(m)}, #${i || 32}`) : ty ? L(`${SH[ty]}${S}.w`, `${R(d)}, ${R(m)}, #32`) : L(`mov${S}.w`, `${R(d)}, ${R(m)}`);
      if (o === 3 && n === 15) return L(`mvn${S}.w`, `${R(d)}, ${R(m)}${sh}`); if (o === 6) return L(b & 32 ? 'pkhtb' : 'pkhbt', `${R(d)}, ${R(n)}, ${R(m)}${sh}`);
      const N = { 0: 'and', 1: 'bic', 2: 'orr', 3: 'orn', 4: 'eor', 8: 'add', 10: 'adc', 11: 'sbc', 13: 'sub', 14: 'rsb' }[o]; if (N) return L(N + S + (N === 'orn' || N === 'rsb' ? '' : '.w'), `${R(d)}, ${R(n)}, ${R(m)}${sh}`);
    }
    return null;
  }
  if (op1 === 2 && !(b & 0x8000)) {
    const i12 = (a >> 10 & 1) << 11 | (b >> 12 & 7) << 8 | b & 255;
    if (!(a & 0x200)) {
      const o = a >> 5 & 15, S = a & 16 ? 's' : '', v = espandi(i12), i = '#' + v; if (d === 15 && S && { 0: 1, 4: 1, 8: 1, 13: 1 }[o]) return L({ 0: 'tst.w', 4: 'teq', 8: 'cmn.w', 13: 'cmp.w' }[o], `${R(n)}, ${i}`);
      if (o === 2 && n === 15) return L(`mov${S}.w`, `${R(d)}, ${i}`); if (o === 3 && n === 15) return L(`mvn${S}.w`, `${R(d)}, ${i}`);
      const N = { 0: 'and', 1: 'bic', 2: 'orr', 3: 'orn', 4: 'eor', 8: 'add', 10: 'adc', 11: 'sbc', 13: 'sub', 14: 'rsb' }[o]; return N ? L(N + S + (N === 'orn' || (N === 'rsb' && 0) ? '' : '.w'), `${R(d)}, ${R(n)}, ${i}`) : null;
    }
    const o = a >> 4 & 31, lsb = (b >> 12 & 7) << 2 | b >> 6 & 3, w = b & 31;
    if (o === 0 || o === 10) return n === 15 ? L(o ? 'subw' : 'addw', `${R(d)}, pc, #${i12}`, (pc + 4 & ~3) + (o ? -i12 : i12) >>> 0) : L(o ? 'subw' : 'addw', `${R(d)}, ${R(n)}, #${i12}`);
    if (o === 4 || o === 12) return L(o === 4 ? 'movw' : 'movt', `${R(d)}, #${n << 12 | i12}`);
    if (o === 22) return n === 15 ? L('bfc', `${R(d)}, #${lsb}, #${w - lsb + 1}`) : L('bfi', `${R(d)}, ${R(n)}, #${lsb}, #${w - lsb + 1}`); if (o === 20 || o === 28) return L(o === 20 ? 'sbfx' : 'ubfx', `${R(d)}, ${R(n)}, #${lsb}, #${w + 1}`);
    if ((o & 0x15) === 0x10) { const u = o & 8 ? 'usat' : 'ssat', k = o & 8 ? 0 : 1; if (o & 2 && !lsb) return L(u + '16', `${R(d)}, #${(b & 15) + k}, ${R(n)}`); return L(u, `${R(d)}, #${w + k}, ${R(n)}${o & 2 ? ', asr #' + (lsb || 32) : lsb ? ', lsl #' + lsb : ''}`); }
    return null;
  }
  if (op1 === 2) {
    const S = a >> 10 & 1, J1 = b >> 13 & 1, J2 = b >> 11 & 1;
    if ((b & 0x5000) === 0) {
      const c = a >> 6 & 15; if (c < 14) { const o = se(S << 20 | J2 << 19 | J1 << 18 | (a & 63) << 12 | (b & 2047) << 1, 21), k = pc + 4 + o >>> 0; return L(`b${CC[c]}.w`, x8(k), k); }
      const o = a >> 4 & 127; if (o === 0x38 || o === 0x39) { const r = sys[b & 255] || '?'; return L('msr', `${(b & 255) < 4 ? ('CPSR_' + (b & 0x800 ? 'f' : '') + (b & 0x400 ? 's' : '')) : r}, ${R(n)}`); } if (o === 0x3e || o === 0x3f) return L('mrs', `${R(d)}, ${(b & 255) === 0 ? 'CPSR' : sys[b & 255] || '?'}`);
      if (o === 0x3b) { const k = b >> 4 & 15, z = m === 15 ? 'sy' : '#' + m; return k === 2 ? { t: 'clrex' } : L({ 4: 'dsb', 5: 'dmb', 6: 'isb' }[k] || '?', z); } if (o === 0x3a) return { t: ['nop', 'yield', 'wfe', 'wfi', 'sev'][b & 255] + '.w' }; if (o === 0x7f) return L('udf.w', '#' + ((a & 15) << 12 | b & 4095)); return null;
    }
    const I1 = J1 ^ S ^ 1, I2 = J2 ^ S ^ 1, o = se(S << 24 | I1 << 23 | I2 << 22 | (a & 1023) << 12 | (b & 2047) << 1, 25), k = pc + 4 + o >>> 0; return L(b & 0x4000 ? 'bl' : 'b.w', x8(k), k);
  }
  if ((op2 & 0x60) === 0) {                                               // accessi alla memoria
    const s = a >> 5 & 3, l = a & 16, sg = a & 256; if (s === 3) return null; const nm = (l ? 'ldr' : 'str') + (sg ? 's' : '') + ['b', 'h', ''][s];
    if (n === 15 && l) { const k = (pc + 4 & ~3) + (a & 128 ? b & 4095 : -(b & 4095)) >>> 0; return L(nm + '.w', `${R(t)}, [pc, #${a & 128 ? '' : '-'}${b & 4095}]`, k); }
    const N = l && t === 15 && s !== 2 ? 'pld' : nm; if (a & 128) return L(nm + '.w', `${R(t)}, [${R(n)}${b & 4095 ? ', #' + (b & 4095) : ''}]`);
    const i = b & 255; if (!(b & 0x800)) return b & 0x7C0 ? null : L(nm + '.w', `${R(t)}, [${R(n)}, ${R(m)}${b >> 4 & 3 ? ', lsl #' + (b >> 4 & 3) : ''}]`);
    const P = b & 0x400, U = b & 0x200, W = b & 0x100, q = `#${U ? '' : '-'}${i}`; if (P && U && !W) return L(nm + 't', `${R(t)}, [${R(n)}${i ? ', #' + i : ''}]`); if (n === 13 && l && !P && U && W && i === 4) return L(nm + '.w', `${R(t)}, [sp], #4`);
    return P ? L(nm + (W ? '.w' : '.w'), `${R(t)}, [${R(n)}, ${q}]${W ? '!' : ''}`) : L(nm + '.w', `${R(t)}, [${R(n)}], ${q}`);
  }
  if ((op2 & 0x70) === 0x20) {                                            // registro con registro
    const o = a >> 4 & 15, q = b >> 4 & 15;
    if (!(q & 8) && (b & 0xF000) === 0xF000 && o < 8 && !(q & 7)) return L(`${SH[o >> 1]}${o & 1 ? 's' : ''}.w`, `${R(d)}, ${R(n)}, ${R(m)}`);
    if (q & 8 && o < 6 && (b & 0xF000) === 0xF000) { const N = ['sxth', 'uxth', 'sxtb16', 'uxtb16', 'sxtb', 'uxtb'][o], r = b >> 4 & 3, ro = r ? ', ror #' + r * 8 : ''; return n === 15 ? L(N + (o === 2 || o === 3 ? '' : '.w'), `${R(d)}, ${R(m)}${ro}`) : L(N.slice(0, 3) + 'a' + N.slice(3), `${R(d)}, ${R(n)}, ${R(m)}${ro}`); }
    if (o >= 8 && !(q & 8)) { const P = ['s', 'q', 'sh', '', 'u', 'uq', 'uh'][q], N = { 9: 'add16', 10: 'asx', 14: 'sax', 13: 'sub16', 8: 'add8', 12: 'sub8' }[o]; return P !== undefined && P !== '' && N ? L(P + N, `${R(d)}, ${R(n)}, ${R(m)}`) : null; }
    if (o >= 8 && (q & 12) === 8) { const z = q & 3; if (o === 8) return L(['qadd', 'qdadd', 'qsub', 'qdsub'][z], `${R(d)}, ${R(m)}, ${R(n)}`); if (o === 9) return L(['rev.w', 'rev16.w', 'rbit', 'revsh.w'][z], `${R(d)}, ${R(m)}`); if (o === 10 && !z) return L('sel', `${R(d)}, ${R(n)}, ${R(m)}`); if (o === 11 && !z) return L('clz', `${R(d)}, ${R(m)}`); }
    return null;
  }
  if ((op2 & 0x78) === 0x30) {                                            // moltiplicazioni a 32 bit
    const o = a >> 4 & 7, z = b >> 4 & 3, A = t !== 15 ? ', ' + R(t) : '', x = i => i ? 't' : 'b', tre = `${R(d)}, ${R(n)}, ${R(m)}`;
    if (o === 0) return z === 1 ? L('mls', `${tre}, ${R(t)}`) : A ? L('mla', tre + A) : L('mul.w', tre); if (o === 1) return L((A ? 'smla' : 'smul') + x(z >> 1) + x(z & 1), tre + A); if (o === 2) return L((A ? 'smlad' : 'smuad') + (z ? 'x' : ''), tre + A); if (o === 3) return L((A ? 'smlaw' : 'smulw') + x(z), tre + A); if (o === 4) return L((A ? 'smlsd' : 'smusd') + (z ? 'x' : ''), tre + A); if (o === 5) return L((A ? 'smmla' : 'smmul') + (z ? 'r' : ''), tre + A); if (o === 6) return L('smmls' + (z ? 'r' : ''), tre + A); return L(A ? 'usada8' : 'usad8', tre + A);
  }
  if ((op2 & 0x78) === 0x38) {
    const o = a >> 4 & 7, z = b >> 4 & 15, q = `${R(t)}, ${R(d)}, ${R(n)}, ${R(m)}`, tre = `${R(d)}, ${R(n)}, ${R(m)}`, x = i => i ? 't' : 'b';
    if (o === 0 && !z) return L('smull', q); if (o === 1 && z === 15) return L('sdiv', tre); if (o === 2 && !z) return L('umull', q); if (o === 3 && z === 15) return L('udiv', tre); if (o === 4) { if (!z) return L('smlal', q); if ((z & 12) === 8) return L('smlal' + x(z >> 1 & 1) + x(z & 1), q); if ((z & 14) === 12) return L('smlald' + (z & 1 ? 'x' : ''), q); } if (o === 5 && (z & 14) === 12) return L('smlsld' + (z & 1 ? 'x' : ''), q); if (o === 6) { if (!z) return L('umlal', q); if (z === 6) return L('umaal', q); }
  }
  return null;
}
function fpu(a, b, pc) {
  const cp = b >> 8 & 15; if (cp !== 10 && cp !== 11) return null; const dp = cp === 11;
  const D = a >> 6 & 1, N = b >> 7 & 1, M = b >> 5 & 1, vd = b >> 12, vn = a & 15, vm = b & 15, sd = 's' + (vd << 1 | D), sn = 's' + (vn << 1 | N), sm = 's' + (vm << 1 | M), dd = 'd' + (D << 4 | vd), R = i => RN[i], L = (o, x, k) => ({ t: `${o} ${x}`, a: k });
  if ((a & 0xFE00) === 0xEC00) {
    if ((a & 0x1E0) === 0x40) return L('vmov', dp ? (a & 16 ? `${R(vd)}, ${R(vn)}, d${M << 4 | vm}` : `d${M << 4 | vm}, ${R(vd)}, ${R(vn)}`) : (a & 16 ? `${R(vd)}, ${R(vn)}, ${sm}, s${(vm << 1 | M) + 1}` : `${sm}, s${(vm << 1 | M) + 1}, ${R(vd)}, ${R(vn)}`));
  }
  if ((a & 0xFE00) === 0xEC00 || (a & 0xFF00) === 0xED00) {
    const P = a & 256, U = a & 128, W = a & 32, l = a & 16, i = b & 255;
    if (P && !W) { const o = `${dp ? dd : sd}, [${R(vn)}${i || !U ? `, #${U ? '' : '-'}${i * 4}` : ''}]`; return L(l ? 'vldr' : 'vstr', o, vn === 15 ? (pc + 4 & ~3) + (U ? i * 4 : -i * 4) >>> 0 : undefined); }
    const k = dp ? i >> 1 : i, s0 = dp ? D << 4 | vd : vd << 1 | D, z = dp ? 'd' : 's', q = k > 1 ? `{${z}${s0}-${z}${s0 + k - 1}}` : `{${z}${s0}}`; if (vn === 13 && W && ((l && !P && U) || (!l && P && !U))) return L(l ? 'vpop' : 'vpush', q); return L((l ? 'vldm' : 'vstm') + (P ? 'db' : 'ia'), `${R(vn)}${W ? '!' : ''}, ${q}`);
  }
  if ((a & 0xFF00) !== 0xEE00) return null;
  if (b & 16) { const o = a >> 5 & 7, l = a & 16; if (!o && !dp) return L('vmov', l ? `${R(vd)}, ${sn}` : `${sn}, ${R(vd)}`); if (o === 7) return l ? L('vmrs', `${vd === 15 ? 'APSR_nzcv' : R(vd)}, fpscr`) : L('vmsr', `fpscr, ${R(vd)}`); if (dp && !(o & 2 << 1)) return L('vmov.32', l ? `${R(vd)}, d${N << 4 | vn}[${o & 1}]` : `d${N << 4 | vn}[${o & 1}], ${R(vd)}`); return null; }
  if (dp) return null;
  const o = (a >> 7 & 1) << 2 | a >> 4 & 3, q = b >> 6 & 1, tre = `${sd}, ${sn}, ${sm}`;
  if (o === 0) return L(q ? 'vmls.f32' : 'vmla.f32', tre); if (o === 1) return L(q ? 'vnmla.f32' : 'vnmls.f32', tre); if (o === 2) return L(q ? 'vnmul.f32' : 'vmul.f32', tre); if (o === 3) return L(q ? 'vsub.f32' : 'vadd.f32', tre); if (o === 4) return L('vdiv.f32', tre); if (o === 5) return L(q ? 'vfnma.f32' : 'vfnms.f32', tre); if (o === 6) return L(q ? 'vfms.f32' : 'vfma.f32', tre);
  if (!q) { const i = vn << 4 | vm, e = (i >> 6 & 1 ? -4 : 0) + (i >> 4 & 3) + (i >> 6 & 1 ? 1 : 1), v = (16 + (i & 15)) / 16 * 2 ** ((i >> 6 & 1 ? (i >> 4 & 3) - 3 : (i >> 4 & 3) + 1)) * (i >> 7 ? -1 : 1); return { t: `vmov.f32 ${sd}, #${i}`, v }; }
  const T = b >> 7 & 1, due = `${sd}, ${sm}`;
  switch (vn) {
    case 0: return L(T ? 'vabs.f32' : 'vmov.f32', due); case 1: return L(T ? 'vsqrt.f32' : 'vneg.f32', due); case 2: return L(T ? 'vcvtt.f32.f16' : 'vcvtb.f32.f16', due); case 3: return L(T ? 'vcvtt.f16.f32' : 'vcvtb.f16.f32', due); case 4: return L(T ? 'vcmpe.f32' : 'vcmp.f32', due); case 5: return L(T ? 'vcmpe.f32' : 'vcmp.f32', `${sd}, #0.0`);
    case 6: return L(T ? 'vrintz.f32' : 'vrintr.f32', due); case 7: return T ? null : L('vrintx.f32', due); case 8: return L(T ? 'vcvt.f32.s32' : 'vcvt.f32.u32', due); case 12: return L(T ? 'vcvt.u32.f32' : 'vcvtr.u32.f32', due); case 13: return L(T ? 'vcvt.s32.f32' : 'vcvtr.s32.f32', due);
    case 10: case 11: case 14: case 15: { const u = vn & 1 ? 'u' : 's', z = T ? 32 : 16, f = z - (vm << 1 | M); return L(vn < 12 ? `vcvt.f32.${u}${z}` : `vcvt.${u}${z}.f32`, `${sd}, ${sd}, #${f}`); }
  }
  return null;
}
export function disassembla(h1, h2, pc, it = false) {
  if (!lunga(h1)) { const r = corta(h1, pc, it); return r ? { n: 2, ...r } : { n: 2, t: `.short 0x${h1.toString(16).padStart(4, '0')}` }; }
  const r = lungaD(h1, h2, pc); return r ? { n: 4, ...r } : { n: 4, t: `.word 0x${h2.toString(16).padStart(4, '0')}${h1.toString(16).padStart(4, '0')}` };
}
// tutte le istruzioni di una funzione: [{ ind, n, hex, t, a }]; dato(ind) dice se lì ci sono costanti e non istruzioni
export function elenco(leggi16, da, a, dato = () => false) {
  const out = []; let c = -1, k = 0;
  for (let p = da; p < a;) {
    if (dato(p)) { const w = (leggi16(p) | leggi16(p + 2) << 16) >>> 0, n = p & 3 || a - p < 4 ? 2 : 4; out.push({ ind: p, n, dato: true, t: n === 4 ? '.word 0x' + w.toString(16).padStart(8, '0') : '.short 0x' + (w & 65535).toString(16).padStart(4, '0') }); p += n; continue; }
    const h1 = leggi16(p), h2 = leggi16(p + 2), r = disassembla(h1, h2, p, k > 0); let t = r.t;
    if (r.it) { c = r.it[0]; k = r.it[1] & 7 ? r.it[1] & 3 ? r.it[1] & 1 ? 4 : 3 : 2 : 1; out.push({ ind: p, ...r }); p += 2; let q = r.it[1]; elenco.m = []; for (let i = 0; i < k; i++) elenco.m.push(i ? CC[c & 14 | q >> 4 - i & 1] : CC[c]); continue; }
    if (k > 0) { const m = elenco.m.shift(), [o, ...z] = t.split(' '), [b, ...s] = o.split('.'); t = [[b + m, ...s].join('.'), ...z].join(' '); k--; }
    out.push({ ind: p, ...r, t }); p += r.n;
  }
  return out;
}
