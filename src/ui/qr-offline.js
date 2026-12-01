// व्याज Infinity X - १००% ऑफलाइन ISO-18004 UPI QR Code जनरेटर (Zero External API • Privacy Safe • Crisp Vector SVG) (src/ui/qr-offline.js)

// =========================================================================
// १. Reed-Solomon GF(256) गणित तक्ते (Error Correction Level M साठी)
// =========================================================================
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(deg) {
  let poly = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// ISO/IEC 18004 — Version 1 ते 10 (EC Level M: १५% त्रुटी संरक्षण, कमाल २१३ बाइट्स)
// [version, totalDataBytes, ecPerBlock, g1Count, g1Data, g2Count, g2Data, alignCenters]
const QR_M_SPECS = [
  [1,  16, 10, 1, 16, 0,  0, []],
  [2,  28, 16, 1, 28, 0,  0, [6, 18]],
  [3,  44, 26, 1, 44, 0,  0, [6, 22]],
  [4,  64, 18, 2, 32, 0,  0, [6, 26]],
  [5,  86, 24, 2, 43, 0,  0, [6, 30]],
  [6, 108, 16, 4, 27, 0,  0, [6, 34]],
  [7, 124, 18, 4, 31, 0,  0, [6, 22, 38]],
  [8, 154, 22, 2, 38, 2, 39, [6, 24, 42]],
  [9, 182, 22, 3, 36, 2, 37, [6, 26, 46]],
  [10, 216, 26, 4, 43, 1, 44, [6, 28, 50]]
];

// BCH(15,5) Format Info (EC Level M साठी ecBits = 0b00)
function computeFormatBitsM(mask) {
  const data = mask & 7;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if ((rem >>> (i + 10)) & 1) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

// BCH(18,6) Version Info (Version 7 व त्यापुढील आवृत्त्यांसाठी)
function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if ((rem >>> (i + 12)) & 1) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function maskCondition(mask, r, c) {
  switch (mask) {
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
}

function writeFormatAndVersion(grid, size, version, mask) {
  const fmt = computeFormatBitsM(mask);

  // Copy 1 (डाव्या वरच्या कोपऱ्याभोवती)
  for (let i = 0; i <= 5; i++) grid[8][i] = (fmt >>> (14 - i)) & 1;
  grid[8][7] = (fmt >>> 8) & 1;
  grid[8][8] = (fmt >>> 7) & 1;
  grid[7][8] = (fmt >>> 6) & 1;
  for (let i = 0; i <= 5; i++) grid[5 - i][8] = (fmt >>> (5 - i)) & 1;

  // Copy 2 (खालच्या डाव्या व वरच्या उजव्या कोपऱ्याभोवती)
  for (let i = 0; i <= 6; i++) grid[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
  for (let i = 0; i <= 7; i++) grid[8][size - 8 + i] = (fmt >>> (7 - i)) & 1;

  // कायम काळा मॉड्यूल (Dark Module)
  grid[size - 8][8] = 1;

  // Version Info (Version >= 7 साठी)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      grid[a][b] = bit;
      grid[b][a] = bit;
    }
  }
}

// सर्वोत्तम स्कॅनिंगसाठी ८ पैकी सर्वात कमी पेनल्टी असलेला Mask निवडा
function calcPenalty(grid, size) {
  let pen = 0;

  // नियम १: सलग ५+ समान रंगाचे मॉड्यूल्स
  for (let r = 0; r < size; r++) {
    let runColor = grid[r][0], runLen = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) pen += 3;
        else if (runLen > 5) pen += 1;
      } else {
        runColor = grid[r][c];
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let runColor = grid[0][c], runLen = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) pen += 3;
        else if (runLen > 5) pen += 1;
      } else {
        runColor = grid[r][c];
        runLen = 1;
      }
    }
  }

  // नियम २: 2x2 समान चौकोन
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) pen += 3;
    }
  }

  // नियम ३: काळ्या-पांढऱ्याचे संतुलन (५०% जवळ)
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (grid[r][c]) dark += 1;
  }
  const pct = (dark * 100) / (size * size);
  pen += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return pen;
}

