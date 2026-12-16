import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { buildPixBrCode } from '../src/pix.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const qrScriptPath = path.resolve(__dirname, '../public/assets/qr.js');
const qrSource = readFileSync(qrScriptPath, 'utf8');

function loadNailQr(extraGlobals = {}) {
  const sandbox = {
    window: {},
    TextEncoder,
    Uint8Array,
    Array,
    Math,
    Number,
    String,
    Error,
    Infinity,
    ...extraGlobals,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(qrSource, sandbox, { filename: 'qr.js' });
  return sandbox.window.NailQr;
}

// Decodificador independente ISO/IEC 18004 para provar matematicamente que a matriz QR é válida e legível.
function decodeAndVerifyQr(qr) {
  const { version, ecLevel, mask, size, modules } = qr;
  expect(size).toBe(17 + version * 4);
  expect(modules.length).toBe(size);
  for (let r = 0; r < size; r++) expect(modules[r].length).toBe(size);

  // 1. Verifica os 3 finder patterns (7x7) e separadores brancos
  const checkFinder = (top, left) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expected =
          r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        expect(modules[top + r][left + c]).toBe(expected);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, size - 7);
  checkFinder(size - 7, 0);

  // 2. Verifica timing patterns (linha 6 e coluna 6)
  for (let i = 8; i < size - 8; i++) {
    expect(modules[6][i]).toBe(i % 2 === 0);
    expect(modules[i][6]).toBe(i % 2 === 0);
  }

  // 3. Verifica módulo escuro fixo
  expect(modules[size - 8][8]).toBe(true);

  // 4. Lê e valida ambas as cópias de Format Information (BCH(15,5) + máscara 0x5412)
  let fmt1 = 0;
  const fmt1Coords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (const [r, c] of fmt1Coords) fmt1 = (fmt1 << 1) | (modules[r][c] ? 1 : 0);

  let fmt2 = 0;
  for (let r = size - 1; r >= size - 7; r--) fmt2 = (fmt2 << 1) | (modules[r][8] ? 1 : 0);
  for (let c = size - 8; c <= size - 1; c++) fmt2 = (fmt2 << 1) | (modules[8][c] ? 1 : 0);

  expect(fmt1).toBe(fmt2);
  const unmaskedFmt = fmt1 ^ 0x5412;
  // Verifica resto BCH(15,5) === 0
  let rem = unmaskedFmt;
  for (let shift = 4; shift >= 0; shift--) {
    if ((rem >>> (shift + 10)) & 1) rem ^= 0x537 << shift;
  }
  expect(rem).toBe(0);
  const fmtData = unmaskedFmt >>> 10;
  const decodedEc = fmtData >>> 3;
  const decodedMask = fmtData & 7;
  expect(decodedEc).toBe(ecLevel === 'L' ? 1 : 0);
  expect(decodedMask).toBe(mask);

  // 5. Se version >= 7, verifica ambas as cópias de Version Information (BCH(18,6))
  if (version >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      if (modules[a][b]) v1 |= 1 << i;
      if (modules[b][a]) v2 |= 1 << i;
    }
    expect(v1).toBe(v2);
    expect(v1 >>> 12).toBe(version);
    let vrem = v1;
    for (let shift = 5; shift >= 0; shift--) {
      if ((vrem >>> (shift + 12)) & 1) vrem ^= 0x1F25 << shift;
    }
    expect(vrem).toBe(0);
  }

  // 6. Reconstrói mapa de módulos funcionais para extrair codewords
  const isFn = Array.from({ length: size }, () => Array(size).fill(false));
  const markRect = (r0, c0, r1, c1) => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) isFn[r][c] = true;
    }
  };
  markRect(0, 0, 8, 8);
  markRect(0, size - 8, 8, size - 1);
  markRect(size - 8, 0, size - 1, 8);
  const alignPos = loadNailQr()._ALIGNMENT_POS[version - 1];
  for (const ar of alignPos) {
    for (const ac of alignPos) {
      if (isFn[ar][ac]) continue;
      markRect(ar - 2, ac - 2, ar + 2, ac + 2);
    }
  }
  for (let i = 0; i < size; i++) {
    isFn[6][i] = true;
    isFn[i][6] = true;
  }
  if (version >= 7) {
    markRect(0, size - 11, 5, size - 9);
    markRect(size - 11, 0, size - 9, 5);
  }

  const maskBit = (p, r, c) => {
    switch (p) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  };

  const bits = [];
  let dir = -1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const row = dir === -1 ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (isFn[row][c]) continue;
        let bit = modules[row][c];
        if (maskBit(mask, row, c)) bit = !bit;
        bits.push(bit ? 1 : 0);
      }
    }
    dir = -dir;
  }

  const cwCount = Math.floor(bits.length / 8);
  const codewords = [];
  for (let i = 0; i < cwCount; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    codewords.push(b);
  }

  // 7. De-interleave e verifica síndrome Reed-Solomon === 0 em cada bloco!
  const api = loadNailQr();
  const spec = (ecLevel === 'L' ? api._RS_BLOCKS_L : api._RS_BLOCKS_M)[version - 1];
  const blocks = [];
  for (let i = 0; i < spec.length; i += 3) {
    for (let j = 0; j < spec[i]; j++) {
      blocks.push({ total: spec[i + 1], data: spec[i + 2], ec: spec[i + 1] - spec[i + 2] });
    }
  }
  const maxData = Math.max(...blocks.map((b) => b.data));
  const maxEc = Math.max(...blocks.map((b) => b.ec));
  const dBlocks = blocks.map(() => []);
  const eBlocks = blocks.map(() => []);
  let cursor = 0;
  for (let i = 0; i < maxData; i++) {
    for (let r = 0; r < blocks.length; r++) {
      if (i < blocks[r].data) dBlocks[r].push(codewords[cursor++]);
    }
  }
  for (let i = 0; i < maxEc; i++) {
    for (let r = 0; r < blocks.length; r++) {
      if (i < blocks[r].ec) eBlocks[r].push(codewords[cursor++]);
    }
  }
  expect(cursor).toBe(codewords.length);

  // Tabelas GF(256) para checagem de síndrome RS
  const exp = new Array(512);
  const log = new Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11D;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : exp[log[a] + log[b]]);

  for (let r = 0; r < blocks.length; r++) {
    const fullBlock = [...dBlocks[r], ...eBlocks[r]];
    for (let s = 0; s < blocks[r].ec; s++) {
      let evalVal = 0;
      const root = exp[s];
      for (const coef of fullBlock) {
        evalVal = gfMul(evalVal, root) ^ coef;
      }
      expect(evalVal).toBe(0);
    }
  }

  // 8. Decodifica payload Byte mode + UTF-8
  const dataBytes = dBlocks.flat();
  const dataBits = [];
  for (const b of dataBytes) {
    for (let k = 7; k >= 0; k--) dataBits.push((b >>> k) & 1);
  }
  let pos = 0;
  const readBits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | dataBits[pos++];
    return v;
  };
  expect(readBits(4)).toBe(4); // Modo Byte
  const len = readBits(version < 10 ? 8 : 16);
  const payloadBytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) payloadBytes[i] = readBits(8);
  return new TextDecoder().decode(payloadBytes);
}

