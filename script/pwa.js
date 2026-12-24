'use strict';

(function initRitmoPwa(globalScope) {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  /* ══════════════════════════════════════════════════════════════
     1. CODIFICADOR QR CODE ISO/IEC 18004 (MODO BYTE, EC M, V1–V10)
     100% client-side, zero API externa, compatível com CSP estrita.
     ══════════════════════════════════════════════════════════════ */

  // [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCodewordsGroup1, numBlocksGroup2, dataCodewordsGroup2]
  const QR_SPEC_M = [
    null,
    [26, 10, 1, 16, 0, 0],
    [44, 16, 1, 28, 0, 0],
    [70, 26, 1, 44, 0, 0],
    [100, 18, 2, 32, 0, 0],
    [134, 24, 2, 43, 0, 0],
    [172, 16, 4, 27, 0, 0],
    [196, 18, 4, 31, 0, 0],
    [242, 22, 2, 38, 2, 39],
    [292, 22, 3, 36, 2, 37],
    [346, 26, 4, 43, 1, 44],
  ];

  const QR_ALIGNMENT_CENTERS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
  ];

  // Format info strings (15-bit) para EC Level M (00) e máscaras 0..7
  const QR_FORMAT_BITS_M = [
    0x5412, 0x5125, 0x5e7c, 0x5b4b,
    0x45f9, 0x40ce, 0x4f97, 0x4aa0,
  ];

  // Version info strings (18-bit) para versões 7..10
  const QR_VERSION_BITS = {
    7: 0x07c94,
    8: 0x085bc,
    9: 0x09a99,
    10: 0x0a4d3,
  };

  function buildGaloisTables() {
    const exp = new Uint8Array(512);
    const log = new Uint8Array(256);
    let value = 1;
    for (let i = 0; i < 255; i += 1) {
      exp[i] = value;
      log[value] = i;
      value <<= 1;
      if (value & 0x100) value ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) {
      exp[i] = exp[i - 255];
    }
    return { exp, log };
  }

  const GF = buildGaloisTables();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF.exp[GF.log[a] + GF.log[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF.exp[i];
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i += 1) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j += 1) {
        rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      }
      rem[ecCount - 1] = gfMul(gen[ecCount], factor);
    }
    return rem;
  }

  function encodeUtf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(text));
    }
    const bytes = [];
    for (let i = 0; i < text.length; i += 1) {
      bytes.push(text.charCodeAt(i) & 0xff);
    }
    return bytes;
  }

  function selectQrVersion(byteLength) {
    for (let version = 1; version < QR_SPEC_M.length; version += 1) {
      const spec = QR_SPEC_M[version];
      const totalDataBytes = spec[2] * spec[3] + spec[4] * spec[5];
      const countBits = version <= 9 ? 8 : 16;
      const requiredBits = 4 + countBits + byteLength * 8;
      if (requiredBits <= totalDataBytes * 8) {
        return version;
      }
    }
    throw new Error('URL muito longa para codificação QR.');
  }

  function appendBits(bitBuffer, value, length) {
    for (let i = length - 1; i >= 0; i -= 1) {
      bitBuffer.push((value >>> i) & 1);
    }
  }

  function buildDataCodewords(bytes, version) {
    const spec = QR_SPEC_M[version];
    const totalDataBytes = spec[2] * spec[3] + spec[4] * spec[5];
    const totalDataBits = totalDataBytes * 8;
    const bits = [];

    appendBits(bits, 0x4, 4); // Modo Byte
    appendBits(bits, bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i += 1) {
      appendBits(bits, bytes[i], 8);
    }

    const terminator = Math.min(4, totalDataBits - bits.length);
    appendBits(bits, 0, terminator);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byteVal = 0;
      for (let b = 0; b < 8; b += 1) {
        byteVal = (byteVal << 1) | bits[i + b];
      }
      codewords.push(byteVal);
    }

    const padBytes = [0xec, 0x11];
    let padIndex = 0;
    while (codewords.length < totalDataBytes) {
      codewords.push(padBytes[padIndex]);
      padIndex ^= 1;
    }
    return codewords;
  }

  function interleaveCodewords(dataCodewords, version) {
    const [, ecPerBlock, g1Blocks, g1Len, g2Blocks, g2Len] = QR_SPEC_M[version];
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;

    for (let i = 0; i < g1Blocks; i += 1) {
      const slice = dataCodewords.slice(offset, offset + g1Len);
      offset += g1Len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, ecPerBlock));
    }
    for (let i = 0; i < g2Blocks; i += 1) {
      const slice = dataCodewords.slice(offset, offset + g2Len);
      offset += g2Len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, ecPerBlock));
    }

    const result = [];
    const maxDataLen = Math.max(g1Len, g2Len);
    for (let i = 0; i < maxDataLen; i += 1) {
      for (let b = 0; b < dataBlocks.length; b += 1) {
        if (i < dataBlocks[b].length) result.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i += 1) {
      for (let b = 0; b < ecBlocks.length; b += 1) {
        result.push(ecBlocks[b][i]);
      }
    }
    return result;
  }

  function createEmptyMatrix(size) {
    return Array.from({ length: size }, () => new Int8Array(size));
  }

  function setFunctionModule(modules, isFunction, row, col, isDark) {
    modules[row][col] = isDark ? 1 : 0;
    isFunction[row][col] = 1;
  }

  function drawFinderPattern(modules, isFunction, centerRow, centerCol) {
    const size = modules.length;
    for (let dr = -4; dr <= 4; dr += 1) {
      for (let dc = -4; dc <= 4; dc += 1) {
        const r = centerRow + dr;
        const c = centerCol + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dr), Math.abs(dc));
        const dark = dist !== 2 && dist !== 4;
        setFunctionModule(modules, isFunction, r, c, dark);
      }
    }
  }

  function drawAlignmentPattern(modules, isFunction, centerRow, centerCol) {
    for (let dr = -2; dr <= 2; dr += 1) {
      for (let dc = -2; dc <= 2; dc += 1) {
        const dist = Math.max(Math.abs(dr), Math.abs(dc));
        setFunctionModule(modules, isFunction, centerRow + dr, centerCol + dc, dist !== 1);
      }
    }
  }

  function reserveFormatAndVersionAreas(modules, isFunction, version) {
    const size = modules.length;
    for (let i = 0; i <= 8; i += 1) {
      if (i !== 6) {
        setFunctionModule(modules, isFunction, 8, i, false);
        setFunctionModule(modules, isFunction, i, 8, false);
      }
    }
    for (let i = 0; i < 8; i += 1) {
      setFunctionModule(modules, isFunction, 8, size - 1 - i, false);
    }
    for (let i = 0; i < 7; i += 1) {
      setFunctionModule(modules, isFunction, size - 1 - i, 8, false);
    }
    setFunctionModule(modules, isFunction, size - 8, 8, true); // Dark module

    if (version >= 7) {
      const bits = QR_VERSION_BITS[version];
      for (let i = 0; i < 18; i += 1) {
        const dark = ((bits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunctionModule(modules, isFunction, a, b, dark);
        setFunctionModule(modules, isFunction, b, a, dark);
      }
    }
  }

  function drawFunctionPatterns(modules, isFunction, version) {
    const size = modules.length;
    for (let i = 0; i < size; i += 1) {
      setFunctionModule(modules, isFunction, 6, i, i % 2 === 0);
      setFunctionModule(modules, isFunction, i, 6, i % 2 === 0);
    }

    drawFinderPattern(modules, isFunction, 3, 3);
    drawFinderPattern(modules, isFunction, 3, size - 4);
    drawFinderPattern(modules, isFunction, size - 4, 3);

    const centers = QR_ALIGNMENT_CENTERS[version];
    for (let i = 0; i < centers.length; i += 1) {
      for (let j = 0; j < centers.length; j += 1) {
        const isCorner =
          (i === 0 && j === 0) ||
          (i === 0 && j === centers.length - 1) ||
          (i === centers.length - 1 && j === 0);
        if (!isCorner) {
          drawAlignmentPattern(modules, isFunction, centers[i], centers[j]);
        }
      }
    }

    reserveFormatAndVersionAreas(modules, isFunction, version);
  }

  function placeDataBits(modules, isFunction, codewords) {
    const size = modules.length;
    let bitIndex = 0;
    const totalBits = codewords.length * 8;

    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step += 1) {
        const row = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx += 1) {
          const col = right - dx;
          if (isFunction[row][col]) continue;
          let dark = false;
          if (bitIndex < totalBits) {
            dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
            bitIndex += 1;
          }
          modules[row][col] = dark ? 1 : 0;
        }
      }
    }
  }

  function shouldInvertMask(mask, r, c) {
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

  function writeFormatBits(modules, mask) {
    const size = modules.length;
    const bits = QR_FORMAT_BITS_M[mask];
    const bit = (i) => ((bits >>> i) & 1) === 1 ? 1 : 0;

    for (let i = 0; i <= 5; i += 1) modules[8][i] = bit(14 - i);
    modules[8][7] = bit(8);
    modules[8][8] = bit(7);
    modules[7][8] = bit(6);
    for (let i = 0; i <= 5; i += 1) modules[5 - i][8] = bit(5 - i);

    for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = bit(i);
    for (let i = 0; i < 7; i += 1) modules[size - 1 - i][8] = bit(14 - i);
  }

  function computePenaltyScore(modules) {
    const size = modules.length;
    let penalty = 0;
    let darkCount = 0;

    for (let r = 0; r < size; r += 1) {
      let runColor = modules[r][0];
      let runLen = 1;
      darkCount += runColor;
      for (let c = 1; c < size; c += 1) {
        const val = modules[r][c];
        darkCount += val;
        if (val === runColor) {
          runLen += 1;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          runColor = val;
          runLen = 1;
        }
      }
    }

    for (let c = 0; c < size; c += 1) {
      let runColor = modules[0][c];
      let runLen = 1;
      for (let r = 1; r < size; r += 1) {
        const val = modules[r][c];
        if (val === runColor) {
          runLen += 1;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          runColor = val;
          runLen = 1;
        }
      }
    }

    for (let r = 0; r < size - 1; r += 1) {
      for (let c = 0; c < size - 1; c += 1) {
        const color = modules[r][c];
        if (
          color === modules[r][c + 1] &&
          color === modules[r + 1][c] &&
          color === modules[r + 1][c + 1]
        ) {
          penalty += 3;
        }
      }
    }

    const total = size * size;
    const balance = Math.abs(Math.floor((darkCount * 20) / total) - 10);
    penalty += balance * 10;
    return penalty;
  }

  function applyMaskAndPickBest(baseModules, isFunction) {
    const size = baseModules.length;
    let bestMask = 0;
    let bestScore = Infinity;
    let bestMatrix = null;

    for (let mask = 0; mask < 8; mask += 1) {
      const candidate = baseModules.map((row) => new Int8Array(row));
      for (let r = 0; r < size; r += 1) {
        for (let c = 0; c < size; c += 1) {
          if (!isFunction[r][c] && shouldInvertMask(mask, r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      writeFormatBits(candidate, mask);
      const score = computePenaltyScore(candidate);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestMatrix = candidate;
      }
    }

    return { matrix: bestMatrix, mask: bestMask };
  }

  function generateQrMatrix(text) {
    const bytes = encodeUtf8Bytes(String(text || ''));
    const version = selectQrVersion(bytes.length);
    const size = version * 4 + 17;
    const modules = createEmptyMatrix(size);
    const isFunction = createEmptyMatrix(size);

    drawFunctionPatterns(modules, isFunction, version);
    const dataCodewords = buildDataCodewords(bytes, version);
    const finalCodewords = interleaveCodewords(dataCodewords, version);
    placeDataBits(modules, isFunction, finalCodewords);

    const { matrix } = applyMaskAndPickBest(modules, isFunction);
    return matrix;
  }

  function createQrSvgElement(text) {
    const matrix = generateQrMatrix(text);
    const size = matrix.length;
    const quietZone = 4;
    const total = size + quietZone * 2;
    const parts = [];

    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (matrix[r][c] === 1) {
          parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR Code para abrir a versão mobile do Ritmo Wealth Pro');
    svg.setAttribute('shape-rendering', 'crispEdges');

    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('width', String(total));
    bg.setAttribute('height', String(total));
    bg.setAttribute('fill', '#ffffff');
    svg.appendChild(bg);

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', parts.join(''));
    path.setAttribute('fill', '#0a1b37');
    svg.appendChild(path);

    return svg;
  }

  /* ══════════════════════════════════════════════════════════════
     2. RESOLUÇÃO DA URL MOBILE & REGISTRO DO SERVICE WORKER
     ══════════════════════════════════════════════════════════════ */

  function resolveMobileAppUrl(currentHref) {
    const fallbackHref =
      typeof window !== 'undefined' && window.location ? window.location.href : '';
    const href = currentHref || fallbackHref;
    if (!href) return '';

    try {
      const parsed = new URL(href);
      parsed.search = '';
      parsed.hash = '';
      if (/\/[^/]+\.html$/i.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(/\/[^/]+\.html$/i, '/index.html');
      } else if (!parsed.pathname.endsWith('/')) {
        parsed.pathname = `${parsed.pathname}/`;
      }
      return parsed.toString();
    } catch (_) {
      return href;
    }
  }

  function registerServiceWorker() {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;
    if (window.location.protocol !== 'https:' && window.location.protocol !== 'http:') return;

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js', { scope: './' })
        .catch(() => {
          // Falha silenciosa em ambientes locais sem suporte a SW
        });
    });
  }

  function bindOfflineRetryButton() {
    if (typeof document === 'undefined') return;
    const retryBtn = document.getElementById('btn_offline_retry');
    if (!retryBtn) return;
    retryBtn.addEventListener('click', () => {
      window.location.reload();
    });
  }

  /* ══════════════════════════════════════════════════════════════
     3. BOTÃO DISCRETO DESKTOP "BAIXAR VERSÃO MOBILE" + MODAL QR
     Exibido apenas no Web Desktop (oculto no mobile/standalone).
     ══════════════════════════════════════════════════════════════ */

  function shouldShowDesktopMobileCta() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    const path = (window.location.pathname || '').toLowerCase();
    if (path.endsWith('offline.html') || path.endsWith('termos_privacidade.html')) {
      return false;
    }
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
      return false;
    }
    if (window.navigator && window.navigator.standalone === true) {
      return false;
    }
    return true;
  }

  function createSmartphoneIconSvg() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'pwa-mobile-cta-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '5');
    rect.setAttribute('y', '2');
    rect.setAttribute('width', '14');
    rect.setAttribute('height', '20');
    rect.setAttribute('rx', '2');
    rect.setAttribute('ry', '2');
    svg.appendChild(rect);

    const dot = document.createElementNS(SVG_NS, 'line');
    dot.setAttribute('x1', '12');
    dot.setAttribute('y1', '18');
    dot.setAttribute('x2', '12.01');
    dot.setAttribute('y2', '18');
    svg.appendChild(dot);

    return svg;
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', 'readonly');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(helper);
    return ok;
  }

  function createStepCard(titleText, bodyText) {
    const card = document.createElement('div');
    card.className = 'pwa-qr-step-card';

    const strong = document.createElement('strong');
    strong.textContent = titleText;
    card.appendChild(strong);

    const span = document.createElement('span');
    span.textContent = bodyText;
    card.appendChild(span);

    return card;
  }

  function buildMobileQrModal(mobileUrl) {
    const overlay = document.createElement('div');
    overlay.className = 'pwa-qr-overlay';
    overlay.id = 'pwa_mobile_qr_overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'pwa_qr_modal_title');

    const modal = document.createElement('div');
    modal.className = 'pwa-qr-modal';

    const header = document.createElement('div');
    header.className = 'pwa-qr-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'pwa-qr-title-wrap';

    const title = document.createElement('h3');
    title.id = 'pwa_qr_modal_title';
    title.textContent = 'Baixar versão mobile';
    titleWrap.appendChild(title);

    const subtitle = document.createElement('p');
    subtitle.textContent =
      'Escaneie o QR Code com a câmera do celular ou copie o link para instalar como aplicativo.';
    titleWrap.appendChild(subtitle);
    header.appendChild(titleWrap);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pwa-qr-close';
    closeBtn.setAttribute('aria-label', 'Fechar janela');
    closeBtn.textContent = '×';
    header.appendChild(closeBtn);
    modal.appendChild(header);

    const body = document.createElement('div');
    body.className = 'pwa-qr-body';

    const qrBox = document.createElement('div');
    qrBox.className = 'pwa-qr-box';
    qrBox.appendChild(createQrSvgElement(mobileUrl));
    body.appendChild(qrBox);

    const linkRow = document.createElement('div');
    linkRow.className = 'pwa-qr-link-row';

    const linkInput = document.createElement('input');
    linkInput.type = 'text';
    linkInput.className = 'pwa-qr-link-input';
    linkInput.readOnly = true;
    linkInput.value = mobileUrl;
    linkInput.setAttribute('aria-label', 'Link da versão mobile');
    linkInput.addEventListener('focus', () => linkInput.select());
    linkRow.appendChild(linkInput);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'pwa-qr-copy-btn';
    copyBtn.id = 'btn_copy_pwa_link';
    copyBtn.textContent = 'Copiar link';

    let copyTimer = null;
    copyBtn.addEventListener('click', () => {
      copyTextToClipboard(mobileUrl)
        .then(() => {
          copyBtn.textContent = 'Copiado!';
          copyBtn.classList.add('is-copied');
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            copyBtn.textContent = 'Copiar link';
            copyBtn.classList.remove('is-copied');
          }, 2200);
        })
        .catch(() => {
          linkInput.focus();
          linkInput.select();
        });
    });
    linkRow.appendChild(copyBtn);
    body.appendChild(linkRow);

    const steps = document.createElement('div');
    steps.className = 'pwa-qr-steps';
    steps.appendChild(
      createStepCard('iPhone (Safari)', 'Toque em Compartilhar e depois em "Adicionar à Tela de Início".')
    );
    steps.appendChild(
      createStepCard('Android (Chrome)', 'Toque no menu (⋮) e selecione "Instalar app" ou "Adicionar à tela inicial".')
    );
    body.appendChild(steps);

    modal.appendChild(body);
    overlay.appendChild(modal);

    const closeModal = () => {
      overlay.hidden = true;
    };

    closeBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeModal();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !overlay.hidden) {
        closeModal();
      }
    });

    return { overlay, openModal: () => { overlay.hidden = false; } };
  }

  function injectDesktopMobileCta() {
    if (!shouldShowDesktopMobileCta()) return;
    if (document.getElementById('pwa_mobile_cta_wrapper')) return;

    const mobileUrl = resolveMobileAppUrl();
    if (!mobileUrl) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'pwa-mobile-cta-wrapper';
    wrapper.id = 'pwa_mobile_cta_wrapper';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'pwa-mobile-cta-trigger';
    trigger.id = 'btn_baixar_versao_mobile';
    trigger.title = 'Abrir QR Code e link para instalar no celular';
    trigger.appendChild(createSmartphoneIconSvg());

    const label = document.createElement('span');
    label.textContent = 'Baixar versão mobile';
    trigger.appendChild(label);

    wrapper.appendChild(trigger);
    document.body.appendChild(wrapper);

    let modalRef = null;
    trigger.addEventListener('click', () => {
      if (!modalRef) {
        modalRef = buildMobileQrModal(mobileUrl);
        document.body.appendChild(modalRef.overlay);
      }
      modalRef.openModal();
    });
  }

  function bootstrapPwa() {
    registerServiceWorker();
    if (typeof document === 'undefined') return;

    const onReady = () => {
      bindOfflineRetryButton();
      injectDesktopMobileCta();
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', onReady);
    } else {
      onReady();
    }
  }

  bootstrapPwa();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      generateQrMatrix,
      resolveMobileAppUrl,
    };
  } else if (globalScope) {
    globalScope.RitmoPwa = {
      generateQrMatrix,
      resolveMobileAppUrl,
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