// =========================================================================
// २. मुख्य QR Matrix बिल्डर (Byte Mode + EC Level M)
// =========================================================================
export function buildQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  let spec = null;

  for (const s of QR_M_SPECS) {
    const overhead = s[0] <= 9 ? 2 : 3; // Mode (4 bits) + Count (8/16 bits)
    if (bytes.length <= s[1] - overhead) {
      spec = s;
      break;
    }
  }
  if (!spec) {
    throw new Error("QR मजकूर खूप मोठा आहे (कमाल २१३ बाइट्स).");
  }

  const [version, totalDataBytes, ecPerBlock, g1Count, g1Data, g2Count, g2Data, alignCenters] = spec;
  const size = version * 4 + 17;

  // १. डेटा बिट्स तयार करा (Byte Mode = 0100 + लांबी + बाइट्स + Terminator + Pad 0xEC/0x11)
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const capBits = totalDataBytes * 8;
  pushBits(0, Math.min(4, capBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  let padToggle = true;
  while (bits.length < capBits) {
    pushBits(padToggle ? 0xec : 0x11, 8);
    padToggle = !padToggle;
  }

  const dataBytes = new Uint8Array(totalDataBytes);
  for (let i = 0; i < totalDataBytes; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataBytes[i] = b;
  }

  // २. ब्लॉक्स विभागणी, Reed-Solomon EC व Interleaving
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1Count; i++) {
    const blk = dataBytes.subarray(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < g2Count; i++) {
    const blk = dataBytes.subarray(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, ecPerBlock));
  }

  const codewords = [];
  const maxDataLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (i < dataBlocks[b].length) codewords.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      codewords.push(ecBlocks[b][i]);
    }
  }

  // ३. फंक्शन पॅटर्न्स (Finders, Separators, Timing, Alignment, Reserved Areas)
  const baseGrid = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      baseGrid[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  // ३ Finder Patterns + Separator
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr, c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inOuter && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing Patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment Patterns
  for (const ar of alignCenters) {
    for (const ac of alignCenters) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Format Info व Version Info जागा आरक्षित करा
  for (let i = 0; i <= 8; i++) {
    isFunc[8][i] = 1;
    isFunc[i][8] = 1;
  }
  for (let i = size - 8; i < size; i++) {
    isFunc[8][i] = 1;
    isFunc[i][8] = 1;
  }
  if (version >= 7) {
    for (let r = 0; r < 6; r++) {
      for (let c = size - 11; c < size - 8; c++) {
        isFunc[r][c] = 1;
        isFunc[c][r] = 1;
      }
    }
  }

  // ४. Zigzag क्रमाने डेटा बिट्स भरा
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let goingUp = true;

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const row = goingUp ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (isFunc[row][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        baseGrid[row][c] = bit;
      }
    }
    goingUp = !goingUp;
  }

  // ५. ८ पैकी सर्वोत्तम Mask निवडा
  let bestGrid = null;
  let bestPen = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseGrid.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatAndVersion(candidate, size, version, mask);
    const pen = calcPenalty(candidate, size);
    if (pen < bestPen) {
      bestPen = pen;
      bestGrid = candidate;
    }
  }

  return { size, version, grid: bestGrid };
}

// =========================================================================
// ३. UPI URI सुरक्षित तयार करणे व Crisp Vector SVG Data URL देणे
// =========================================================================
export function buildSafeUpiUri({ upiId, payeeName = "Vyaj Hishob", amount = 0, note = "Vyaj Payment" } = {}) {
  const pa = String(upiId || "").trim();
  if (!pa) return "";

  const amtNum = Number(amount || 0);
  const am = Number.isFinite(amtNum) && amtNum > 0 ? String(Math.round(amtNum * 100) / 100) : "";

  const makeUri = (pnTxt, tnTxt) => {
    const params = [
      `pa=${encodeURIComponent(pa)}`,
      `pn=${encodeURIComponent(pnTxt)}`,
      ...(am ? [`am=${encodeURIComponent(am)}`] : []),
      "cu=INR",
      ...(tnTxt ? [`tn=${encodeURIComponent(tnTxt)}`] : [])
    ];
    return `upi://pay?${params.join("&")}`;
  };

  const cleanPn = String(payeeName || "Vyaj Hishob").trim().slice(0, 40) || "Vyaj Hishob";
  const cleanTn = String(note || "Vyaj Payment").trim().slice(0, 40);

  // Version 1–10 मर्यादेत (<= 208 bytes) राहून जलद स्कॅन होणारा UPI URI निवडा
  const enc = new TextEncoder();
  const candidates = [
    makeUri(cleanPn, cleanTn),
    makeUri(cleanPn, "Vyaj Payment"),
    makeUri("Vyaj Hishob", "Vyaj Payment"),
    makeUri("Vyaj", "")
  ];

  for (const uri of candidates) {
    if (enc.encode(uri).length <= 208) return uri;
  }
  return makeUri("Vyaj", "");
}

// ऑफलाइन Vector SVG Data URL (<img> मध्ये आणि A4 PDF प्रिंटमध्ये १००% स्पष्ट दिसतो)
export function generateQrSvgDataUrl(text, { margin = 4 } = {}) {
  if (!text) return "";
  try {
    const { size, grid } = buildQrMatrix(text);
    const full = size + margin * 2;
    const parts = [];

    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (grid[r][c]) {
          const start = c;
          while (c < size && grid[r][c]) c += 1;
          const w = c - start;
          parts.push(`M${start + margin},${r + margin}h${w}v1h-${w}z`);
        } else {
          c += 1;
        }
      }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path fill="#000000" d="${parts.join("")}"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch (err) {
    console.warn("Offline QR Warning:", err?.message || err);
    return "";
  }
}
