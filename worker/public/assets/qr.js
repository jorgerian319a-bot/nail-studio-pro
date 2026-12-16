/**
 * Nail Studio Pro — Gerador local de QR Code (ISO/IEC 18004, versões 1–40, níveis M e L).
 * 100% autocontido, zero dependências externas, compatível com navegadores e Android WebView.
 *
 * API pública:
 *   window.NailQr = {
 *     render(containerEl, text, size = 180),
 *     encode(text, preferredEc = 'M')
 *   }
 */
(function (root) {
  'use strict';

  // Formato ISO/IEC 18004: L = 01 (1), M = 00 (0)
  var EC_FORMAT_BITS = { L: 1, M: 0 };

  // Posições dos padrões de alinhamento por versão (índice = version - 1)
  var ALIGNMENT_POS = [
    [],
    [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54],
    [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74],
    [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
    [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106],
    [6, 32, 58, 84, 110], [6, 30, 58, 86, 114], [6, 34, 62, 90, 118],
    [6, 26, 50, 74, 98, 122], [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130],
    [6, 30, 56, 82, 108, 134], [6, 34, 60, 86, 112, 138], [6, 30, 58, 86, 114, 142],
    [6, 34, 62, 90, 118, 146], [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154],
    [6, 28, 54, 80, 106, 132, 158], [6, 32, 58, 84, 110, 136, 162],
    [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170]
  ];

  // Tabela 9 da ISO/IEC 18004: [qtdBlocos1, total1, dados1, (opcional) qtdBlocos2, total2, dados2]
  var RS_BLOCKS_M = [
    [1, 26, 16], [1, 44, 28], [1, 70, 44], [2, 50, 32], [2, 67, 43],
    [4, 43, 27], [4, 49, 31], [2, 60, 38, 2, 61, 39], [3, 58, 36, 2, 59, 37], [4, 69, 43, 1, 70, 44],
    [1, 80, 50, 4, 81, 51], [6, 58, 36, 2, 59, 37], [8, 59, 37, 1, 60, 38], [4, 64, 40, 5, 65, 41],
    [5, 65, 41, 5, 66, 42], [7, 73, 45, 3, 74, 46], [10, 74, 46, 1, 75, 47], [9, 69, 43, 4, 70, 44],
    [3, 70, 44, 11, 71, 45], [3, 67, 41, 13, 68, 42], [17, 68, 42], [17, 74, 46],
    [4, 75, 47, 14, 76, 48], [6, 73, 45, 14, 74, 46], [8, 75, 47, 13, 76, 48],
    [19, 74, 46, 4, 75, 47], [22, 73, 45, 3, 74, 46], [3, 73, 45, 23, 74, 46],
    [21, 73, 45, 7, 74, 46], [19, 75, 47, 10, 76, 48], [2, 74, 46, 29, 75, 47],
    [10, 74, 46, 23, 75, 47], [14, 74, 46, 21, 75, 47], [14, 74, 46, 23, 75, 47],
    [12, 75, 47, 26, 76, 48], [6, 75, 47, 34, 76, 48], [29, 74, 46, 14, 75, 47],
    [13, 74, 46, 32, 75, 47], [40, 75, 47, 7, 76, 48], [18, 75, 47, 31, 76, 48]
  ];

  var RS_BLOCKS_L = [
    [1, 26, 19], [1, 44, 34], [1, 70, 55], [1, 100, 80], [1, 134, 108],
    [2, 86, 68], [2, 98, 78], [2, 121, 97], [2, 146, 116], [2, 86, 68, 2, 87, 69],
    [4, 101, 81], [2, 116, 92, 2, 117, 93], [4, 133, 107], [3, 145, 115, 1, 146, 116],
    [5, 109, 87, 1, 110, 88], [5, 122, 98, 1, 123, 99], [1, 135, 107, 5, 136, 108],
    [5, 150, 120, 1, 151, 121], [3, 141, 113, 4, 142, 114], [3, 135, 107, 5, 136, 108],
    [4, 144, 116, 4, 145, 117], [2, 139, 111, 7, 140, 112], [4, 151, 121, 5, 152, 122],
    [6, 147, 117, 4, 148, 118], [8, 132, 106, 4, 133, 107], [10, 142, 114, 2, 143, 115],
    [8, 152, 122, 4, 153, 123], [3, 147, 117, 10, 148, 118], [7, 146, 116, 7, 147, 117],
    [5, 145, 115, 10, 146, 116], [13, 145, 115, 3, 146, 116], [17, 145, 115],
    [17, 145, 115, 1, 146, 116], [13, 145, 115, 6, 146, 116], [12, 151, 121, 7, 152, 122],
    [6, 151, 121, 14, 152, 122], [17, 152, 122, 4, 153, 123], [4, 152, 122, 18, 153, 123],
    [20, 147, 117, 4, 148, 118], [19, 148, 118, 6, 149, 119]
  ];

  // Tabelas GF(256) com polinômio primitivo 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
  var GF_EXP = new Array(512);
  var GF_LOG = new Array(256);
  (function initGalois() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11D;
    }
    for (var j = 255; j < 512; j++) {
      GF_EXP[j] = GF_EXP[j - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1);
      for (var k = 0; k < next.length; k++) next[k] = 0;
      var factor = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecCount) {
    var gen = rsGeneratorPoly(ecCount);
    var res = new Array(ecCount);
    for (var i = 0; i < ecCount; i++) res[i] = 0;
    for (var d = 0; d < data.length; d++) {
      var factor = data[d] ^ res[0];
      res.shift();
      res.push(0);
      if (factor !== 0) {
        for (var j = 0; j < ecCount; j++) {
          res[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return res;
  }

  function toUtf8Bytes(str) {
    var s = String(str == null ? '' : str);
    if (typeof TextEncoder !== 'undefined') {
      var encoded = new TextEncoder().encode(s);
      var arr = new Array(encoded.length);
      for (var i = 0; i < encoded.length; i++) arr[i] = encoded[i];
      return arr;
    }
    var out = [];
    for (var idx = 0; idx < s.length; idx++) {
      var cp = s.charCodeAt(idx);
      if (cp >= 0xD800 && cp <= 0xDBFF && idx + 1 < s.length) {
        var lo = s.charCodeAt(idx + 1);
        if (lo >= 0xDC00 && lo <= 0xDFFF) {
          cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
          idx++;
        }
      }
      if (cp < 0x80) {
        out.push(cp);
      } else if (cp < 0x800) {
        out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F));
      } else if (cp < 0x10000) {
        out.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
      } else {
        out.push(
          0xF0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3F),
          0x80 | ((cp >> 6) & 0x3F),
          0x80 | (cp & 0x3F)
        );
      }
    }
    return out;
  }

  function expandRsBlocks(version, ecLevel) {
    var table = ecLevel === 'L' ? RS_BLOCKS_L : RS_BLOCKS_M;
    var spec = table[version - 1];
    var blocks = [];
    for (var i = 0; i < spec.length; i += 3) {
      var count = spec[i];
      var total = spec[i + 1];
      var data = spec[i + 2];
      for (var j = 0; j < count; j++) {
        blocks.push({ totalCount: total, dataCount: data, ecCount: total - data });
      }
    }
    return blocks;
  }

  function totalDataCodewords(blocks) {
    var sum = 0;
    for (var i = 0; i < blocks.length; i++) sum += blocks[i].dataCount;
    return sum;
  }

  function chooseVersionAndLevel(byteLen, preferredEc) {
    var order = preferredEc === 'L' ? ['L'] : ['M', 'L'];
    for (var e = 0; e < order.length; e++) {
      var ec = order[e];
      for (var v = 1; v <= 40; v++) {
        var blocks = expandRsBlocks(v, ec);
        var capBits = totalDataCodewords(blocks) * 8;
        var ccBits = v < 10 ? 8 : 16;
        var neededBits = 4 + ccBits + byteLen * 8;
        if (neededBits <= capBits) {
          return { version: v, ecLevel: ec, blocks: blocks };
        }
      }
    }
    throw new Error('Conteúdo excede a capacidade máxima do QR Code (' + byteLen + ' bytes).');
  }

  function buildDataCodewords(bytes, version, blocks) {
    var totalData = totalDataCodewords(blocks);
    var totalBits = totalData * 8;
    var bits = [];

    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    // Modo Byte (0100) + comprimento em 8 bits (v1-9) ou 16 bits (v10-40)
    pushBits(4, 4);
    pushBits(bytes.length, version < 10 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }

    // Terminador (até 4 zeros)
    var term = Math.min(4, totalBits - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);

    // Alinha ao múltiplo de 8
    while (bits.length % 8 !== 0) bits.push(0);

    // Converte bits em bytes
    var out = [];
    for (var b = 0; b < bits.length; b += 8) {
      var byteVal = 0;
      for (var k = 0; k < 8; k++) {
        byteVal = (byteVal << 1) | bits[b + k];
      }
      out.push(byteVal);
    }

    // Padding alternado 0xEC / 0x11
    var padIdx = 0;
    while (out.length < totalData) {
      out.push(padIdx % 2 === 0 ? 0xEC : 0x11);
      padIdx++;
    }
    return out;
  }

  function interleaveCodewords(dataCodewords, blocks) {
    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;
    var maxData = 0;
    var maxEc = 0;

    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var slice = dataCodewords.slice(offset, offset + b.dataCount);
      offset += b.dataCount;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, b.ecCount));
      if (b.dataCount > maxData) maxData = b.dataCount;
      if (b.ecCount > maxEc) maxEc = b.ecCount;
    }

    var result = [];
    for (var di = 0; di < maxData; di++) {
      for (var r = 0; r < dataBlocks.length; r++) {
        if (di < dataBlocks[r].length) result.push(dataBlocks[r][di]);
      }
    }
    for (var ei = 0; ei < maxEc; ei++) {
      for (var r2 = 0; r2 < ecBlocks.length; r2++) {
        if (ei < ecBlocks[r2].length) result.push(ecBlocks[r2][ei]);
      }
    }
    return result;
  }

  function bitLength(n) {
    var c = 0;
    while (n !== 0) {
      c++;
      n >>>= 1;
    }
    return c;
  }

  function calcFormatBits(ecLevel, maskPattern) {
    var data = (EC_FORMAT_BITS[ecLevel] << 3) | maskPattern;
    var rem = data << 10;
    var poly = 0x537; // G15: x^10 + x^8 + x^5 + x^4 + x^2 + x + 1
    while (bitLength(rem) >= 11) {
      rem ^= poly << (bitLength(rem) - 11);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function calcVersionBits(version) {
    var rem = version << 12;
    var poly = 0x1F25; // G18
    while (bitLength(rem) >= 13) {
      rem ^= poly << (bitLength(rem) - 13);
    }
    return (version << 12) | rem;
  }

  function createBaseGrid(version) {
    var size = 17 + version * 4;
    var modules = new Array(size);
    var isFunction = new Array(size);
    for (var r = 0; r < size; r++) {
      modules[r] = new Array(size);
      isFunction[r] = new Array(size);
      for (var c = 0; c < size; c++) {
        modules[r][c] = false;
        isFunction[r][c] = false;
      }
    }

    function setFn(row, col, dark) {
      if (row < 0 || row >= size || col < 0 || col >= size) return;
      modules[row][col] = !!dark;
      isFunction[row][col] = true;
    }

    function drawFinder(top, left) {
      for (var dr = -1; dr <= 7; dr++) {
        for (var dc = -1; dc <= 7; dc++) {
          var r = top + dr;
          var c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          var dark =
            (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
            (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
          setFn(r, c, dark);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Padrões de alinhamento
    var pos = ALIGNMENT_POS[version - 1];
    for (var i = 0; i < pos.length; i++) {
      for (var j = 0; j < pos.length; j++) {
        var ar = pos[i];
        var ac = pos[j];
        if (isFunction[ar][ac]) continue;
        for (var dr = -2; dr <= 2; dr++) {
          for (var dc = -2; dc <= 2; dc++) {
            var isBorder = Math.abs(dr) === 2 || Math.abs(dc) === 2;
            var isCenter = dr === 0 && dc === 0;
            setFn(ar + dr, ac + dc, isBorder || isCenter);
          }
        }
      }
    }

    // Padrões de temporização (linha 6 e coluna 6)
    for (var t = 8; t < size - 8; t++) {
      if (!isFunction[t][6]) setFn(t, 6, t % 2 === 0);
      if (!isFunction[6][t]) setFn(6, t, t % 2 === 0);
    }

    // Módulo escuro fixo
    setFn(size - 8, 8, true);

    // Reserva áreas de formato (preenchidas depois com a máscara escolhida)
    for (var f = 0; f < 9; f++) {
      if (f !== 6) {
        if (!isFunction[8][f]) setFn(8, f, false);
        if (!isFunction[f][8]) setFn(f, 8, false);
      }
    }
    for (var f2 = 0; f2 < 8; f2++) {
      setFn(8, size - 1 - f2, false);
      if (f2 < 7) setFn(size - 1 - f2, 8, false);
    }

    // Informação de versão (versões >= 7)
    if (version >= 7) {
      var vBits = calcVersionBits(version);
      for (var vb = 0; vb < 18; vb++) {
        var bit = ((vBits >>> vb) & 1) === 1;
        var a = Math.floor(vb / 3);
        var b = size - 11 + (vb % 3);
        setFn(a, b, bit);
        setFn(b, a, bit);
      }
    }

    return { size: size, modules: modules, isFunction: isFunction };
  }

  function applyFormatInfo(modules, size, ecLevel, maskPattern) {
    var bits = calcFormatBits(ecLevel, maskPattern);
    // Cópia 1 (ao redor do finder superior esquerdo)
    for (var i = 0; i <= 5; i++) modules[8][i] = ((bits >>> (14 - i)) & 1) === 1;
    modules[8][7] = ((bits >>> 8) & 1) === 1;
    modules[8][8] = ((bits >>> 7) & 1) === 1;
    modules[7][8] = ((bits >>> 6) & 1) === 1;
    for (var j = 9; j < 15; j++) modules[14 - j][8] = ((bits >>> (14 - j)) & 1) === 1;

    // Cópia 2 (inferior esquerdo + superior direito)
    for (var k = 0; k < 8; k++) modules[8][size - 1 - k] = ((bits >>> k) & 1) === 1;
    for (var m = 8; m < 15; m++) modules[size - 15 + m][8] = ((bits >>> m) & 1) === 1;
    modules[size - 8][8] = true;
  }

  function maskCondition(pattern, r, c) {
    switch (pattern) {
      case 0: return ((r + c) % 2) === 0;
      case 1: return (r % 2) === 0;
      case 2: return (c % 3) === 0;
      case 3: return ((r + c) % 3) === 0;
      case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) % 2) === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
      case 7: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
      default: return false;
    }
  }

  function placeCodewords(base, codewords, maskPattern, ecLevel) {
    var size = base.size;
    var modules = new Array(size);
    for (var r = 0; r < size; r++) {
      modules[r] = base.modules[r].slice();
    }
    var isFunction = base.isFunction;

    var bitIdx = 0;
    var totalBits = codewords.length * 8;
    var dir = -1;

    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (var step = 0; step < size; step++) {
        var row = dir === -1 ? size - 1 - step : step;
        for (var dx = 0; dx < 2; dx++) {
          var c = col - dx;
          if (isFunction[row][c]) continue;
          var dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx++;
          }
          if (maskCondition(maskPattern, row, c)) dark = !dark;
          modules[row][c] = dark;
        }
      }
      dir = -dir;
    }

    applyFormatInfo(modules, size, ecLevel, maskPattern);
    return modules;
  }

  function computePenalty(modules, size) {
    var penalty = 0;
    var r, c;

    // Regra N1: sequências >= 5 da mesma cor em linhas e colunas
    for (r = 0; r < size; r++) {
      var runColor = modules[r][0];
      var runLen = 1;
      for (c = 1; c < size; c++) {
        if (modules[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = modules[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (c = 0; c < size; c++) {
      var colColor = modules[0][c];
      var colLen = 1;
      for (r = 1; r < size; r++) {
        if (modules[r][c] === colColor) {
          colLen++;
        } else {
          if (colLen >= 5) penalty += 3 + (colLen - 5);
          colColor = modules[r][c];
          colLen = 1;
        }
      }
      if (colLen >= 5) penalty += 3 + (colLen - 5);
    }

    // Regra N2: blocos 2x2 da mesma cor
    for (r = 0; r < size - 1; r++) {
      for (c = 0; c < size - 1; c++) {
        var v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Regra N3: padrão finder-like 1:1:3:1:1 precedido ou seguido por 4 módulos claros
    function matchFinderLike(line) {
      var p = 0;
      for (var i = 0; i <= line.length - 11; i++) {
        var patA =
          line[i] && !line[i + 1] && line[i + 2] && line[i + 3] && line[i + 4] && !line[i + 5] && line[i + 6] &&
          !line[i + 7] && !line[i + 8] && !line[i + 9] && !line[i + 10];
        var patB =
          !line[i] && !line[i + 1] && !line[i + 2] && !line[i + 3] &&
          line[i + 4] && !line[i + 5] && line[i + 6] && line[i + 7] && line[i + 8] && !line[i + 9] && line[i + 10];
        if (patA || patB) p += 40;
      }
      return p;
    }

    for (r = 0; r < size; r++) {
      penalty += matchFinderLike(modules[r]);
    }
    var colBuf = new Array(size);
    for (c = 0; c < size; c++) {
      for (r = 0; r < size; r++) colBuf[r] = modules[r][c];
      penalty += matchFinderLike(colBuf);
    }

    // Regra N4: proporção de módulos escuros em relação a 50%
    var darkCount = 0;
    for (r = 0; r < size; r++) {
      for (c = 0; c < size; c++) {
        if (modules[r][c]) darkCount++;
      }
    }
    var total = size * size;
    var k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
    penalty += k * 10;

    return penalty;
  }

  function encode(text, preferredEc) {
    var str = String(text == null ? '' : text);
    if (!str) {
      throw new Error('Texto vazio para geração de QR Code.');
    }
    var bytes = toUtf8Bytes(str);
    var chosen = chooseVersionAndLevel(bytes.length, preferredEc || 'M');
    var dataCw = buildDataCodewords(bytes, chosen.version, chosen.blocks);
    var fullCw = interleaveCodewords(dataCw, chosen.blocks);
    var base = createBaseGrid(chosen.version);

    var bestMask = 0;
    var bestPenalty = Infinity;
    var bestModules = null;
    for (var mask = 0; mask < 8; mask++) {
      var candidate = placeCodewords(base, fullCw, mask, chosen.ecLevel);
      var pen = computePenalty(candidate, base.size);
      if (pen < bestPenalty) {
        bestPenalty = pen;
        bestMask = mask;
        bestModules = candidate;
      }
    }

    return {
      version: chosen.version,
      ecLevel: chosen.ecLevel,
      mask: bestMask,
      size: base.size,
      modules: bestModules,
      byteLength: bytes.length
    };
  }

  function render(containerEl, text, size) {
    var el = typeof containerEl === 'string'
      ? (typeof document !== 'undefined' ? document.getElementById(containerEl) : null)
      : containerEl;
    if (!el) {
      return { ok: false, error: 'Contêiner de QR Code não encontrado.' };
    }
    var payload = String(text == null ? '' : text);
    if (!payload) {
      return { ok: false, error: 'Conteúdo vazio para gerar QR Code.' };
    }

    var px = Math.max(64, Math.round(Number(size) || 180));
    var qr;
    try {
      qr = encode(payload, 'M');
    } catch (err) {
      return { ok: false, error: (err && err.message) ? err.message : 'Falha ao codificar QR Code.' };
    }

    var doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) {
      return { ok: false, error: 'Documento DOM indisponível.' };
    }

    var canvas = doc.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    canvas.style.cssText = 'display:block;max-width:100%;height:auto;border-radius:10px;';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'QR Code');

    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) {
      return { ok: false, error: 'Canvas 2D indisponível neste dispositivo.' };
    }

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px, px);

    var quiet = 4;
    var total = qr.size + quiet * 2;
    ctx.fillStyle = '#111827';

    if (px >= total) {
      var modPx = Math.floor(px / total);
      var offset = Math.floor((px - total * modPx) / 2);
      for (var r = 0; r < qr.size; r++) {
        var row = qr.modules[r];
        var y = offset + (r + quiet) * modPx;
        for (var c = 0; c < qr.size; c++) {
          if (row[c]) {
            ctx.fillRect(offset + (c + quiet) * modPx, y, modPx, modPx);
          }
        }
      }
    } else {
      var scale = px / total;
      for (var r2 = 0; r2 < qr.size; r2++) {
        var row2 = qr.modules[r2];
        var y0 = Math.floor((r2 + quiet) * scale);
        var y1 = Math.ceil((r2 + quiet + 1) * scale);
        var h = Math.max(1, y1 - y0);
        for (var c2 = 0; c2 < qr.size; c2++) {
          if (row2[c2]) {
            var x0 = Math.floor((c2 + quiet) * scale);
            var x1 = Math.ceil((c2 + quiet + 1) * scale);
            ctx.fillRect(x0, y0, Math.max(1, x1 - x0), h);
          }
        }
      }
    }

    while (el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(canvas);

    var dataUrl = '';
    try {
      if (typeof canvas.toDataURL === 'function') {
        dataUrl = canvas.toDataURL('image/png');
      }
    } catch (_) {
      dataUrl = '';
    }

    return {
      ok: true,
      canvas: canvas,
      dataUrl: dataUrl,
      version: qr.version,
      ecLevel: qr.ecLevel,
      size: qr.size
    };
  }

  var api = {
    render: render,
    encode: encode,
    _RS_BLOCKS_M: RS_BLOCKS_M,
    _RS_BLOCKS_L: RS_BLOCKS_L,
    _ALIGNMENT_POS: ALIGNMENT_POS
  };

  if (root) root.NailQr = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
