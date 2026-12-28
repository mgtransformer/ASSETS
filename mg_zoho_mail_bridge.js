/**
 * MG Transformer ERP — Standardized Reusable Zoho Mail Direct-Send Bridge Module (v1.0)
 * Shared across: smart_quotation_pro.html, smart_proforma_invoice_pro.html, smart_po_pro.html,
 * and ready to drop into smart_delivery_challan_pro.html, Recon apps, and GST Tax Invoice PRO.
 *
 * Security:
 *  - Zero secrets hardcoded in client JS/HTML (BRIDGE_SECRET stays in browser localStorage only).
 *  - Strictly Zoho Mail India (mukund.gawale@mgtransformer.com) — never personal Gmail.
 *  - Respects per-app Owner/Staff lock guard (adapter.canSend) and auto-marks Sent (adapter.onSent).
 */
(function (global) {
  'use strict';

  const DEFAULT_BRIDGE_URL = 'https://mg-zoho-mail-bridge.mukund-gawale-0.workers.dev';
  const DEFAULT_FROM = 'mukund.gawale@mgtransformer.com';
  const ZOHO_WEB_HOST = 'mail.zoho.in';

  const LS_KEYS = {
    url: 'mg_zoho_bridge_url',
    key: 'mg_zoho_bridge_key',
    from: 'mg_zoho_from',
    contacts: 'mg_zoho_contacts_cache',
    cc: 'mg_zoho_email_cc',
    savedEmails: 'mg_zoho_saved_emails'
  };

  function lsGet(k, fallback = '') {
    try {
      const v = localStorage.getItem(k);
      return v !== null && v !== undefined ? v : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function lsSet(k, v) {
    try { localStorage.setItem(k, String(v ?? '')); } catch (_) {}
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // One-time seamless migration from legacy smart_quotation_pro localStorage keys
  function migrateLegacyKeys() {
    if (!lsGet(LS_KEYS.url)) {
      const oldUrl = lsGet('mg_quote_zoho_bridge_url').trim();
      if (oldUrl && !oldUrl.includes('mgtransformer-mumbai.workers.dev')) {
        lsSet(LS_KEYS.url, oldUrl);
      }
    }
    if (!lsGet(LS_KEYS.key)) {
      const oldKey = lsGet('mg_quote_zoho_bridge_key').trim();
      if (oldKey) lsSet(LS_KEYS.key, oldKey);
    }
    if (!lsGet(LS_KEYS.from)) {
      const oldFrom = lsGet('mg_quote_zoho_from').trim();
      if (oldFrom) lsSet(LS_KEYS.from, oldFrom);
    }
    if (!lsGet(LS_KEYS.contacts)) {
      const oldCache = lsGet('mg_quote_zoho_contacts_cache');
      if (oldCache) lsSet(LS_KEYS.contacts, oldCache);
    }
    if (!lsGet(LS_KEYS.cc)) {
      const oldCc = lsGet('mg_quote_email_cc');
      if (oldCc) lsSet(LS_KEYS.cc, oldCc);
    }
  }

  function getConfig() {
    migrateLegacyKeys();
    const rawUrl = lsGet(LS_KEYS.url).trim().replace(/\/+$/, '');
    // Upgrade legacy mumbai worker default automatically to the new hardened Worker
    const bridgeUrl = (!rawUrl || rawUrl.includes('mg-zoho-mail-bridge.mgtransformer-mumbai.workers.dev'))
      ? DEFAULT_BRIDGE_URL
      : rawUrl;
    const bridgeKey = lsGet(LS_KEYS.key).trim();
    const fromAddress = lsGet(LS_KEYS.from).trim() || DEFAULT_FROM;
    return { bridgeUrl, bridgeKey, fromAddress };
  }

  function saveConfig({ bridgeUrl, bridgeKey, fromAddress }) {
    const cleanUrl = String(bridgeUrl || DEFAULT_BRIDGE_URL).trim().replace(/\/+$/, '') || DEFAULT_BRIDGE_URL;
    const cleanKey = String(bridgeKey || '').trim();
    const cleanFrom = String(fromAddress || DEFAULT_FROM).trim() || DEFAULT_FROM;
    lsSet(LS_KEYS.url, cleanUrl);
    lsSet(LS_KEYS.key, cleanKey);
    lsSet(LS_KEYS.from, cleanFrom);
    // Keep legacy keys in sync for any older scripts
    lsSet('mg_quote_zoho_bridge_url', cleanUrl);
    lsSet('mg_quote_zoho_bridge_key', cleanKey);
    lsSet('mg_quote_zoho_from', cleanFrom);
    return { bridgeUrl: cleanUrl, bridgeKey: cleanKey, fromAddress: cleanFrom };
  }

  function getCachedZohoContacts() {
    try {
      const arr = JSON.parse(lsGet(LS_KEYS.contacts, '[]') || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function setCachedZohoContacts(list) {
    const clean = Array.isArray(list) ? list : [];
    lsSet(LS_KEYS.contacts, JSON.stringify(clean));
    lsSet('mg_quote_zoho_contacts_cache', JSON.stringify(clean));
  }

  function getSavedPartyEmails() {
    const merged = {};
    try { Object.assign(merged, JSON.parse(lsGet('mg_quote_client_emails', '{}') || '{}')); } catch (_) {}
    try { Object.assign(merged, JSON.parse(lsGet(LS_KEYS.savedEmails, '{}') || '{}')); } catch (_) {}
    return merged;
  }

  function rememberPartyEmail(partyName, email) {
    const key = String(partyName || '').trim().toLowerCase();
    const em = String(email || '').trim();
    if (!key || !em) return;
    const map = getSavedPartyEmails();
    map[key] = em;
    lsSet(LS_KEYS.savedEmails, JSON.stringify(map));
    lsSet('mg_quote_client_emails', JSON.stringify(map));
  }

  function notify(msg, type = 'success') {
    if (typeof global.showToast === 'function') {
      try { global.showToast(msg, type); return; } catch (_) {}
    }
    if (type === 'error') console.error('[MGZohoMailBridge]', msg);
    else console.log('[MGZohoMailBridge]', msg);
  }

  async function blobToBase64(blob) {
    return await new Promise((resolve, reject) => {
      const rd = new FileReader();
      rd.onload = () => resolve(String(rd.result || '').split(',')[1] || '');
      rd.onerror = () => reject(new Error('Failed to encode attachment.'));
      rd.readAsDataURL(blob);
    });
  }

  let _jsPdfLoadPromise = null;
  async function ensureJsPDF() {
    let JsPDF = (global.jspdf && global.jspdf.jsPDF) || global.jsPDF;
    if (JsPDF) return JsPDF;
    if (!_jsPdfLoadPromise) {
      _jsPdfLoadPromise = new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        sc.async = true;
        sc.onload = () => resolve((global.jspdf && global.jspdf.jsPDF) || global.jsPDF);
        sc.onerror = () => reject(new Error('Could not load jsPDF library.'));
        document.head.appendChild(sc);
      });
    }
    JsPDF = await _jsPdfLoadPromise;
    if (!JsPDF) throw new Error('PDF engine (jsPDF) failed to initialize.');
    return JsPDF;
  }

  let _modernShotLoadPromise = null;
  async function ensureModernScreenshot() {
    if (global.modernScreenshot && typeof global.modernScreenshot.domToCanvas === 'function') {
      return global.modernScreenshot;
    }
    if (!_modernShotLoadPromise) {
      _modernShotLoadPromise = new Promise((resolve) => {
        const sc = document.createElement('script');
        sc.src = 'https://' + 'cdn.jsdelivr.net/npm/modern-screenshot@4.6.0/dist/index.js';
        sc.async = true;
        sc.onload = () => resolve(global.modernScreenshot || null);
        sc.onerror = () => resolve(null);
        document.head.appendChild(sc);
      });
    }
    return await _modernShotLoadPromise;
  }

  function formatIsoDateIN(val) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(val || '').trim());
    return m ? `${m[3]}-${m[2]}-${m[1]}` : String(val || '');
  }

  async function inlineImageAsDataUrl(imgEl) {
    const src = imgEl.getAttribute('src') || '';
    if (!src || src.startsWith('data:')) return;
    try {
      const loaded = await new Promise((resolve, reject) => {
        const tmp = new Image();
        tmp.crossOrigin = 'anonymous';
        tmp.onload = () => resolve(tmp);
        tmp.onerror = reject;
        tmp.src = src;
        setTimeout(() => reject(new Error('timeout')), 3500);
      });
      const w = loaded.naturalWidth || loaded.width;
      const h = loaded.naturalHeight || loaded.height;
      if (!w || !h) return;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(loaded, 0, 0, w, h);
      imgEl.src = c.toDataURL('image/png');
    } catch (_) {}
  }

  async function renderElementNativeCanvas(el, widthPx, heightPx, scale) {
    const ms = await ensureModernScreenshot();
    if (ms && typeof ms.domToCanvas === 'function') {
      try {
        return await ms.domToCanvas(el, {
          scale,
          width: widthPx,
          height: heightPx,
          backgroundColor: '#ffffff',
          style: { margin: '0', boxShadow: 'none' }
        });
      } catch (e) {
        console.warn('Native browser SVG renderer fallback to html2canvas:', e);
      }
    }
    if (typeof global.html2canvas === 'function') {
      return await global.html2canvas(el, {
        scale,
        useCORS: true,
        allowTaint: false,
        logging: false,
        backgroundColor: '#ffffff',
        x: 0, y: 0,
        width: widthPx,
        height: heightPx,
        windowWidth: widthPx,
        windowHeight: heightPx,
        scrollX: 0, scrollY: 0
      });
    }
    throw new Error('No rendering engine available for PDF generation.');
  }

  async function buildSmartDomPdfBlob(origRoot) {
    const JsPDF = await ensureJsPDF();
    const clone = origRoot.cloneNode(true);

    const origInputs = origRoot.querySelectorAll('input, select, textarea');
    const cloneInputs = clone.querySelectorAll('input, select, textarea');
    origInputs.forEach((oi, idx) => {
      const ci = cloneInputs[idx];
      if (!ci) return;
      if (oi.type === 'hidden' || oi.type === 'checkbox') { ci.remove(); return; }
      const sp = document.createElement('span');
      let v = oi.tagName === 'SELECT'
        ? (oi.options[oi.selectedIndex]?.text || oi.value || '')
        : (oi.value || '');
      if (oi.type === 'date' && v) v = formatIsoDateIN(v);
      sp.textContent = v;
      sp.className = (ci.className || '').replace(/editable-input|overflow-hidden/g, '');
      sp.style.cssText = oi.tagName === 'TEXTAREA'
        ? 'display:block;white-space:pre-wrap;word-break:break-word;border:none;background:transparent;width:100%;height:auto;min-height:0;overflow:visible;line-height:1.4;color:#1c1c1e;'
        : 'display:inline-block;border:none;background:transparent;height:auto;overflow:visible;line-height:1.35;color:#1c1c1e;';
      ci.replaceWith(sp);
    });

    const origCanvases = origRoot.querySelectorAll('canvas');
    const cloneCanvases = clone.querySelectorAll('canvas');
    origCanvases.forEach((oc, idx) => {
      const cc = cloneCanvases[idx];
      if (!cc) return;
      try {
        const cs = global.getComputedStyle(oc);
        const hasSiblingImg = cc.parentElement && cc.parentElement.querySelector('img');
        if (cs.display === 'none' || oc.style.display === 'none' || hasSiblingImg) {
          cc.remove();
          return;
        }
        const im = document.createElement('img');
        im.src = oc.toDataURL('image/png');
        im.style.width = (oc.style.width || cs.width || '78px');
        im.style.height = (oc.style.height || cs.height || '78px');
        im.style.display = 'block';
        cc.replaceWith(im);
      } catch (_) {}
    });

    clone.querySelectorAll('.no-print, .no-print-discount, .no-print-advance, .hidden').forEach(n => n.remove());
    clone.querySelectorAll('[contenteditable="true"]').forEach(el => {
      el.removeAttribute('contenteditable');
      el.style.borderColor = 'transparent';
    });
    clone.querySelectorAll('*').forEach(el => {
      if (el.classList && el.classList.contains('overflow-hidden')) el.classList.remove('overflow-hidden');
      if (el.style && el.style.overflow === 'hidden') el.style.overflow = 'visible';
    });

    const PAGE_W_PX = 794;
    const pageW = 210;
    const pageH = 297;
    const marginX = 3;
    const marginY = 3.2;
    const usableW = pageW - marginX * 2;
    const usableH = pageH - marginY * 2;
    const maxPagePx = Math.floor(PAGE_W_PX * (usableH / usableW));

    const applyPageBoxStyle = (el) => {
      el.style.cssText = `width:${PAGE_W_PX}px;max-width:${PAGE_W_PX}px;min-height:0;height:auto;margin:0;padding:0;box-shadow:none;border:none;background:#ffffff;color:#1c1c1e;box-sizing:border-box;display:block;position:relative;overflow:visible;`;
    };
    if (!clone.classList.contains('pdf-export-root')) clone.classList.add('pdf-export-root');
    applyPageBoxStyle(clone);

    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-14000px;top:0;width:${PAGE_W_PX + 20}px;height:auto;overflow:visible;opacity:1;pointer-events:none;z-index:-1;background:#ffffff;`;
    host.appendChild(clone);
    document.body.appendChild(host);

    try {
      if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (_) {} }
      const imgs = Array.from(clone.querySelectorAll('img'));
      await Promise.all(imgs.map(im => inlineImageAsDataUrl(im)));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      const children = Array.from(clone.children).filter(ch => {
        const cs = global.getComputedStyle(ch);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && ch.offsetHeight > 0;
      });

      const pageGroups = [];
      let curGroup = [];
      let curH = 0;

      const makeTableChunk = (origTbl, theadEl, colgroupEl, rowNodes, keepTopMargin, keepBottomMargin) => {
        const t = origTbl.cloneNode(false);
        if (!keepTopMargin) t.removeAttribute('id');
        if (colgroupEl) t.appendChild(colgroupEl.cloneNode(true));
        if (theadEl) t.appendChild(theadEl.cloneNode(true));
        const tb = document.createElement('tbody');
        rowNodes.forEach(r => tb.appendChild(r));
        t.appendChild(tb);
        if (!keepTopMargin) t.style.marginTop = '0px';
        if (!keepBottomMargin) t.style.marginBottom = '0px';
        return t;
      };

      children.forEach(ch => {
        const cs = global.getComputedStyle(ch);
        const mt = parseFloat(cs.marginTop) || 0;
        const mb = parseFloat(cs.marginBottom) || 0;
        const blockH = ch.offsetHeight + mt + mb;

        // Fits cleanly on the current page as-is
        if ((curH + blockH) <= maxPagePx) {
          curGroup.push(ch);
          curH += blockH;
          return;
        }

        // Check if this block is a multi-row BOQ / Items table (repeat <thead> across pages like Chrome Print)
        const tbl = ch.tagName === 'TABLE'
          ? ch
          : (ch.children.length === 1 && ch.firstElementChild?.tagName === 'TABLE' ? ch.firstElementChild : null);
        const thead = tbl ? tbl.querySelector(':scope > thead') : null;
        const tbody = tbl ? tbl.querySelector(':scope > tbody') : null;
        const colgroup = tbl ? tbl.querySelector(':scope > colgroup') : null;
        const rows = tbody ? Array.from(tbody.querySelectorAll(':scope > tr')).filter(r => r.offsetHeight > 0) : [];

        if (tbl && thead && rows.length > 1) {
          const theadH = thead.offsetHeight || 28;
          const rowHeights = rows.map(r => r.offsetHeight || 24);
          let rIdx = 0;
          let isFirstChunk = true;

          while (rIdx < rows.length) {
            let avail = maxPagePx - curH - (isFirstChunk ? mt : 0) - 4;
            if (curGroup.length > 0 && (theadH + rowHeights[rIdx]) > avail) {
              pageGroups.push(curGroup);
              curGroup = [];
              curH = 0;
              avail = maxPagePx - 4;
            }

            let used = theadH;
            const chunkRows = [];
            while (rIdx < rows.length) {
              const rh = rowHeights[rIdx];
              if (chunkRows.length > 0 && (used + rh) > avail) break;
              chunkRows.push(rows[rIdx]);
              used += rh;
              rIdx++;
            }

            const isLastChunk = (rIdx >= rows.length);
            const chunkTbl = makeTableChunk(tbl, thead, colgroup, chunkRows, isFirstChunk, isLastChunk);
            let nodeToPush = chunkTbl;
            if (ch !== tbl) {
              const wrapClone = ch.cloneNode(false);
              if (!isFirstChunk) wrapClone.removeAttribute('id');
              wrapClone.appendChild(chunkTbl);
              nodeToPush = wrapClone;
            }

            curGroup.push(nodeToPush);
            curH += used + (isFirstChunk ? mt : 0) + (isLastChunk ? mb : 0);
            isFirstChunk = false;

            if (!isLastChunk) {
              pageGroups.push(curGroup);
              curGroup = [];
              curH = 0;
            }
          }
          return;
        }

        // Non-splittable section box (Header, Bill/Ship, Totals, SOW, MG/Client Scope, Notes, Bank/Sign)
        if (curGroup.length > 0) {
          pageGroups.push(curGroup);
          curGroup = [ch];
          curH = blockH;
        } else {
          curGroup.push(ch);
          curH += blockH;
        }
      });
      if (curGroup.length > 0) pageGroups.push(curGroup);

      const pdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      let pdfPageCount = 0;

      for (let i = 0; i < pageGroups.length; i++) {
        const pageWrap = clone.cloneNode(false);
        applyPageBoxStyle(pageWrap);
        pageGroups[i].forEach(ch => pageWrap.appendChild(ch));
        host.innerHTML = '';
        host.appendChild(pageWrap);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const actualH = Math.ceil(Math.max(pageWrap.scrollHeight, pageWrap.offsetHeight)) + 4;
        const renderScale = 2.4;
        const canvas = await renderElementNativeCanvas(pageWrap, PAGE_W_PX, actualH, renderScale);

        if (actualH <= maxPagePx * 1.04) {
          if (pdfPageCount > 0) pdf.addPage();
          const drawH = Math.min(usableH, actualH * (usableW / PAGE_W_PX));
          const drawW = drawH === usableH ? (PAGE_W_PX * (drawH / actualH)) : usableW;
          const offsetX = (pageW - drawW) / 2;
          pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', offsetX, marginY, drawW, drawH, undefined, 'FAST');
          pdfPageCount++;
        } else {
          const slicePx = Math.floor(maxPagePx * renderScale);
          let yOff = 0;
          while (yOff < canvas.height - 6) {
            const sh = Math.min(slicePx, canvas.height - yOff);
            const sc = document.createElement('canvas');
            sc.width = canvas.width;
            sc.height = sh;
            const sctx = sc.getContext('2d');
            sctx.fillStyle = '#ffffff';
            sctx.fillRect(0, 0, sc.width, sh);
            sctx.drawImage(canvas, 0, yOff, canvas.width, sh, 0, 0, canvas.width, sh);
            if (pdfPageCount > 0) pdf.addPage();
            const drawH = (sh / canvas.width) * usableW;
            pdf.addImage(sc.toDataURL('image/jpeg', 0.95), 'JPEG', marginX, marginY, usableW, drawH, undefined, 'FAST');
            pdfPageCount++;
            yOff += sh;
          }
        }
      }

      return pdf.output('blob');
    } finally {
      host.remove();
    }
  }

  async function pngBlobToPdfBlob(pngBlob) {
    const JsPDF = await ensureJsPDF();
    const dataUrl = await new Promise((resolve, reject) => {
      const rd = new FileReader();
      rd.onload = () => resolve(String(rd.result || ''));
      rd.onerror = () => reject(new Error('Failed to read image for PDF conversion.'));
      rd.readAsDataURL(pngBlob);
    });
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode rendered image for PDF.'));
      el.src = dataUrl;
    });
    const w = img.naturalWidth || img.width || 1240;
    const h = img.naturalHeight || img.height || 1754;

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = w;
    srcCanvas.height = h;
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    srcCtx.fillStyle = '#ffffff';
    srcCtx.fillRect(0, 0, w, h);
    srcCtx.drawImage(img, 0, 0, w, h);

    const pdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    const pageW = pdf.internal.pageSize.getWidth();   // 210 mm
    const pageH = pdf.internal.pageSize.getHeight();  // 297 mm
    const marginX = 7.5;
    const marginY = 8.5;
    const usableW = pageW - marginX * 2;              // 195 mm
    const usableH = pageH - marginY * 2;              // 280 mm
    const pxPerMm = w / usableW;
    const maxSlicePx = Math.floor(usableH * pxPerMm);

    // Helper: check if a horizontal pixel row is nearly pure white
    const isWhiteRow = (rowData, rowOffset, widthPx) => {
      const xStart = Math.floor(widthPx * 0.015);
      const xEnd = Math.ceil(widthPx * 0.985);
      const step = Math.max(1, Math.floor(widthPx / 450));
      let total = 0;
      let nonWhite = 0;
      for (let x = xStart; x < xEnd; x += step) {
        const idx = rowOffset + x * 4;
        const r = rowData[idx];
        const g = rowData[idx + 1];
        const b = rowData[idx + 2];
        total++;
        if (r < 245 || g < 245 || b < 245) nonWhite++;
      }
      return total > 0 && (nonWhite / total) <= 0.004;
    };

    // Fits comfortably on a single A4 page (<= 3% tolerance)
    if (h <= Math.ceil(maxSlicePx * 1.03)) {
      const ratio = Math.min(usableW / w, usableH / h);
      const drawW = w * ratio;
      const drawH = h * ratio;
      const offsetX = (pageW - drawW) / 2;
      const sliceUrl = srcCanvas.toDataURL('image/jpeg', 0.95);
      pdf.addImage(sliceUrl, 'JPEG', offsetX, marginY, drawW, drawH, undefined, 'FAST');
      return pdf.output('blob');
    }

    // Multi-page A4 pagination with whitespace-aware section breaks
    const bandTargetPx = Math.max(8, Math.round(pxPerMm * 2.2)); // ~2.2mm gap between boxes
    let curY = 0;
    let pageIdx = 0;

    while (curY < h - 10 && pageIdx < 20) {
      let nextY;
      if (h - curY <= maxSlicePx) {
        nextY = h;
      } else {
        const targetY = Math.min(h, curY + maxSlicePx);
        const searchTop = curY + Math.floor(maxSlicePx * 0.58);
        const searchH = targetY - searchTop + 1;
        let chosenY = targetY;

        if (searchH > 10) {
          const imgData = srcCtx.getImageData(0, searchTop, w, searchH).data;
          let runLen = 0;
          let fallbackCut = -1;
          for (let y = targetY; y >= searchTop; y--) {
            const relRow = y - searchTop;
            if (isWhiteRow(imgData, relRow * w * 4, w)) {
              runLen++;
              if (fallbackCut === -1 && runLen >= 3) {
                fallbackCut = y + Math.floor(runLen / 2);
              }
              if (runLen >= bandTargetPx) {
                chosenY = y + Math.floor(runLen / 2);
                break;
              }
            } else {
              runLen = 0;
            }
          }
          if (chosenY === targetY && fallbackCut > searchTop) {
            chosenY = fallbackCut;
          }
        }
        nextY = Math.max(curY + Math.floor(maxSlicePx * 0.35), chosenY);
      }

      const sliceH = Math.max(1, nextY - curY);
      const sliceCanvas = document.createElement('canvas');
      sliceCanvas.width = w;
      sliceCanvas.height = sliceH;
      const sliceCtx = sliceCanvas.getContext('2d');
      sliceCtx.fillStyle = '#ffffff';
      sliceCtx.fillRect(0, 0, w, sliceH);
      sliceCtx.drawImage(srcCanvas, 0, curY, w, sliceH, 0, 0, w, sliceH);

      if (pageIdx > 0) pdf.addPage();
      const drawH = sliceH / pxPerMm;
      const sliceUrl = sliceCanvas.toDataURL('image/jpeg', 0.95);
      pdf.addImage(sliceUrl, 'JPEG', marginX, marginY, usableW, drawH, undefined, 'FAST');

      // Advance curY and trim leading blank whitespace at the top of the next page
      curY = nextY;
      if (curY < h) {
        const trimScanH = Math.min(Math.round(pxPerMm * 12), h - curY);
        if (trimScanH > 0) {
          const trimData = srcCtx.getImageData(0, curY, w, trimScanH).data;
          let skip = 0;
          while (skip < trimScanH && isWhiteRow(trimData, skip * w * 4, w)) skip++;
          if (skip > 2) curY += (skip - 2);
        }
      }
      pageIdx++;
    }

    return pdf.output('blob');
  }

  let activeAdapter = null;

  function ensureModalDOM() {
    if (document.getElementById('mg-zoho-email-modal')) return;

    const style = document.createElement('style');
    style.id = 'mg-zoho-email-modal-styles';
    style.textContent = `
      .mgz-suggest-box {
        position: absolute; left: 0; right: 0; top: 100%; z-index: 90;
        background: #ffffff; border: 1px solid #cbd5e1; border-radius: 0.5rem;
        box-shadow: 0 12px 28px rgba(15,23,42,0.18); max-height: 210px;
        overflow-y: auto; display: none; margin-top: 2px;
      }
      .mgz-suggest-item {
        padding: 7px 10px; cursor: pointer; font-size: 11.5px;
        border-bottom: 1px solid #f1f5f9; display: flex;
        align-items: center; justify-content: space-between; gap: 8px;
      }
      .mgz-suggest-item:last-child { border-bottom: none; }
      .mgz-suggest-item:hover { background: #eff6ff; }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement('div');
    wrap.id = 'mg-zoho-email-modal';
    wrap.className = 'fixed inset-0 bg-slate-900/80 hidden z-[162] flex items-center justify-center p-3 modal-backdrop no-print';
    wrap.innerHTML = `
      <div id="mg-zoho-email-card" class="bg-white rounded-xl shadow-2xl max-w-lg w-full flex flex-col overflow-hidden border border-slate-200">
        <div class="px-4 py-3 bg-slate-900 text-white border-b-2 border-orange-500 flex justify-between items-center gap-2">
          <div class="min-w-0">
            <h3 id="mgz-modal-title" class="font-black text-sm sm:text-base flex items-center gap-2 truncate">
              <i class="fa-solid fa-envelope-open-text text-orange-400"></i> Direct Zoho Mail Dispatch
            </h3>
            <p id="mgz-filename-preview" class="text-[10.5px] text-slate-300 font-semibold truncate mt-0.5">mukund.gawale@mgtransformer.com</p>
          </div>
          <button type="button" id="mgz-close-btn" class="text-slate-300 hover:text-white p-1 transition" title="Close">
            <i class="fa-solid fa-xmark text-lg"></i>
          </button>
        </div>

        <div class="p-4 space-y-3 max-h-[80vh] overflow-y-auto text-xs">
          <!-- Zoho Bridge Status Bar -->
          <div id="mgz-status-bar" class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
            <div id="mgz-status-text" class="text-[11px] font-bold text-slate-700 leading-tight min-w-0">
              Checking Zoho Mail Bridge...
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" id="mgz-sync-btn" class="bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 px-2 py-1 rounded text-[10px] font-black transition">
                <i class="fa-solid fa-rotate mr-0.5"></i>Sync
              </button>
              <button type="button" id="mgz-setup-toggle-btn" class="bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 px-2 py-1 rounded text-[10px] font-black transition">
                <i class="fa-solid fa-key mr-0.5"></i>Setup
              </button>
            </div>
          </div>

          <!-- Collapsible Inline Bridge Setup Drawer -->
          <div id="mgz-setup-panel" class="hidden bg-blue-50/70 border border-blue-200 rounded-lg p-3 space-y-2">
            <div class="text-[10px] font-black uppercase tracking-wider text-blue-900 flex items-center justify-between">
              <span><i class="fa-solid fa-shield-halved mr-1 text-blue-700"></i>Cloudflare Zoho Bridge Setup (Saved Once For All ERP Tools)</span>
            </div>
            <div class="space-y-1.5">
              <input type="url" id="mgz-cfg-url" class="w-full border border-slate-300 rounded-md px-2.5 py-1.5 text-[11px] font-mono font-bold bg-white" placeholder="https://mg-zoho-mail-bridge.mukund-gawale-0.workers.dev">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <input type="email" id="mgz-cfg-from" class="w-full border border-slate-300 rounded-md px-2.5 py-1.5 text-[11px] font-bold bg-white" placeholder="mukund.gawale@mgtransformer.com">
                <div class="relative">
                  <input type="password" id="mgz-cfg-key" class="w-full border border-slate-300 rounded-md px-2.5 py-1.5 pr-8 text-[11px] font-mono font-bold bg-white" placeholder="Bridge Secret (mgz_...)">
                  <button type="button" id="mgz-cfg-eye" class="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-blue-700">
                    <i class="fa-solid fa-eye text-xs"></i>
                  </button>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2 pt-0.5">
                <span id="mgz-cfg-feedback" class="text-[10px] font-bold text-slate-600"></span>
                <button type="button" id="mgz-cfg-save-btn" class="bg-blue-700 hover:bg-blue-800 text-white px-3 py-1.5 rounded-md text-[10.5px] font-black shadow-sm transition">
                  <i class="fa-solid fa-plug-circle-check mr-1"></i>Save &amp; Test Connection
                </button>
              </div>
            </div>
          </div>

          <!-- Recipients with Zoho + Master Autocomplete -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div class="relative">
              <label class="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-0.5">To (Search Zoho / ERP Contacts)</label>
              <input type="text" id="mgz-to" autocomplete="off" class="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 focus:border-blue-600 outline-none" placeholder="Type name or email...">
              <div id="mgz-to-suggest" class="mgz-suggest-box"></div>
            </div>
            <div class="relative">
              <label class="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-0.5">CC (Optional)</label>
              <input type="text" id="mgz-cc" autocomplete="off" class="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 focus:border-blue-600 outline-none" placeholder="optional@company.com">
              <div id="mgz-cc-suggest" class="mgz-suggest-box"></div>
            </div>
          </div>

          <!-- Subject -->
          <div>
            <label class="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-0.5">Subject</label>
            <input type="text" id="mgz-subject" class="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-800 focus:border-blue-600 outline-none">
          </div>

          <!-- Body -->
          <div>
            <div class="flex justify-between items-center mb-0.5">
              <label class="text-[10px] font-black uppercase tracking-wider text-slate-500">Email Message</label>
              <button type="button" id="mgz-copy-btn" class="text-[10px] font-bold text-blue-700 hover:underline">
                <i class="fa-regular fa-copy mr-0.5"></i>Copy Subject &amp; Body
              </button>
            </div>
            <textarea id="mgz-body" rows="6" class="w-full border border-slate-300 rounded-lg p-2 text-[11.5px] font-medium text-slate-800 focus:border-blue-600 outline-none leading-snug"></textarea>
            <div class="mt-1 flex items-center gap-1.5 text-[10px] font-semibold text-emerald-700">
              <i class="fa-solid fa-signature text-orange-600"></i>
              <span>Your official MG Transformer Zoho HTML signature (with logo &amp; Digital Card QR) is auto-attached on send.</span>
            </div>
          </div>

          <!-- Attachment Mode + Direct Zoho Send Box -->
          <div class="bg-blue-50 border-2 border-blue-200 rounded-lg p-3 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-[10px] font-black uppercase tracking-wider text-blue-900">Attachment:</span>
                <select id="mgz-attach-mode" class="border border-blue-300 bg-white rounded px-2 py-1 text-[11px] font-bold text-slate-800 outline-none focus:border-blue-600">
                  <option value="pdf" selected>Auto-Attach PDF (Recommended)</option>
                  <option value="file">Attach Saved PDF from PC (Chrome Print)</option>
                  <option value="png">Auto-Attach Ultra-HD PNG</option>
                  <option value="none">No Attachment (Text Only)</option>
                </select>
              </div>
              <button type="button" id="mgz-print-pdf-btn" class="bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 px-2 py-1 rounded text-[10px] font-black transition" title="Save Vector PDF via Print dialog">
                <i class="fa-solid fa-print mr-1 text-rose-600"></i>Save / Print PDF
              </button>
            </div>
            <div id="mgz-custom-file-row" class="hidden flex items-center justify-between gap-2 bg-white border border-blue-200 rounded-md px-2.5 py-1.5">
              <input type="file" id="mgz-custom-file" accept=".pdf,.png,.jpg,.jpeg" class="hidden">
              <span id="mgz-custom-file-label" class="text-[10.5px] font-semibold text-slate-600 truncate">No PDF selected yet</span>
              <button type="button" id="mgz-custom-file-btn" class="shrink-0 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-300 px-2 py-0.5 rounded text-[10px] font-black transition">
                <i class="fa-solid fa-folder-open mr-1"></i>Choose PDF
              </button>
            </div>

            <button type="button" id="mgz-send-btn" class="w-full bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider transition flex items-center justify-center gap-2 shadow-md">
              <i class="fa-solid fa-paper-plane"></i> Send Directly via Zoho Mail Now
            </button>
            <div class="flex items-center justify-between text-[10px] text-blue-800 font-semibold">
              <span id="mgz-from-badge" class="font-mono truncate">From: mukund.gawale@mgtransformer.com</span>
              <span class="text-emerald-700 font-bold"><i class="fa-solid fa-circle-check mr-0.5"></i>Auto-marks Sent</span>
            </div>
          </div>

          <!-- Zoho-Only External Fallbacks (No Personal Gmail) -->
          <div class="pt-1 border-t border-slate-100 space-y-1.5">
            <div class="text-[10px] font-black uppercase tracking-wider text-slate-500">Or Open Fallback Draft:</div>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" id="mgz-zoho-web-btn" class="bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-300 px-3 py-2 rounded-lg text-xs font-black transition flex items-center justify-center gap-1.5">
                <i class="fa-solid fa-envelope-open-text"></i> Zoho Webmail
              </button>
              <button type="button" id="mgz-mailto-btn" class="bg-slate-800 hover:bg-slate-900 text-white px-3 py-2 rounded-lg text-xs font-black transition flex items-center justify-center gap-1.5">
                <i class="fa-solid fa-paper-plane"></i> Default Mail App
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    // Wire static modal event listeners once
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
    document.getElementById('mgz-close-btn').addEventListener('click', closeModal);
    document.getElementById('mgz-sync-btn').addEventListener('click', () => syncContacts(false));
    document.getElementById('mgz-setup-toggle-btn').addEventListener('click', () => {
      const panel = document.getElementById('mgz-setup-panel');
      panel.classList.toggle('hidden');
    });
    document.getElementById('mgz-cfg-eye').addEventListener('click', () => {
      const inp = document.getElementById('mgz-cfg-key');
      const ic = document.querySelector('#mgz-cfg-eye i');
      if (inp.type === 'password') { inp.type = 'text'; ic.className = 'fa-solid fa-eye-slash text-xs'; }
      else { inp.type = 'password'; ic.className = 'fa-solid fa-eye text-xs'; }
    });
    document.getElementById('mgz-cfg-save-btn').addEventListener('click', saveAndTestConfig);
    document.getElementById('mgz-copy-btn').addEventListener('click', copyDraft);
    document.getElementById('mgz-print-pdf-btn').addEventListener('click', () => {
      if (activeAdapter && typeof activeAdapter.onPrintPdf === 'function') {
        activeAdapter.onPrintPdf();
      } else {
        global.print();
      }
    });
    const attachSel = document.getElementById('mgz-attach-mode');
    const customRow = document.getElementById('mgz-custom-file-row');
    const customInp = document.getElementById('mgz-custom-file');
    const customLbl = document.getElementById('mgz-custom-file-label');
    document.getElementById('mgz-custom-file-btn').addEventListener('click', () => customInp.click());
    attachSel.addEventListener('change', () => {
      const isFile = attachSel.value === 'file';
      customRow.classList.toggle('hidden', !isFile);
      if (isFile && (!customInp.files || !customInp.files.length)) customInp.click();
    });
    customInp.addEventListener('change', () => {
      const f = customInp.files && customInp.files[0];
      customLbl.textContent = f ? `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)` : 'No PDF selected yet';
    });
    document.getElementById('mgz-send-btn').addEventListener('click', sendDirect);
    document.getElementById('mgz-zoho-web-btn').addEventListener('click', () => launchFallback('zoho'));
    document.getElementById('mgz-mailto-btn').addEventListener('click', () => launchFallback('mailto'));

    ['mgz-to', 'mgz-cc'].forEach(id => {
      const inp = document.getElementById(id);
      const dd = document.getElementById(id + '-suggest');
      inp.addEventListener('input', () => renderSuggestions(id, id + '-suggest'));
      inp.addEventListener('focus', () => renderSuggestions(id, id + '-suggest'));
      document.addEventListener('click', (e) => {
        if (e.target !== inp && !dd.contains(e.target)) dd.style.display = 'none';
      });
    });
  }

  function getMergedContacts() {
    const seen = new Set();
    const list = [];
    const add = (name, email, source) => {
      const em = String(email || '').trim();
      if (!em || !em.includes('@')) return;
      const key = em.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ name: String(name || '').trim(), email: em, source: source || 'Saved' });
    };

    getCachedZohoContacts().forEach(c => add(c.name || c.displayName || '', c.email || c.emailId || '', 'Zoho'));

    if (activeAdapter && typeof activeAdapter.getLocalContacts === 'function') {
      try {
        (activeAdapter.getLocalContacts() || []).forEach(c => add(c.name, c.email, c.source || 'ERP'));
      } catch (_) {}
    }

    const saved = getSavedPartyEmails();
    Object.entries(saved).forEach(([k, v]) => add(k, v, 'Saved'));
    return list;
  }

  function renderSuggestions(inputId, dropdownId) {
    const inp = document.getElementById(inputId);
    const dd = document.getElementById(dropdownId);
    if (!inp || !dd) return;
    const parts = inp.value.split(',');
    const q = (parts[parts.length - 1] || '').trim().toLowerCase();
    const all = getMergedContacts();
    const matches = q
      ? all.filter(c => c.email.toLowerCase().includes(q) || c.name.toLowerCase().includes(q))
      : all;
    if (!matches.length) { dd.style.display = 'none'; return; }

    dd.innerHTML = '';
    matches.slice(0, 12).forEach(m => {
      const row = document.createElement('div');
      row.className = 'mgz-suggest-item';
      const badgeCls = m.source === 'Zoho'
        ? 'bg-blue-100 text-blue-800'
        : (m.source === 'Vendor' ? 'bg-orange-100 text-orange-800' : 'bg-emerald-100 text-emerald-800');
      row.innerHTML = `
        <div class="min-w-0 truncate">
          <strong class="text-slate-800">${esc(m.name || m.email)}</strong>
          ${m.name ? ` <span class="text-[10px] text-slate-500">&lt;${esc(m.email)}&gt;</span>` : ''}
        </div>
        <span class="text-[9px] font-black uppercase px-1.5 py-0.5 rounded shrink-0 ${badgeCls}">${esc(m.source)}</span>
      `;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        parts[parts.length - 1] = m.email;
        inp.value = parts.map(p => p.trim()).filter(Boolean).join(', ');
        dd.style.display = 'none';
      });
      dd.appendChild(row);
    });
    dd.style.display = 'block';
  }

  function updateStatusUI() {
    const { bridgeUrl, bridgeKey, fromAddress } = getConfig();
    const stEl = document.getElementById('mgz-status-text');
    const fromBadge = document.getElementById('mgz-from-badge');
    const setupPanel = document.getElementById('mgz-setup-panel');
    const sendBtn = document.getElementById('mgz-send-btn');

    if (fromBadge) fromBadge.textContent = 'From: ' + fromAddress;
    document.getElementById('mgz-cfg-url').value = bridgeUrl;
    document.getElementById('mgz-cfg-from').value = fromAddress;
    document.getElementById('mgz-cfg-key').value = bridgeKey;

    const cachedCount = getCachedZohoContacts().length;
    if (bridgeUrl && bridgeKey) {
      if (stEl) {
        stEl.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Zoho Bridge Ready &bull; <b>${cachedCount}</b> contacts loaded`;
      }
      if (setupPanel) setupPanel.classList.add('hidden');
      if (sendBtn) sendBtn.classList.remove('opacity-70');
    } else {
      if (stEl) {
        stEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-amber-500 mr-1"></i>Enter your one-time <b>Bridge Secret</b> below to enable Direct Zoho Mail Send.`;
      }
      if (setupPanel) setupPanel.classList.remove('hidden');
      if (sendBtn) sendBtn.classList.add('opacity-70');
    }
  }

  async function testHealth(cfg) {
    const { bridgeUrl, bridgeKey } = cfg || getConfig();
    if (!bridgeUrl || !bridgeKey) throw new Error('Bridge URL and Bridge Secret are required.');
    const res = await fetch(bridgeUrl + '/health', {
      method: 'GET',
      headers: { 'x-bridge-key': bridgeKey }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || ('HTTP ' + res.status));
    if (data.zohoReady === false) {
      throw new Error('Zoho OAuth secrets missing on Worker: ' + (data.missingSecrets || []).join(', '));
    }
    return data;
  }

  async function syncContacts(silent = false) {
    const { bridgeUrl, bridgeKey } = getConfig();
    const stEl = document.getElementById('mgz-status-text');
    if (!bridgeUrl || !bridgeKey) {
      if (!silent) {
        document.getElementById('mgz-setup-panel')?.classList.remove('hidden');
        notify('Enter your Bridge Secret first to sync Zoho Contacts.', 'warn');
      }
      return [];
    }
    if (stEl && !silent) {
      stEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-blue-600 mr-1"></i>Syncing Zoho Mail contacts...';
    }
    try {
      const res = await fetch(bridgeUrl + '/contacts', {
        method: 'GET',
        headers: { 'x-bridge-key': bridgeKey }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || ('HTTP ' + res.status));
      const contacts = Array.isArray(data.contacts) ? data.contacts : [];
      setCachedZohoContacts(contacts);
      if (stEl) {
        stEl.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Zoho Bridge Connected &bull; <b>${contacts.length}</b> contacts synced`;
      }
      if (!silent) notify(`Synced ${contacts.length} Zoho Mail contacts!`, 'success');
      return contacts;
    } catch (err) {
      if (stEl) {
        stEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-amber-600 mr-1"></i>Bridge check failed: ${esc(err.message)}`;
      }
      if (!silent) notify('Zoho contacts sync failed: ' + err.message, 'error');
      return [];
    }
  }

  async function saveAndTestConfig() {
    const fb = document.getElementById('mgz-cfg-feedback');
    const btn = document.getElementById('mgz-cfg-save-btn');
    const orig = btn.innerHTML;
    const cfg = saveConfig({
      bridgeUrl: document.getElementById('mgz-cfg-url').value,
      fromAddress: document.getElementById('mgz-cfg-from').value,
      bridgeKey: document.getElementById('mgz-cfg-key').value
    });

    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Testing...';
    if (fb) fb.innerHTML = '<span class="text-blue-700">Verifying Worker &amp; Zoho .in OAuth...</span>';
    try {
      await testHealth(cfg);
      const contacts = await syncContacts(true);
      updateStatusUI();
      if (fb) fb.innerHTML = `<span class="text-emerald-700">Connected (${contacts.length} contacts)!</span>`;
      notify(`Zoho Mail Bridge connected! Synced ${contacts.length} contacts.`, 'success');
    } catch (err) {
      if (fb) fb.innerHTML = `<span class="text-red-600">${esc(err.message)}</span>`;
      notify('Bridge connection test failed: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  }

  async function buildAttachment(mode, baseFileName) {
    if (mode === 'none' || !activeAdapter) return null;
    const safeBase = String(baseFileName || 'MG_Document').replace(/[\/\\:*?"<>|]+/g, '_');

    if (mode === 'file') {
      const f = document.getElementById('mgz-custom-file')?.files?.[0];
      if (!f) throw new Error('Please choose your saved PDF file first.');
      const base64 = await blobToBase64(f);
      return { fileName: f.name || (safeBase + '.pdf'), mimeType: f.type || 'application/pdf', base64 };
    }

    if (mode === 'pdf') {
      let pdfBlob = null;
      if (typeof activeAdapter.getPdfBlob === 'function') {
        pdfBlob = await activeAdapter.getPdfBlob();
      } else {
        const domRoot = (typeof activeAdapter.getPdfRoot === 'function' ? activeAdapter.getPdfRoot() : null)
          || document.getElementById('document-area')
          || document.getElementById('po-a4-sheet');
        if (domRoot) {
          pdfBlob = await buildSmartDomPdfBlob(domRoot);
        } else if (typeof activeAdapter.getPngBlob === 'function') {
          const pngBlob = await activeAdapter.getPngBlob();
          pdfBlob = await pngBlobToPdfBlob(pngBlob);
        }
      }
      if (!pdfBlob) throw new Error('Could not generate PDF attachment.');
      const base64 = await blobToBase64(pdfBlob);
      return { fileName: safeBase + '.pdf', mimeType: 'application/pdf', base64 };
    }

    if (mode === 'png') {
      if (typeof activeAdapter.getPngBlob !== 'function') {
        throw new Error('Ultra-HD PNG generator is not configured for this tool.');
      }
      const pngBlob = await activeAdapter.getPngBlob();
      const base64 = await blobToBase64(pngBlob);
      return { fileName: safeBase + '_HD.png', mimeType: 'image/png', base64 };
    }

    return null;
  }

  async function sendDirect() {
    if (activeAdapter && typeof activeAdapter.canSend === 'function') {
      if (!activeAdapter.canSend()) return;
    }
    const { bridgeUrl, bridgeKey, fromAddress } = getConfig();
    if (!bridgeUrl || !bridgeKey) {
      document.getElementById('mgz-setup-panel')?.classList.remove('hidden');
      document.getElementById('mgz-cfg-key')?.focus();
      notify('Enter your Bridge Secret in Setup above first.', 'warn');
      return;
    }

    const to = (document.getElementById('mgz-to')?.value || '').trim();
    const cc = (document.getElementById('mgz-cc')?.value || '').trim();
    const subject = (document.getElementById('mgz-subject')?.value || '').trim();
    const content = (document.getElementById('mgz-body')?.value || '').trim();
    const attachMode = document.getElementById('mgz-attach-mode')?.value || 'pdf';

    if (!to) { notify('Enter at least one recipient email in To.', 'error'); return; }
    if (!subject) { notify('Email subject cannot be empty.', 'error'); return; }

    const btn = document.getElementById('mgz-send-btn');
    const origHtml = btn.innerHTML;
    btn.disabled = true;

    try {
      const draft = activeAdapter && typeof activeAdapter.getDraft === 'function' ? activeAdapter.getDraft() : {};
      let attachment = null;
      if (attachMode !== 'none') {
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Preparing ${attachMode.toUpperCase()} Attachment...`;
        attachment = await buildAttachment(attachMode, draft.baseFileName);
      }

      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending via Zoho Mail...';
      const res = await fetch(bridgeUrl + '/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-key': bridgeKey
        },
        body: JSON.stringify({
          fromAddress,
          toAddress: to,
          ccAddress: cc,
          subject,
          content,
          appendSignature: true,
          attachment
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || ('HTTP ' + res.status));

      if (draft.partyName) rememberPartyEmail(draft.partyName, to);
      lsSet(LS_KEYS.cc, cc);
      lsSet('mg_quote_email_cc', cc);

      if (activeAdapter && typeof activeAdapter.onSent === 'function') {
        await activeAdapter.onSent('Zoho Direct Mail');
      }
      closeModal();
      const docLabel = activeAdapter?.docLabel || 'Document';
      notify(`${docLabel} sent directly via Zoho Mail${attachment ? ' with ' + attachment.fileName : ''} & marked Sent!`, 'success');
    } catch (err) {
      notify('Zoho Mail send failed: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  function copyDraft() {
    const sub = document.getElementById('mgz-subject')?.value || '';
    const body = document.getElementById('mgz-body')?.value || '';
    const txt = `Subject: ${sub}\n\n${body}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => notify('Subject & body copied!', 'success'));
    }
  }

  function launchFallback(mode) {
    if (activeAdapter && typeof activeAdapter.canSend === 'function') {
      if (!activeAdapter.canSend()) return;
    }
    const to = (document.getElementById('mgz-to')?.value || '').trim();
    const cc = (document.getElementById('mgz-cc')?.value || '').trim();
    const subject = (document.getElementById('mgz-subject')?.value || '').trim();
    const body = (document.getElementById('mgz-body')?.value || '').trim();
    const draft = activeAdapter && typeof activeAdapter.getDraft === 'function' ? activeAdapter.getDraft() : {};

    if (draft.partyName && to) rememberPartyEmail(draft.partyName, to);
    lsSet(LS_KEYS.cc, cc);

    if (activeAdapter && typeof activeAdapter.onSent === 'function') {
      try { activeAdapter.onSent(mode === 'zoho' ? 'Zoho Web' : 'Mail App'); } catch (_) {}
    }

    if (mode === 'zoho') {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(body).catch(() => {});
      }
      const params = new URLSearchParams();
      if (to) params.set('to', to);
      if (cc) params.set('cc', cc);
      if (subject) params.set('subject', subject);
      if (body) params.set('body', body);
      global.open('https://' + ZOHO_WEB_HOST + '/zm/#compose?' + params.toString(), '_blank', 'noopener,noreferrer');
      closeModal();
      notify('Opened Zoho Webmail! Draft body copied to clipboard (Ctrl+V if needed).', 'success');
    } else {
      const qp = [];
      if (cc) qp.push('cc=' + encodeURIComponent(cc));
      qp.push('subject=' + encodeURIComponent(subject));
      qp.push('body=' + encodeURIComponent(body));
      global.location.href = 'mailto:' + encodeURIComponent(to) + '?' + qp.join('&');
      closeModal();
      notify('Opening default email app with pre-filled draft.', 'success');
    }
  }

  function openModal() {
    if (activeAdapter && typeof activeAdapter.canSend === 'function') {
      if (!activeAdapter.canSend()) return;
    }
    ensureModalDOM();

    const draft = (activeAdapter && typeof activeAdapter.getDraft === 'function') ? (activeAdapter.getDraft() || {}) : {};
    const docLabel = activeAdapter?.docLabel || 'Document';
    const titleEl = document.getElementById('mgz-modal-title');
    if (titleEl) {
      titleEl.innerHTML = `<i class="fa-solid fa-envelope-open-text text-orange-400"></i> Send ${esc(docLabel)} via Zoho Mail`;
    }
    const fnEl = document.getElementById('mgz-filename-preview');
    if (fnEl) {
      fnEl.textContent = `Attachment: ${(draft.baseFileName || 'MG_Document')}.pdf | From: ${getConfig().fromAddress}`;
    }

    // Resolve recipient email (explicit draft.to -> local contacts -> saved map)
    let toEmail = String(draft.to || '').trim();
    if (!toEmail && draft.partyName) {
      const pKey = String(draft.partyName).trim().toLowerCase();
      const savedMap = getSavedPartyEmails();
      toEmail = savedMap[pKey] || '';
      if (!toEmail && activeAdapter && typeof activeAdapter.getLocalContacts === 'function') {
        const hit = (activeAdapter.getLocalContacts() || []).find(c =>
          c.email && String(c.name || '').toLowerCase().includes(pKey)
        );
        if (hit) toEmail = hit.email;
      }
    }

    document.getElementById('mgz-to').value = toEmail;
    document.getElementById('mgz-cc').value = String(draft.cc || lsGet(LS_KEYS.cc) || '').trim();
    document.getElementById('mgz-subject').value = String(draft.subject || '').trim();
    document.getElementById('mgz-body').value = String(draft.body || '').trim();

    updateStatusUI();
    const cfg = getConfig();
    if (cfg.bridgeUrl && cfg.bridgeKey && !getCachedZohoContacts().length) {
      syncContacts(true);
    }

    document.getElementById('mg-zoho-email-modal').classList.remove('hidden');
  }

  function closeModal() {
    const el = document.getElementById('mg-zoho-email-modal');
    if (el) el.classList.add('hidden');
  }

  global.MGZohoMailBridge = {
    version: '1.0',
    DEFAULT_BRIDGE_URL,
    DEFAULT_FROM,
    LS_KEYS,
    register(adapter) {
      activeAdapter = adapter || {};
    },
    open: openModal,
    close: closeModal,
    getConfig,
    saveConfig,
    testHealth,
    syncContacts
  };
})(window);