describe('Gerador local de QR Code (worker/public/assets/qr.js)', () => {
  it('valida matematicamente todas as 80 entradas RS (versões 1–40, níveis M e L)', () => {
    const NailQr = loadNailQr();
    for (let v = 1; v <= 40; v++) {
      const size = 17 + 4 * v;
      const alignCount = NailQr._ALIGNMENT_POS[v - 1].length;
      const alignModules =
        v === 1 ? 0 : (alignCount * alignCount - 3) * 25 - 2 * (alignCount - 2) * 5;
      const fnModules = 192 + 2 * (size - 16) + 31 + (v >= 7 ? 36 : 0) + alignModules;
      const expectedCodewords = Math.floor((size * size - fnModules) / 8);

      for (const table of [NailQr._RS_BLOCKS_M, NailQr._RS_BLOCKS_L]) {
        const spec = table[v - 1];
        let totalCw = 0;
        for (let i = 0; i < spec.length; i += 3) {
          totalCw += spec[i] * spec[i + 1];
        }
        expect(totalCw).toBe(expectedCodewords);
      }
    }
  });

  it('gera e decodifica com 100% de fidelidade URL longa do estúdio', () => {
    const NailQr = loadNailQr();
    const url = 'https://nail-studio-pro.nail-studio-pro-worker.workers.dev/Pagina_Cliente.html?s=st_abcdef123456';
    const qr = NailQr.encode(url);
    expect(qr.ecLevel).toBe('M');
    expect(decodeAndVerifyQr(qr)).toBe(url);
  });

  it('gera e decodifica Pix BR Code (140–240+ chars) com UUID, celular e acentos sem estourar', () => {
    const NailQr = loadNailQr();
    const pixUuid = buildPixBrCode(
      '123e4567-e89b-12d3-a456-426614174000',
      'Studio Beleza & Unhas São Paulo',
      'São José dos Campos',
      189.9,
      'NSP20260410ABCD'
    );
    expect(pixUuid.length).toBeGreaterThanOrEqual(110);
    expect(decodeAndVerifyQr(NailQr.encode(pixUuid))).toBe(pixUuid);

    const pixPhone = buildPixBrCode(
      '(11) 98765-4321',
      'Camila Nails Design Ltda',
      'Ribeirão Preto',
      75.5,
      'AG12345'
    );
    expect(decodeAndVerifyQr(NailQr.encode(pixPhone))).toBe(pixPhone);

    // Testa explicitamente a faixa problemática do qrcodejs (140 a 240+ bytes) incluindo UTF-8 com acentos
    for (const targetLen of [140, 180, 192, 200, 213, 214, 220, 240, 350]) {
      const base = '00020126580014br.gov.bcb.pix0136123e4567-e89b-12d3-a456-4266141740005204000053039865406150.005802BR5925STUDIO NAILS SÃO PAULO6015SAO PAULO62150511NSP20260410';
      const payload = (base + 'X'.repeat(400)).slice(0, targetLen);
      const qr = NailQr.encode(payload);
      expect(decodeAndVerifyQr(qr)).toBe(payload);
    }
  });

  it('faz fallback automático de nível M para L em payloads muito longos (>2331 bytes)', () => {
    const NailQr = loadNailQr();
    const huge = 'PIX:'.concat('A'.repeat(2400));
    const qr = NailQr.encode(huge);
    expect(qr.ecLevel).toBe('L');
    expect(qr.version).toBe(36);
    expect(decodeAndVerifyQr(qr)).toBe(huge);
  });

  it('funciona com fallback UTF-8 manual mesmo quando TextEncoder não existe (WebView antigo)', () => {
    const NailQr = loadNailQr({ TextEncoder: undefined });
    const text = 'Studio São Paulo — Unhas & Spa 💅 https://nail-studio-pro.workers.dev/?s=st_abc123';
    const qr = NailQr.encode(text);
    expect(decodeAndVerifyQr(qr)).toBe(text);
  });

  it('renderiza <canvas> nítido com quiet zone de 4 módulos e retorna { ok, canvas, dataUrl }', () => {
    const rects = [];
    const createdCanvas = {
      width: 0,
      height: 0,
      style: { cssText: '' },
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      getContext(type) {
        if (type !== '2d') return null;
        return {
          imageSmoothingEnabled: true,
          fillStyle: '',
          fillRect(x, y, w, h) {
            rects.push({ fill: this.fillStyle, x, y, w, h });
          },
        };
      },
      toDataURL(mime) {
        return `data:${mime};base64,MOCK_PNG`;
      },
    };
    const fakeContainer = {
      firstChild: { stale: true },
      children: [{ stale: true }],
      removeChild() {
        this.children.shift();
        this.firstChild = this.children[0] || null;
      },
      appendChild(node) {
        this.children.push(node);
        this.firstChild = this.children[0];
      },
      ownerDocument: {
        createElement(tag) {
          expect(tag).toBe('canvas');
          return createdCanvas;
        },
      },
    };
    const fakeDocument = {
      getElementById(id) {
        return id === 'qrBox' ? fakeContainer : null;
      },
    };
    const NailQr = loadNailQr({ document: fakeDocument });

    const res = NailQr.render('qrBox', 'https://nail-studio-pro.workers.dev/Pagina_Cliente.html?s=st_123456', 180);
    expect(res.ok).toBe(true);
    expect(res.canvas).toBe(createdCanvas);
    expect(res.dataUrl).toBe('data:image/png;base64,MOCK_PNG');
    expect(createdCanvas.width).toBe(180);
    expect(createdCanvas.height).toBe(180);
    expect(createdCanvas.style.cssText).toContain('display:block');
    expect(createdCanvas.style.cssText).toContain('border-radius:10px');
    expect(fakeContainer.children).toEqual([createdCanvas]);

    // Primeiro retângulo é o fundo branco #ffffff cobrindo todo o canvas
    expect(rects[0]).toEqual({ fill: '#ffffff', x: 0, y: 0, w: 180, h: 180 });
    // Todos os módulos desenhados em #111827 respeitam quiet zone >= 4 módulos
    const darkRects = rects.slice(1);
    expect(darkRects.length).toBeGreaterThan(100);
    const modPx = darkRects[0].w;
    const minX = Math.min(...darkRects.map((r) => r.x));
    const minY = Math.min(...darkRects.map((r) => r.y));
    const maxRight = Math.max(...darkRects.map((r) => r.x + r.w));
    const maxBottom = Math.max(...darkRects.map((r) => r.y + r.h));
    expect(minX).toBeGreaterThanOrEqual(4 * modPx);
    expect(minY).toBeGreaterThanOrEqual(4 * modPx);
    expect(180 - maxRight).toBeGreaterThanOrEqual(4 * modPx);
    expect(180 - maxBottom).toBeGreaterThanOrEqual(4 * modPx);
    expect(darkRects.every((r) => r.fill === '#111827')).toBe(true);
  });
});
