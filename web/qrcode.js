/*
 * QR Code generator library (TypeScript)
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */
// Source: Project Nayuki's QR Code generator v1.8.0, adapted for ClawPool.
// https://github.com/nayuki/QR-Code-generator/blob/v1.8.0/typescript-javascript/qrcodegen.ts
// Only a single ASCII byte segment, versions 1–4, error correction M or higher.
// ClawPool validates the dedicated mobile origin before any data gets encoded.
'use strict';

globalThis.mobileQrModules = (() => {
  function validOrigin(value) {
    // The longest input is https:// plus a bracketed IPv6 literal and :65535.
    if (typeof value !== 'string' || value.length > 55) return false;
    let url;
    try { url = new URL(value); } catch { return false; }
    // Exact serialization also rejects credentials, paths (even /), query,
    // fragments, whitespace, explicit default ports and non-canonical IPs.
    if (url.protocol !== 'https:' || url.origin !== value || url.port === '0') return false;
    const host = url.hostname;
    const unicast = first => first > 0 && first !== 127 && first < 224;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return unicast(Number(host.split('.')[0]));
    if (!host.startsWith('[') || host === '[::]' || host === '[::1]' || /^\[ff[0-9a-f]{2}:/.test(host)) return false;
    // Canonical IPv4-mapped and compatible IPv6 literals use hexadecimal words.
    const embedded = /^\[::(?:ffff:)?([0-9a-f]+):[0-9a-f]+\]$/.exec(host);
    return !embedded || unicast(parseInt(embedded[1], 16) >>> 8);
  }

  // For each version, choose the strongest correction that fits before
  // increasing the size. Entries in the tables start at version 1.
  const totalBytes = [26, 44, 70, 100];
  const levels = [
    {formatBits: 2, blocks: [1, 1, 2, 4], ecc: [17, 28, 22, 16]}, // H
    {formatBits: 3, blocks: [1, 1, 2, 2], ecc: [13, 22, 18, 26]}, // Q
    {formatBits: 0, blocks: [1, 1, 1, 2], ecc: [10, 16, 26, 18]}  // M
  ];

  function mobileQrModules(origin) {
    if (!validOrigin(origin)) throw new TypeError('请使用手机管理入口的完整 HTTPS 地址，仅支持 IP 和端口');
    for (let i = 0; i < totalBytes.length; i++) {
      for (const level of levels) {
        const blocks = level.blocks[i], ecc = level.ecc[i];
        const capacity = totalBytes[i] - blocks * ecc;
        // Byte mode (0100), 8-bit length, ASCII bytes, terminator (0000).
        if (origin.length + 2 > capacity) continue;
        const data = [0x40 | (origin.length >>> 4)];
        let carry = origin.length << 4 & 0xF0;
        for (let j = 0; j < origin.length; j++) {
          const byte = origin.charCodeAt(j);
          data.push(carry | (byte >>> 4));
          carry = (byte & 0x0F) << 4;
        }
        data.push(carry);
        for (let pad = 0xEC; data.length < capacity; pad ^= 0xEC ^ 0x11) data.push(pad);
        return new QrCode(i + 1, level.formatBits, data, blocks, ecc).modules;
      }
    }
    throw new RangeError('手机管理入口地址过长');
  }

  class QrCode {
    static PENALTY_N1 = 3;
    static PENALTY_N2 = 3;
    static PENALTY_N3 = 40;
    static PENALTY_N4 = 10;

    constructor(version, formatBits, data, blocks, ecc) {
      this.size = version * 4 + 17;
      this.formatBits = formatBits;
      const row = () => Array(this.size).fill(false);
      this.modules = Array.from({length: this.size}, row);
      this.isFunction = Array.from({length: this.size}, row);
      this.drawFunctionPatterns();
      this.drawCodewords(this.addEccAndInterleave(data, blocks, ecc));

      // Try all eight masks and apply the one with the lowest penalty.
      let best = 0, minPenalty = Infinity;
      for (let mask = 0; mask < 8; mask++) {
        this.applyMask(mask);
        this.drawFormatBits(mask);
        const penalty = this.getPenaltyScore();
        if (penalty < minPenalty) {
          best = mask;
          minPenalty = penalty;
        }
        this.applyMask(mask);
      }
      this.applyMask(best);
      this.drawFormatBits(best);
    }

    drawFunctionPatterns() {
      // Draw horizontal and vertical timing patterns
      for (let i = 0; i < this.size; i++) {
        this.setFunctionModule(6, i, i % 2 == 0);
        this.setFunctionModule(i, 6, i % 2 == 0);
      }

      // Draw 3 finder patterns (all corners except bottom right; overwrites some timing modules)
      this.drawFinderPattern(3, 3);
      this.drawFinderPattern(this.size - 4, 3);
      this.drawFinderPattern(3, this.size - 4);

      // Versions 2–4 have only one alignment pattern. Version 1 has none.
      if (this.size > 21) this.drawAlignmentPattern(this.size - 7, this.size - 7);
      this.drawFormatBits(0);  // Reserve the format modules before adding data.
    }

    // Draws two copies of the format bits (with its own error correction code)
    // based on the given mask and this object's error correction level field.
    drawFormatBits(mask) {
      // Calculate error correction code and pack bits
      const data = this.formatBits << 3 | mask;  // errCorrLvl is uint2, mask is uint3
      let rem = data;
      for (let i = 0; i < 10; i++)
        rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits = (data << 10 | rem) ^ 0x5412;  // uint15
      assert(bits >>> 15 == 0);

      // Draw first copy
      for (let i = 0; i <= 5; i++)
        this.setFunctionModule(8, i, getBit(bits, i));
      this.setFunctionModule(8, 7, getBit(bits, 6));
      this.setFunctionModule(8, 8, getBit(bits, 7));
      this.setFunctionModule(7, 8, getBit(bits, 8));
      for (let i = 9; i < 15; i++)
        this.setFunctionModule(14 - i, 8, getBit(bits, i));

      // Draw second copy
      for (let i = 0; i < 8; i++)
        this.setFunctionModule(this.size - 1 - i, 8, getBit(bits, i));
      for (let i = 8; i < 15; i++)
        this.setFunctionModule(8, this.size - 15 + i, getBit(bits, i));
      this.setFunctionModule(8, this.size - 8, true);  // Always dark
    }

    // Draws a 9*9 finder pattern including the border separator,
    // with the center module at (x, y). Modules can be out of bounds.
    drawFinderPattern(x, y) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));  // Chebyshev/infinity norm
          const xx = x + dx;
          const yy = y + dy;
          if (0 <= xx && xx < this.size && 0 <= yy && yy < this.size)
            this.setFunctionModule(xx, yy, dist != 2 && dist != 4);
        }
      }
    }

    // Draws a 5*5 alignment pattern, with the center module
    // at (x, y). All modules must be in bounds.
    drawAlignmentPattern(x, y) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++)
          this.setFunctionModule(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) != 1);
      }
    }

    // Sets the color of a module and marks it as a function module.
    // Only used by the constructor. Coordinates must be in bounds.
    setFunctionModule(x, y, isDark) {
      this.modules[y][x] = isDark;
      this.isFunction[y][x] = true;
    }

    // In versions 1–4 all blocks at a given level have the same length.
    addEccAndInterleave(data, numBlocks, blockEccLen) {
      const length = data.length / numBlocks;
      const divisor = QrCode.reedSolomonComputeDivisor(blockEccLen);
      const blocks = [];
      for (let i = 0; i < data.length; i += length) {
        const block = data.slice(i, i + length);
        blocks.push(block.concat(QrCode.reedSolomonComputeRemainder(block, divisor)));
      }
      const result = [];
      for (let i = 0; i < blocks[0].length; i++)
        for (const block of blocks) result.push(block[i]);
      return result;
    }

    // Draws the given sequence of 8-bit codewords (data and error correction) onto the entire
    // data area of this QR Code. Function modules need to be marked off before this is called.
    drawCodewords(data) {
      let i = 0;  // Bit index into the data
      // Do the funny zigzag scan
      for (let right = this.size - 1; right >= 1; right -= 2) {  // Index of right column in each column pair
        if (right == 6)
          right = 5;
        for (let vert = 0; vert < this.size; vert++) {  // Vertical counter
          for (let j = 0; j < 2; j++) {
            const x = right - j;  // Actual x coordinate
            const upward = ((right + 1) & 2) == 0;
            const y = upward ? this.size - 1 - vert : vert;  // Actual y coordinate
            if (!this.isFunction[y][x] && i < data.length * 8) {
              this.modules[y][x] = getBit(data[i >>> 3], 7 - (i & 7));
              i++;
            }
            // If this QR Code has any remainder bits (0 to 7), they were assigned as
            // 0/false/light by the constructor and are left unchanged by this method
          }
        }
      }
      assert(i == data.length * 8);
    }

    // XORs the codeword modules in this QR Code with the given mask pattern.
    // The function modules must be marked and the codeword bits must be drawn
    // before masking. Due to the arithmetic of XOR, calling applyMask() with
    // the same mask value a second time will undo the mask. A final well-formed
    // QR Code needs exactly one (not zero, two, etc.) mask applied.
    applyMask(mask) {
      if (mask < 0 || mask > 7)
        throw new RangeError("Mask value out of range");
      for (let y = 0; y < this.size; y++) {
        for (let x = 0; x < this.size; x++) {
          let invert;
          switch (mask) {
            case 0:  invert = (x + y) % 2 == 0;                                  break;
            case 1:  invert = y % 2 == 0;                                        break;
            case 2:  invert = x % 3 == 0;                                        break;
            case 3:  invert = (x + y) % 3 == 0;                                  break;
            case 4:  invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 == 0;  break;
            case 5:  invert = x * y % 2 + x * y % 3 == 0;                        break;
            case 6:  invert = (x * y % 2 + x * y % 3) % 2 == 0;                  break;
            case 7:  invert = ((x + y) % 2 + x * y % 3) % 2 == 0;                break;
            default:  throw new Error("Unreachable");
          }
          if (!this.isFunction[y][x] && invert)
            this.modules[y][x] = !this.modules[y][x];
        }
      }
    }

    // Calculates and returns the penalty score based on state of this QR Code's current modules.
    // This is used by the automatic mask choice algorithm to find the mask pattern that yields the lowest score.
    getPenaltyScore() {
      let result = 0;

      // Adjacent modules in row having same color, and finder-like patterns
      for (let y = 0; y < this.size; y++) {
        let runColor = false;
        let runX = 0;
        let runHistory = [0,0,0,0,0,0,0];
        for (let x = 0; x < this.size; x++) {
          if (this.modules[y][x] == runColor) {
            runX++;
            if (runX == 5)
              result += QrCode.PENALTY_N1;
            else if (runX > 5)
              result++;
          } else {
            this.finderPenaltyAddHistory(runX, runHistory);
            if (!runColor)
              result += this.finderPenaltyCountPatterns(runHistory) * QrCode.PENALTY_N3;
            runColor = this.modules[y][x];
            runX = 1;
          }
        }
        result += this.finderPenaltyTerminateAndCount(runColor, runX, runHistory) * QrCode.PENALTY_N3;
      }
      // Adjacent modules in column having same color, and finder-like patterns
      for (let x = 0; x < this.size; x++) {
        let runColor = false;
        let runY = 0;
        let runHistory = [0,0,0,0,0,0,0];
        for (let y = 0; y < this.size; y++) {
          if (this.modules[y][x] == runColor) {
            runY++;
            if (runY == 5)
              result += QrCode.PENALTY_N1;
            else if (runY > 5)
              result++;
          } else {
            this.finderPenaltyAddHistory(runY, runHistory);
            if (!runColor)
              result += this.finderPenaltyCountPatterns(runHistory) * QrCode.PENALTY_N3;
            runColor = this.modules[y][x];
            runY = 1;
          }
        }
        result += this.finderPenaltyTerminateAndCount(runColor, runY, runHistory) * QrCode.PENALTY_N3;
      }

      // 2*2 blocks of modules having same color
      for (let y = 0; y < this.size - 1; y++) {
        for (let x = 0; x < this.size - 1; x++) {
          const color = this.modules[y][x];
          if (  color == this.modules[y][x + 1] &&
                color == this.modules[y + 1][x] &&
                color == this.modules[y + 1][x + 1])
            result += QrCode.PENALTY_N2;
        }
      }

      // Balance of dark and light modules
      let dark = 0;
      for (const row of this.modules)
        dark = row.reduce((sum, color) => sum + (color ? 1 : 0), dark);
      const total = this.size * this.size;  // Note that size is odd, so dark/total != 1/2
      // Compute the smallest integer k >= 0 such that (45-5k)% <= dark/total <= (55+5k)%
      const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
      assert(0 <= k && k <= 9);
      result += k * QrCode.PENALTY_N4;
      assert(0 <= result && result <= 2568888);  // Non-tight upper bound based on default values of PENALTY_N1, ..., N4
      return result;
    }

    // Returns a Reed-Solomon ECC generator polynomial for the given degree. This could be
    // implemented as a lookup table over all possible parameter values, instead of as an algorithm.
    static reedSolomonComputeDivisor(degree) {
      if (degree < 1 || degree > 255)
        throw new RangeError("Degree out of range");
      // Polynomial coefficients are stored from highest to lowest power, excluding the leading term which is always 1.
      // For example the polynomial x^3 + 255x^2 + 8x + 93 is stored as the uint8 array [255, 8, 93].
      let result = [];
      for (let i = 0; i < degree - 1; i++)
        result.push(0);
      result.push(1);  // Start off with the monomial x^0

      // Compute the product polynomial (x - r^0) * (x - r^1) * (x - r^2) * ... * (x - r^{degree-1}),
      // and drop the highest monomial term which is always 1x^degree.
      // Note that r = 0x02, which is a generator element of this field GF(2^8/0x11D).
      let root = 1;
      for (let i = 0; i < degree; i++) {
        // Multiply the current product by (x - r^i)
        for (let j = 0; j < result.length; j++) {
          result[j] = QrCode.reedSolomonMultiply(result[j], root);
          if (j + 1 < result.length)
            result[j] ^= result[j + 1];
        }
        root = QrCode.reedSolomonMultiply(root, 0x02);
      }
      return result;
    }

    // Returns the Reed-Solomon error correction codeword for the given data and divisor polynomials.
    static reedSolomonComputeRemainder(data, divisor) {
      let result = divisor.map(_ => 0);
      for (const b of data) {  // Polynomial division
        const factor = b ^ (result.shift());
        result.push(0);
        divisor.forEach((coef, i) =>
          result[i] ^= QrCode.reedSolomonMultiply(coef, factor));
      }
      return result;
    }

    // Returns the product of the two given field elements modulo GF(2^8/0x11D). The arguments and result
    // are unsigned 8-bit integers. This could be implemented as a lookup table of 256*256 entries of uint8.
    static reedSolomonMultiply(x, y) {
      if (x >>> 8 != 0 || y >>> 8 != 0)
        throw new RangeError("Byte out of range");
      // Russian peasant multiplication
      let z = 0;
      for (let i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >>> 7) * 0x11D);
        z ^= ((y >>> i) & 1) * x;
      }
      assert(z >>> 8 == 0);
      return z;
    }

    // Can only be called immediately after a light run is added, and
    // returns either 0, 1, or 2. A helper function for getPenaltyScore().
    finderPenaltyCountPatterns(runHistory) {
      const n = runHistory[1];
      assert(n <= this.size * 3);
      const core = n > 0 && runHistory[2] == n && runHistory[3] == n * 3 && runHistory[4] == n && runHistory[5] == n;
      return (core && runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0)
           + (core && runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0);
    }

    // Must be called at the end of a line (row or column) of modules. A helper function for getPenaltyScore().
    finderPenaltyTerminateAndCount(currentRunColor, currentRunLength, runHistory) {
      if (currentRunColor) {  // Terminate dark run
        this.finderPenaltyAddHistory(currentRunLength, runHistory);
        currentRunLength = 0;
      }
      currentRunLength += this.size;  // Add light border to final run
      this.finderPenaltyAddHistory(currentRunLength, runHistory);
      return this.finderPenaltyCountPatterns(runHistory);
    }

    // Pushes the given value to the front and drops the last value. A helper function for getPenaltyScore().
    finderPenaltyAddHistory(currentRunLength, runHistory) {
      if (runHistory[0] == 0)
        currentRunLength += this.size;  // Add light border to initial run
      runHistory.pop();
      runHistory.unshift(currentRunLength);
    }
  }

  // Returns true iff the i'th bit of x is set to 1.
  function getBit(x, i) {
    return ((x >>> i) & 1) != 0;
  }

  // Throws an exception if the given condition is false.
  function assert(cond) {
    if (!cond)
      throw new Error("Assertion error");
  }

  return mobileQrModules;
})();
