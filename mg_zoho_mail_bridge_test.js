/**
 * MG Transformer ERP — Standardized Reusable Zoho Mail Direct-Send Bridge Module (v2.0 — Multi-Recipient To/CC/BCC, PDF Preview, System Signature & Auto-Save Contacts)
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
    bcc: 'mg_zoho_email_bcc',
    savedEmails: 'mg_zoho_saved_emails',
    directoryEmails: 'mg_zoho_directory_emails'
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

    // Explicitly serialize #qrcode from live canvas (or loaded img) so QR never renders as a broken icon in PDFs
    try {
      const origQr = origRoot.querySelector('#qrcode');
      const cloneQr = clone.querySelector('#qrcode');
      if (origQr && cloneQr) {
        let qrDataUrl = '';
        const qrCanvas = origQr.querySelector('canvas');
        if (qrCanvas && qrCanvas.width > 0 && qrCanvas.height > 0) {
          try { qrDataUrl = qrCanvas.toDataURL('image/png'); } catch (_) {}
        }
        if (!qrDataUrl || qrDataUrl.length < 100) {
          const qrImg = origQr.querySelector('img');
          if (qrImg && qrImg.src && qrImg.src.startsWith('data:image/') && qrImg.src.length > 100) {
            qrDataUrl = qrImg.src;
          } else if (qrImg && qrImg.complete && qrImg.naturalWidth > 0) {
            try {
              const tmp = document.createElement('canvas');
              tmp.width = qrImg.naturalWidth;
              tmp.height = qrImg.naturalHeight;
              tmp.getContext('2d').drawImage(qrImg, 0, 0);
              qrDataUrl = tmp.toDataURL('image/png');
            } catch (_) {}
          }
        }
        if (qrDataUrl && qrDataUrl.startsWith('data:image/')) {
          cloneQr.innerHTML = '';
          const im = document.createElement('img');
          im.src = qrDataUrl;
          im.alt = 'Verification QR';
          im.width = 78;
          im.height = 78;
          im.style.cssText = 'display:block;width:78px;height:78px;max-width:78px;max-height:78px;object-fit:contain;image-rendering:pixelated;';
          cloneQr.appendChild(im);
        }
      }
    } catch (_) {}

    const origCanvases = Array.from(origRoot.querySelectorAll('canvas')).filter(c => !c.closest('#qrcode'));
    const cloneCanvases = Array.from(clone.querySelectorAll('canvas')).filter(c => !c.closest('#qrcode'));
    origCanvases.forEach((oc, idx) => {
      const cc = cloneCanvases[idx];
      if (!cc) return;
      try {
        const cs = global.getComputedStyle(oc);
        const sibImg = cc.parentElement && cc.parentElement.querySelector('img');
        const hasValidSibImg = !!(sibImg && sibImg.src && sibImg.complete && sibImg.naturalWidth > 0);
        if ((cs.display === 'none' || oc.style.display === 'none') && hasValidSibImg) {
          cc.remove();
          return;
        }
        const im = document.createElement('img');
        im.src = oc.toDataURL('image/png');
        im.style.width = (oc.style.width || cs.width || '78px');
        im.style.height = (oc.style.height || cs.height || '78px');
        im.style.display = 'block';
        im.style.imageRendering = 'pixelated';
        if (sibImg && !hasValidSibImg) sibImg.remove();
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
      await Promise.all(imgs.map(im => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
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
        const renderScale = 2.5;
        const canvas = await renderElementNativeCanvas(pageWrap, PAGE_W_PX, actualH, renderScale);
        const addCrispCanvasToPdf = (cvs, x, y, dw, dh) => {
          const pngUrl = cvs.toDataURL('image/png');
          // Lossless PNG keeps text & QR razor-sharp and is compact on white business docs;
          // fallback to high-quality JPEG only if a photo-heavy page exceeds ~950KB raw PNG.
          if (pngUrl.length <= 1300000) {
            pdf.addImage(pngUrl, 'PNG', x, y, dw, dh, undefined, 'MEDIUM');
          } else {
            pdf.addImage(cvs.toDataURL('image/jpeg', 0.88), 'JPEG', x, y, dw, dh, undefined, 'MEDIUM');
          }
        };

        if (actualH <= maxPagePx * 1.04) {
          if (pdfPageCount > 0) pdf.addPage();
          const drawH = Math.min(usableH, actualH * (usableW / PAGE_W_PX));
          const drawW = drawH === usableH ? (PAGE_W_PX * (drawH / actualH)) : usableW;
          const offsetX = (pageW - drawW) / 2;
          addCrispCanvasToPdf(canvas, offsetX, marginY, drawW, drawH);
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
            sctx.imageSmoothingEnabled = false;
            sctx.drawImage(canvas, 0, yOff, canvas.width, sh, 0, 0, canvas.width, sh);
            if (pdfPageCount > 0) pdf.addPage();
            const drawH = (sh / canvas.width) * usableW;
            addCrispCanvasToPdf(sc, marginX, marginY, usableW, drawH);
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
      const pngUrl = srcCanvas.toDataURL('image/png');
      if (pngUrl.length <= 1300000) {
        pdf.addImage(pngUrl, 'PNG', offsetX, marginY, drawW, drawH, undefined, 'MEDIUM');
      } else {
        pdf.addImage(srcCanvas.toDataURL('image/jpeg', 0.88), 'JPEG', offsetX, marginY, drawW, drawH, undefined, 'MEDIUM');
      }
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
      const pngUrl = sliceCanvas.toDataURL('image/png');
      if (pngUrl.length <= 1300000) {
        pdf.addImage(pngUrl, 'PNG', marginX, marginY, usableW, drawH, undefined, 'MEDIUM');
      } else {
        pdf.addImage(sliceCanvas.toDataURL('image/jpeg', 0.88), 'JPEG', marginX, marginY, usableW, drawH, undefined, 'MEDIUM');
      }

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
  let _cachedPreview = null; // { mode, blob, url, fileName, mimeType, base64 }
  const DEFAULT_CC_ALWAYS = 'service@mgtransformer.in';

  // ==================== MULTI-EMAIL DIRECTORY STORAGE ====================
  function getDirectoryEmails() {
    try {
      const arr = JSON.parse(lsGet(LS_KEYS.directoryEmails, '[]') || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveDirectoryEmails(emails, partyName) {
    const cleanList = Array.isArray(emails) ? emails : parseEmailString(emails);
    if (!cleanList.length) return;
    const existing = getDirectoryEmails();
    const map = new Map();
    existing.forEach(item => {
      if (item && item.email) map.set(String(item.email).toLowerCase(), item);
    });
    const now = Date.now();
    cleanList.forEach(em => {
      const key = em.toLowerCase();
      const prev = map.get(key);
      map.set(key, {
        email: em,
        name: (prev && prev.name) || (partyName && !key.endsWith('@mgtransformer.com') && !key.endsWith('@mgtransformer.in') ? partyName : ''),
        source: (prev && prev.source) || 'Directory',
        updatedAt: now
      });
    });
    lsSet(LS_KEYS.directoryEmails, JSON.stringify(Array.from(map.values())));
  }

  function isValidEmail(str) {
    return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(String(str || '').trim());
  }

  function parseEmailString(raw) {
    const seen = new Set();
    const out = [];
    String(raw || '')
      .split(/[,;\n\r]+/)
      .map(s => s.trim())
      .forEach(token => {
        if (!token) return;
        const m = token.match(/<([^>]+)>/);
        const em = (m ? m[1] : token).trim();
        if (!em || !em.includes('@')) return;
        const k = em.toLowerCase();
        if (!seen.has(k)) {
          seen.add(k);
          out.push(em);
        }
      });
    return out;
  }

  // ==================== SYSTEM-GENERATED CORPORATE HTML SIGNATURE ====================
  function buildSystemSignatureHtml(senderMeta) {
    const meta = senderMeta || {};
    const senderName = esc(meta.name || 'Mukund M. Gawale');
    const senderTitle = esc(meta.title || 'Founder');
    const phones = (Array.isArray(meta.phones) && meta.phones.length)
      ? meta.phones
      : ['+91-8898517528', '+91-8591327528'];
    const emails = (Array.isArray(meta.emails) && meta.emails.length)
      ? meta.emails
      : ['mukund.gawale@mgtransformer.com', 'service@mgtransformer.in'];
    const docLabel = esc((activeAdapter && activeAdapter.docLabel) || 'Quotation');
    const personalFont = "'Trebuchet MS','Gill Sans','Segoe UI',Verdana,Arial,sans-serif";
    const erpMono = "'Consolas','SFMono-Regular','Menlo','Liberation Mono','Courier New',monospace";
    const navy = '#0a2472';
    const phonesHtml = phones.map(p => {
      const cleanTel = String(p).replace(/[^+\d]/g, '');
      return '<a href="tel:' + esc(cleanTel) + '" style="color:#020617;text-decoration:none;font-weight:700;">' + esc(p) + '</a>';
    }).join(' &nbsp;<span style="color:#94a3b8;">|</span>&nbsp; ');
    const emailsHtml = emails.map(em => {
      return '<a href="mailto:' + esc(em) + '" style="color:' + navy + ';text-decoration:none;font-weight:700;">' + esc(em) + '</a>';
    }).join(' &nbsp;<span style="color:#94a3b8;">|</span>&nbsp; ');
    // High-contrast transparent-background ERP signature: distinct personal font, icon-only MG Orange glyphs, vibrant dark navy, separate-line ERP monospace notes
    return (
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;border-collapse:collapse;width:100%;max-width:620px;background:transparent;font-family:' + personalFont + ';color:#09090b;">' +
        '<tr>' +
          '<td style="border-left:3px solid #ea580c;background:transparent;padding:2px 0 2px 12px;">' +
            '<div style="font-family:' + personalFont + ';font-size:13px;font-weight:700;color:#09090b;margin-bottom:6px;">Thanks &amp; Best Regards,</div>' +
            '<div style="font-family:' + personalFont + ';font-size:15px;font-weight:800;color:' + navy + ';letter-spacing:0.1px;line-height:1.3;">' + senderName + '</div>' +
            '<div style="font-family:' + personalFont + ';font-size:12.5px;font-weight:700;color:' + navy + ';margin-top:1px;line-height:1.3;">' + senderTitle + ' &mdash; <span style="color:#ea580c;">MG Transformer Services &amp; Supplies</span></div>' +
            '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:7px;border-collapse:collapse;background:transparent;font-family:' + personalFont + ';font-size:12.2px;line-height:1.58;color:#09090b;">' +
              '<tr><td style="padding:1px 8px 1px 0;width:18px;text-align:center;font-size:13px;font-weight:800;color:#ea580c;white-space:nowrap;">&#9742;</td><td style="padding:1px 0;color:#020617;font-weight:700;">' + phonesHtml + '</td></tr>' +
              '<tr><td style="padding:1px 8px 1px 0;width:18px;text-align:center;font-size:13px;font-weight:800;color:#ea580c;white-space:nowrap;">&#9993;</td><td style="padding:1px 0;">' + emailsHtml + '</td></tr>' +
              '<tr><td style="padding:1px 8px 1px 0;width:18px;text-align:center;font-size:13px;font-weight:800;color:#ea580c;white-space:nowrap;">&#9673;</td><td style="padding:1px 0;"><a href="https://mgtransformer.com" style="color:' + navy + ';text-decoration:none;font-weight:700;">https://mgtransformer.com</a></td></tr>' +
              '<tr><td style="padding:1px 8px 1px 0;width:18px;text-align:center;font-size:13px;font-weight:800;color:#ea580c;white-space:nowrap;vertical-align:top;">&#8962;</td><td style="padding:1px 0;color:#09090b;font-weight:600;">6 &amp; 7, Suryadarshan Residency, Sec-20, Plot 42/43, Kamothe, Navi Mumbai - 410209</td></tr>' +
            '</table>' +
            '<div style="margin-top:9px;padding-top:7px;border-top:1px dashed #94a3b8;font-family:' + erpMono + ';font-size:10.6px;line-height:1.6;color:#09090b;background:transparent;">' +
              '<div style="margin:0 0 3px 0;">&bull; <strong style="color:#ea580c;">Powered by MG Transformer ERP</strong> &mdash; This ' + docLabel.toLowerCase() + ' was generated &amp; submitted electronically.</div>' +
              '<div style="margin:0 0 3px 0;">&bull; Please reply directly to this email for any technical or commercial clarifications.</div>' +
              '<div style="margin:0;">&bull; <span style="color:#b91c1c;font-weight:800;">CAUTION:</span> As this is an automated ERP submission, please verify all attached files, links, and text details. In the event of any technical error, display glitch, or missing attachment or information, kindly report it immediately by replying to this email so we can promptly rectify and resend.</div>' +
            '</div>' +
          '</td>' +
        '</tr>' +
      '</table>'
    );
  }

  function buildFullHtmlEmail(plainBody, includeSystemSignature, senderMeta) {
    const bodyHtml = esc(plainBody || '').replace(/\r?\n/g, '<br>');
    const sigHtml = includeSystemSignature ? buildSystemSignatureHtml(senderMeta) : '';
    return (
      '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:13.5px;line-height:1.55;color:#111827;">' +
        bodyHtml +
        sigHtml +
      '</div>'
    );
  }

  // ==================== MULTI-EMAIL CHIP INPUT MANAGER ====================
  const chipStores = { to: [], cc: [], bcc: [] };

  function getFieldEmails(field) {
    // Also flush any valid text currently sitting in the input box
    const inp = document.getElementById('mgz-' + field + '-input');
    if (inp && inp.value.trim()) {
      addEmailsToField(field, inp.value, true);
      inp.value = '';
    }
    return chipStores[field].slice();
  }

  function setFieldEmails(field, rawOrArray) {
    chipStores[field] = Array.isArray(rawOrArray) ? parseEmailString(rawOrArray.join(',')) : parseEmailString(rawOrArray);
    renderChips(field);
  }

  function addEmailsToField(field, rawText, silentInvalid = false) {
    const tokens = String(rawText || '').split(/[,;\n\r]+/).map(s => s.trim()).filter(Boolean);
    let added = 0;
    const invalid = [];
    tokens.forEach(tok => {
      const m = tok.match(/<([^>]+)>/);
      const em = (m ? m[1] : tok).trim();
      if (!isValidEmail(em)) {
        invalid.push(tok);
        return;
      }
      const lower = em.toLowerCase();
      if (!chipStores[field].some(x => x.toLowerCase() === lower)) {
        chipStores[field].push(em);
        added++;
      }
    });
    renderChips(field);
    if (!silentInvalid && invalid.length) {
      notify('Invalid email skipped: ' + invalid.join(', '), 'warn');
    }
    return added;
  }

  function removeEmailFromField(field, emailToRemove) {
    const lower = String(emailToRemove || '').toLowerCase();
    chipStores[field] = chipStores[field].filter(x => x.toLowerCase() !== lower);
    renderChips(field);
  }

  function renderChips(field) {
    const box = document.getElementById('mgz-' + field + '-chips');
    const hidden = document.getElementById('mgz-' + field);
    if (hidden) hidden.value = chipStores[field].join(', ');
    if (!box) return;
    const chipColor = field === 'to'
      ? 'bg-blue-100 text-blue-950 border-blue-300'
      : (field === 'cc' ? 'bg-amber-100 text-amber-950 border-amber-300' : 'bg-purple-100 text-purple-950 border-purple-300');
    box.innerHTML = chipStores[field].map(em => `
      <span class="mgz-chip ${chipColor}">
        <span class="truncate max-w-[200px]" title="${esc(em)}">${esc(em)}</span>
        <button type="button" data-field="${field}" data-email="${esc(em)}" class="mgz-chip-rm" title="Remove">&times;</button>
      </span>
    `).join('');
    box.querySelectorAll('.mgz-chip-rm').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeEmailFromField(btn.getAttribute('data-field'), btn.getAttribute('data-email'));
      });
    });
  }

  function clearPreviewCache() {
    if (_cachedPreview && _cachedPreview.url) {
      try { URL.revokeObjectURL(_cachedPreview.url); } catch (_) {}
    }
    _cachedPreview = null;
  }

  function ensureModalDOM() {
    if (document.getElementById('mg-zoho-email-modal')) return;

    const style = document.createElement('style');
    style.id = 'mg-zoho-email-modal-styles';
    style.textContent = `
      .mgz-suggest-box {
        position: absolute; left: 0; right: 0; top: 100%; z-index: 95;
        background: #ffffff; border: 1.5px solid #94a3b8; border-radius: 0.5rem;
        box-shadow: 0 12px 28px rgba(15,23,42,0.22); max-height: 210px;
        overflow-y: auto; display: none; margin-top: 3px;
      }
      .mgz-suggest-item {
        padding: 7px 10px; cursor: pointer; font-size: 11.5px;
        border-bottom: 1px solid #e2e8f0; display: flex;
        align-items: center; justify-content: space-between; gap: 8px;
      }
      .mgz-suggest-item:last-child { border-bottom: none; }
      .mgz-suggest-item:hover { background: #eff6ff; }
      .mgz-chip-wrap {
        display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
        min-height: 36px; padding: 4px 6px; border: 1.5px solid #94a3b8;
        border-radius: 0.5rem; background: #ffffff; cursor: text;
      }
      .mgz-chip-wrap:focus-within {
        border-color: #1d4ed8; box-shadow: 0 0 0 2px rgba(29,78,216,0.15);
      }
      .mgz-chip {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 2px 7px; border-radius: 999px; border: 1px solid;
        font-size: 11px; font-weight: 700; line-height: 1.3;
      }
      .mgz-chip-rm {
        background: transparent; border: none; font-size: 13px; font-weight: 900;
        line-height: 1; cursor: pointer; opacity: 0.7; padding: 0 1px;
      }
      .mgz-chip-rm:hover { opacity: 1; color: #b91c1c; }
      .mgz-chip-input {
        flex: 1 1 140px; min-width: 110px; border: none; outline: none;
        font-size: 12px; font-weight: 600; color: #0f172a; padding: 2px 4px; background: transparent;
      }
      .mgz-chip-input::placeholder { color: #64748b; font-weight: 500; }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement('div');
    wrap.id = 'mg-zoho-email-modal';
    wrap.className = 'fixed inset-0 bg-slate-900/80 hidden z-[162] flex items-center justify-center p-3 modal-backdrop no-print';
    wrap.innerHTML = `
      <div id="mg-zoho-email-card" class="bg-white rounded-xl shadow-2xl max-w-2xl w-full flex flex-col overflow-hidden border border-slate-300">
        <div class="px-4 py-3 bg-slate-900 text-white border-b-2 border-orange-500 flex justify-between items-center gap-2">
          <div class="min-w-0">
            <h3 id="mgz-modal-title" class="font-black text-sm sm:text-base flex items-center gap-2 truncate">
              <i class="fa-solid fa-envelope-open-text text-orange-400"></i> Direct Zoho Mail Dispatch
            </h3>
            <p id="mgz-filename-preview" class="text-[10.5px] text-slate-200 font-semibold truncate mt-0.5">mukund.gawale@mgtransformer.com</p>
          </div>
          <button type="button" id="mgz-close-btn" class="text-slate-300 hover:text-white p-1 transition" title="Close">
            <i class="fa-solid fa-xmark text-lg"></i>
          </button>
        </div>

        <div class="p-4 space-y-3 max-h-[82vh] overflow-y-auto text-xs">
          <!-- Zoho Bridge Status Bar -->
          <div id="mgz-status-bar" class="bg-slate-100 border border-slate-300 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
            <div id="mgz-status-text" class="text-[11px] font-bold text-slate-900 leading-tight min-w-0">
              Checking Zoho Mail Bridge...
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" id="mgz-sync-btn" class="bg-white hover:bg-blue-50 text-blue-800 border border-blue-300 px-2 py-1 rounded text-[10px] font-black transition">
                <i class="fa-solid fa-rotate mr-0.5"></i>Sync
              </button>
              <button type="button" id="mgz-setup-toggle-btn" class="bg-white hover:bg-slate-200 text-slate-900 border border-slate-400 px-2 py-1 rounded text-[10px] font-black transition">
                <i class="fa-solid fa-key mr-0.5"></i>Setup
              </button>
            </div>
          </div>

          <!-- Collapsible Inline Bridge Setup Drawer -->
          <div id="mgz-setup-panel" class="hidden bg-blue-50 border border-blue-300 rounded-lg p-3 space-y-2">
            <div class="text-[10px] font-black uppercase tracking-wider text-blue-950 flex items-center justify-between">
              <span><i class="fa-solid fa-shield-halved mr-1 text-blue-700"></i>Cloudflare Zoho Bridge Setup (Saved Once For All ERP Tools)</span>
            </div>
            <div class="space-y-1.5">
              <input type="url" id="mgz-cfg-url" class="w-full border border-slate-400 rounded-md px-2.5 py-1.5 text-[11px] font-mono font-bold text-slate-900 bg-white" placeholder="https://mg-zoho-mail-bridge.mukund-gawale-0.workers.dev">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <input type="email" id="mgz-cfg-from" class="w-full border border-slate-400 rounded-md px-2.5 py-1.5 text-[11px] font-bold text-slate-900 bg-white" placeholder="mukund.gawale@mgtransformer.com">
                <div class="relative">
                  <input type="password" id="mgz-cfg-key" class="w-full border border-slate-400 rounded-md px-2.5 py-1.5 pr-8 text-[11px] font-mono font-bold text-slate-900 bg-white" placeholder="Bridge Secret (mgz_...)">
                  <button type="button" id="mgz-cfg-eye" class="absolute right-2 top-1/2 -translate-y-1/2 text-slate-600 hover:text-blue-700">
                    <i class="fa-solid fa-eye text-xs"></i>
                  </button>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2 pt-0.5">
                <span id="mgz-cfg-feedback" class="text-[10px] font-bold text-slate-800"></span>
                <button type="button" id="mgz-cfg-save-btn" class="bg-blue-700 hover:bg-blue-800 text-white px-3 py-1.5 rounded-md text-[10.5px] font-black shadow-sm transition">
                  <i class="fa-solid fa-plug-circle-check mr-1"></i>Save &amp; Test Connection
                </button>
              </div>
            </div>
          </div>

          <!-- Multi-Email Recipients: To, CC, BCC (with Chip Tags + Auto-Save to Directory/Contacts) -->
          <div class="space-y-2">
            <!-- TO -->
            <div class="relative">
              <div class="flex items-center justify-between mb-0.5">
                <label class="text-[10.5px] font-black uppercase tracking-wider text-slate-900">To <span class="font-semibold normal-case text-slate-600">(Add multiple — press Enter or Comma)</span></label>
                <button type="button" id="mgz-to-add-btn" class="text-[10px] font-black text-blue-700 hover:underline"><i class="fa-solid fa-plus mr-0.5"></i>Add</button>
              </div>
              <div id="mgz-to-wrap" class="mgz-chip-wrap">
                <span id="mgz-to-chips" class="contents"></span>
                <input type="text" id="mgz-to-input" autocomplete="off" class="mgz-chip-input" placeholder="Search Zoho/ERP contacts or type email...">
              </div>
              <input type="hidden" id="mgz-to">
              <div id="mgz-to-suggest" class="mgz-suggest-box"></div>
            </div>

            <!-- CC & BCC -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div class="relative">
                <div class="flex items-center justify-between mb-0.5">
                  <label class="text-[10.5px] font-black uppercase tracking-wider text-slate-900">CC <span class="font-semibold normal-case text-slate-600">(Multiple)</span></label>
                  <button type="button" id="mgz-cc-add-btn" class="text-[10px] font-black text-amber-800 hover:underline"><i class="fa-solid fa-plus mr-0.5"></i>Add</button>
                </div>
                <div id="mgz-cc-wrap" class="mgz-chip-wrap">
                  <span id="mgz-cc-chips" class="contents"></span>
                  <input type="text" id="mgz-cc-input" autocomplete="off" class="mgz-chip-input" placeholder="Add CC email...">
                </div>
                <input type="hidden" id="mgz-cc">
                <div id="mgz-cc-suggest" class="mgz-suggest-box"></div>
              </div>

              <div class="relative">
                <div class="flex items-center justify-between mb-0.5">
                  <label class="text-[10.5px] font-black uppercase tracking-wider text-slate-900">BCC <span class="font-semibold normal-case text-slate-600">(Multiple, Optional)</span></label>
                  <button type="button" id="mgz-bcc-add-btn" class="text-[10px] font-black text-purple-800 hover:underline"><i class="fa-solid fa-plus mr-0.5"></i>Add</button>
                </div>
                <div id="mgz-bcc-wrap" class="mgz-chip-wrap">
                  <span id="mgz-bcc-chips" class="contents"></span>
                  <input type="text" id="mgz-bcc-input" autocomplete="off" class="mgz-chip-input" placeholder="Add BCC email...">
                </div>
                <input type="hidden" id="mgz-bcc">
                <div id="mgz-bcc-suggest" class="mgz-suggest-box"></div>
              </div>
            </div>
            <div class="text-[10px] font-semibold text-slate-700 flex items-center gap-1">
              <i class="fa-solid fa-address-book text-emerald-700"></i>
              <span>All To, CC &amp; BCC email addresses are automatically saved to your Directory &amp; Contacts for future auto-suggest.</span>
            </div>
          </div>

          <!-- Subject + Quick Style Switcher -->
          <div>
            <div class="flex flex-wrap items-center justify-between gap-1.5 mb-0.5">
              <label class="text-[10.5px] font-black uppercase tracking-wider text-slate-900">Subject</label>
              <div id="mgz-subject-presets" class="hidden flex items-center gap-1 flex-wrap"></div>
            </div>
            <input type="text" id="mgz-subject" class="w-full border border-slate-400 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-950 focus:border-blue-700 outline-none">
          </div>

          <!-- Body + System-Generated Signature Option & Preview -->
          <div>
            <div class="flex justify-between items-center mb-0.5">
              <label class="text-[10.5px] font-black uppercase tracking-wider text-slate-900">Email Message</label>
              <button type="button" id="mgz-copy-btn" class="text-[10px] font-black text-blue-800 hover:underline">
                <i class="fa-regular fa-copy mr-0.5"></i>Copy Subject &amp; Body
              </button>
            </div>
            <textarea id="mgz-body" rows="5" class="w-full border border-slate-400 rounded-lg p-2.5 text-[12px] font-medium text-slate-950 focus:border-blue-700 outline-none leading-snug"></textarea>

            <div class="mt-1.5 bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-2 space-y-1.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label class="flex items-center gap-1.5 text-[10.5px] font-bold text-slate-900 cursor-pointer">
                  <input type="checkbox" id="mgz-use-sys-sig" class="w-3.5 h-3.5 accent-orange-600" checked>
                  <span>Attach System-Generated MG Transformer Signature <span class="text-emerald-800 font-black">(Clean System Fonts)</span></span>
                </label>
                <button type="button" id="mgz-sig-preview-toggle" class="text-[10px] font-black text-blue-800 hover:underline">
                  <i class="fa-solid fa-eye mr-0.5"></i>Preview Signature
                </button>
              </div>
              <div id="mgz-sig-preview-box" class="hidden bg-white border border-slate-200 rounded-md p-2 overflow-x-auto"></div>
            </div>
          </div>

          <!-- Attachment Mode + Preview PDF + Direct Zoho Send Box -->
          <div class="bg-blue-50 border-2 border-blue-300 rounded-lg p-3 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-[10.5px] font-black uppercase tracking-wider text-blue-950">Attachment:</span>
                <select id="mgz-attach-mode" class="border border-blue-400 bg-white rounded px-2 py-1 text-[11px] font-bold text-slate-900 outline-none focus:border-blue-700">
                  <option value="pdf" selected>Auto-Attach PDF (Recommended)</option>
                  <option value="file">Attach Saved PDF from PC (Chrome Print)</option>
                  <option value="png">Auto-Attach Ultra-HD PNG</option>
                  <option value="none">No Attachment (Text Only)</option>
                </select>
              </div>
              <div class="flex items-center gap-1.5">
                <button type="button" id="mgz-preview-pdf-btn" class="bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-700 px-2.5 py-1 rounded text-[10.5px] font-black transition shadow-sm" title="Generate and preview the PDF attachment to verify alignment before sending">
                  <i class="fa-solid fa-file-pdf mr-1"></i>Preview PDF
                </button>
                <button type="button" id="mgz-print-pdf-btn" class="bg-white hover:bg-slate-100 text-slate-900 border border-slate-400 px-2 py-1 rounded text-[10px] font-black transition" title="Save Vector PDF via Print dialog">
                  <i class="fa-solid fa-print mr-1 text-rose-600"></i>Print PDF
                </button>
              </div>
            </div>
            <div id="mgz-custom-file-row" class="hidden flex items-center justify-between gap-2 bg-white border border-blue-300 rounded-md px-2.5 py-1.5">
              <input type="file" id="mgz-custom-file" accept=".pdf,.png,.jpg,.jpeg" class="hidden">
              <span id="mgz-custom-file-label" class="text-[10.5px] font-semibold text-slate-800 truncate">No PDF selected yet</span>
              <button type="button" id="mgz-custom-file-btn" class="shrink-0 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-400 px-2 py-0.5 rounded text-[10px] font-black transition">
                <i class="fa-solid fa-folder-open mr-1"></i>Choose PDF
              </button>
            </div>

            <button type="button" id="mgz-send-btn" class="w-full bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider transition flex items-center justify-center gap-2 shadow-md">
              <i class="fa-solid fa-paper-plane"></i> Send Directly via Zoho Mail Now
            </button>
            <div class="flex items-center justify-between text-[10.5px] text-blue-950 font-semibold">
              <span id="mgz-from-badge" class="font-mono truncate">From: mukund.gawale@mgtransformer.com</span>
              <span class="text-emerald-800 font-bold"><i class="fa-solid fa-circle-check mr-0.5"></i>Auto-marks Sent</span>
            </div>
          </div>

          <!-- Zoho-Only External Fallbacks (No Personal Gmail) -->
          <div class="pt-1 border-t border-slate-200 space-y-1.5">
            <div class="text-[10px] font-black uppercase tracking-wider text-slate-800">Or Open Fallback Draft:</div>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" id="mgz-zoho-web-btn" class="bg-blue-50 hover:bg-blue-100 text-blue-950 border border-blue-300 px-3 py-2 rounded-lg text-xs font-black transition flex items-center justify-center gap-1.5">
                <i class="fa-solid fa-envelope-open-text"></i> Zoho Webmail
              </button>
              <button type="button" id="mgz-mailto-btn" class="bg-slate-800 hover:bg-slate-950 text-white px-3 py-2 rounded-lg text-xs font-black transition flex items-center justify-center gap-1.5">
                <i class="fa-solid fa-paper-plane"></i> Default Mail App
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    // PDF / Attachment Preview Modal (Z-Index 180, sits above Email Modal)
    const prevWrap = document.createElement('div');
    prevWrap.id = 'mgz-pdf-preview-modal';
    prevWrap.className = 'fixed inset-0 bg-slate-950/85 hidden z-[180] flex items-center justify-center p-2 sm:p-4 modal-backdrop no-print';
    prevWrap.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl w-full max-w-5xl h-[92vh] flex flex-col overflow-hidden border border-slate-300">
        <div class="px-4 py-3 bg-slate-900 text-white border-b-2 border-orange-500 flex items-center justify-between gap-2 shrink-0">
          <div class="min-w-0">
            <h3 class="font-black text-sm sm:text-base flex items-center gap-2 truncate">
              <i class="fa-solid fa-file-pdf text-orange-400"></i> Attachment Preview &mdash; Check Alignment Before Sending
            </h3>
            <p id="mgz-prev-meta" class="text-[11px] text-slate-200 font-semibold truncate mt-0.5">Generating PDF...</p>
          </div>
          <button type="button" id="mgz-prev-close-btn" class="text-slate-300 hover:text-white p-1.5 transition" title="Close Preview">
            <i class="fa-solid fa-xmark text-lg"></i>
          </button>
        </div>

        <div id="mgz-prev-body" class="flex-1 bg-slate-200 overflow-auto flex items-center justify-center relative">
          <iframe id="mgz-prev-iframe" class="w-full h-full border-0 bg-white hidden" title="Generated PDF Preview"></iframe>
          <img id="mgz-prev-img" class="max-w-full max-h-full object-contain shadow-lg hidden p-2" alt="Generated Attachment Preview">
        </div>

        <div class="px-4 py-3 bg-slate-100 border-t border-slate-300 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div class="flex items-center gap-2 flex-wrap">
            <button type="button" id="mgz-prev-back-btn" class="bg-white hover:bg-slate-200 text-slate-900 border border-slate-400 px-3 py-2 rounded-lg text-xs font-black transition flex items-center gap-1.5">
              <i class="fa-solid fa-arrow-left"></i> Back to Edit Email
            </button>
            <button type="button" id="mgz-prev-open-tab-btn" class="bg-white hover:bg-blue-50 text-blue-900 border border-blue-300 px-3 py-2 rounded-lg text-xs font-black transition flex items-center gap-1.5">
              <i class="fa-solid fa-up-right-from-square"></i> Open Full Tab
            </button>
            <button type="button" id="mgz-prev-download-btn" class="bg-white hover:bg-slate-200 text-slate-900 border border-slate-400 px-3 py-2 rounded-lg text-xs font-black transition flex items-center gap-1.5">
              <i class="fa-solid fa-download text-indigo-700"></i> Download
            </button>
          </div>
          <button type="button" id="mgz-prev-send-btn" class="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg text-xs font-black uppercase tracking-wider shadow-md transition flex items-center gap-2">
            <i class="fa-solid fa-paper-plane"></i> Looks Good &mdash; Send Email Now
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(prevWrap);

    // Wire static modal event listeners once
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
    document.getElementById('mgz-close-btn').addEventListener('click', closeModal);
    document.getElementById('mgz-sync-btn').addEventListener('click', () => syncContacts(false));
    document.getElementById('mgz-setup-toggle-btn').addEventListener('click', () => {
      document.getElementById('mgz-setup-panel')?.classList.toggle('hidden');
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
      if (activeAdapter && typeof activeAdapter.onPrintPdf === 'function') activeAdapter.onPrintPdf();
      else global.print();
    });
    document.getElementById('mgz-preview-pdf-btn').addEventListener('click', openAttachmentPreview);

    // Preview modal buttons
    const closePrev = () => prevWrap.classList.add('hidden');
    prevWrap.addEventListener('click', (e) => { if (e.target === prevWrap) closePrev(); });
    document.getElementById('mgz-prev-close-btn').addEventListener('click', closePrev);
    document.getElementById('mgz-prev-back-btn').addEventListener('click', closePrev);
    document.getElementById('mgz-prev-open-tab-btn').addEventListener('click', () => {
      if (_cachedPreview && _cachedPreview.url) global.open(_cachedPreview.url, '_blank', 'noopener,noreferrer');
    });
    document.getElementById('mgz-prev-download-btn').addEventListener('click', () => {
      if (!_cachedPreview || !_cachedPreview.url) return;
      const a = document.createElement('a');
      a.href = _cachedPreview.url;
      a.download = _cachedPreview.fileName || 'MG_Quotation.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    document.getElementById('mgz-prev-send-btn').addEventListener('click', async () => {
      closePrev();
      await sendDirect(true);
    });

    // Signature preview toggle
    document.getElementById('mgz-sig-preview-toggle').addEventListener('click', () => {
      const box = document.getElementById('mgz-sig-preview-box');
      if (!box) return;
      if (box.classList.contains('hidden')) {
        const senderMeta = (activeAdapter && typeof activeAdapter.getSenderMeta === 'function') ? activeAdapter.getSenderMeta() : {};
        box.innerHTML = buildSystemSignatureHtml(senderMeta);
        box.classList.remove('hidden');
      } else {
        box.classList.add('hidden');
      }
    });

    const attachSel = document.getElementById('mgz-attach-mode');
    const customRow = document.getElementById('mgz-custom-file-row');
    const customInp = document.getElementById('mgz-custom-file');
    const customLbl = document.getElementById('mgz-custom-file-label');
    const previewBtn = document.getElementById('mgz-preview-pdf-btn');
    document.getElementById('mgz-custom-file-btn').addEventListener('click', () => customInp.click());
    attachSel.addEventListener('change', () => {
      clearPreviewCache();
      const isFile = attachSel.value === 'file';
      const isNone = attachSel.value === 'none';
      customRow.classList.toggle('hidden', !isFile);
      if (previewBtn) {
        previewBtn.classList.toggle('hidden', isNone);
        previewBtn.innerHTML = attachSel.value === 'png'
          ? '<i class="fa-solid fa-image mr-1"></i>Preview PNG'
          : '<i class="fa-solid fa-file-pdf mr-1"></i>Preview PDF';
      }
      if (isFile && (!customInp.files || !customInp.files.length)) customInp.click();
    });
    customInp.addEventListener('change', () => {
      clearPreviewCache();
      const f = customInp.files && customInp.files[0];
      customLbl.textContent = f ? `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)` : 'No PDF selected yet';
    });
    document.getElementById('mgz-send-btn').addEventListener('click', () => sendDirect(false));
    document.getElementById('mgz-zoho-web-btn').addEventListener('click', () => launchFallback('zoho'));
    document.getElementById('mgz-mailto-btn').addEventListener('click', () => launchFallback('mailto'));

    // Wire chip inputs + autocomplete for To, CC, BCC
    ['to', 'cc', 'bcc'].forEach(field => {
      const boxWrap = document.getElementById(`mgz-${field}-wrap`);
      const inp = document.getElementById(`mgz-${field}-input`);
      const dd = document.getElementById(`mgz-${field}-suggest`);
      const addBtn = document.getElementById(`mgz-${field}-add-btn`);

      boxWrap.addEventListener('click', () => inp.focus());
      addBtn.addEventListener('click', () => {
        if (inp.value.trim()) {
          addEmailsToField(field, inp.value);
          inp.value = '';
          dd.style.display = 'none';
        }
        inp.focus();
      });

      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
          e.preventDefault();
          if (inp.value.trim()) {
            addEmailsToField(field, inp.value);
            inp.value = '';
            dd.style.display = 'none';
          }
        } else if (e.key === 'Backspace' && !inp.value && chipStores[field].length) {
          chipStores[field].pop();
          renderChips(field);
        }
      });
      inp.addEventListener('blur', () => {
        setTimeout(() => {
          if (inp.value.trim() && isValidEmail(inp.value.trim())) {
            addEmailsToField(field, inp.value, true);
            inp.value = '';
          }
          dd.style.display = 'none';
        }, 160);
      });
      inp.addEventListener('input', () => renderSuggestions(field));
      inp.addEventListener('focus', () => renderSuggestions(field));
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

    getDirectoryEmails().forEach(d => add(d.name || '', d.email || '', d.source || 'Directory'));

    const saved = getSavedPartyEmails();
    Object.entries(saved).forEach(([k, v]) => {
      parseEmailString(v).forEach(em => add(k, em, 'Saved'));
    });
    return list;
  }

  function renderSuggestions(field) {
    const inp = document.getElementById(`mgz-${field}-input`);
    const dd = document.getElementById(`mgz-${field}-suggest`);
    if (!inp || !dd) return;
    const q = (inp.value || '').trim().toLowerCase();
    const already = new Set(chipStores[field].map(x => x.toLowerCase()));
    const all = getMergedContacts().filter(c => !already.has(c.email.toLowerCase()));
    const matches = q
      ? all.filter(c => c.email.toLowerCase().includes(q) || c.name.toLowerCase().includes(q))
      : all;
    if (!matches.length) { dd.style.display = 'none'; return; }

    dd.innerHTML = '';
    matches.slice(0, 14).forEach(m => {
      const row = document.createElement('div');
      row.className = 'mgz-suggest-item';
      const badgeCls = m.source === 'Zoho'
        ? 'bg-blue-100 text-blue-900'
        : (m.source === 'Vendor' ? 'bg-orange-100 text-orange-900' : 'bg-emerald-100 text-emerald-900');
      row.innerHTML = `
        <div class="min-w-0 truncate">
          <strong class="text-slate-900">${esc(m.name || m.email)}</strong>
          ${m.name ? ` <span class="text-[10.5px] text-slate-700">&lt;${esc(m.email)}&gt;</span>` : ''}
        </div>
        <span class="text-[9px] font-black uppercase px-1.5 py-0.5 rounded shrink-0 ${badgeCls}">${esc(m.source)}</span>
      `;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        addEmailsToField(field, m.email, true);
        inp.value = '';
        dd.style.display = 'none';
        inp.focus();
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
        stEl.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-700 mr-1"></i>Zoho Bridge Ready &bull; <b>${cachedCount}</b> contacts loaded`;
      }
      if (setupPanel) setupPanel.classList.add('hidden');
      if (sendBtn) sendBtn.classList.remove('opacity-70');
    } else {
      if (stEl) {
        stEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-amber-600 mr-1"></i>Enter your one-time <b>Bridge Secret</b> below to enable Direct Zoho Mail Send.`;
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
      stEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-blue-700 mr-1"></i>Syncing Zoho Mail contacts...';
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
        stEl.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-700 mr-1"></i>Zoho Bridge Connected &bull; <b>${contacts.length}</b> contacts synced`;
      }
      if (!silent) notify(`Synced ${contacts.length} Zoho Mail contacts!`, 'success');
      return contacts;
    } catch (err) {
      if (stEl) {
        stEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-amber-700 mr-1"></i>Bridge check failed: ${esc(err.message)}`;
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
    if (fb) fb.innerHTML = '<span class="text-blue-800">Verifying Worker &amp; Zoho .in OAuth...</span>';
    try {
      await testHealth(cfg);
      const contacts = await syncContacts(true);
      updateStatusUI();
      if (fb) fb.innerHTML = `<span class="text-emerald-800">Connected (${contacts.length} contacts)!</span>`;
      notify(`Zoho Mail Bridge connected! Synced ${contacts.length} contacts.`, 'success');
    } catch (err) {
      if (fb) fb.innerHTML = `<span class="text-red-700">${esc(err.message)}</span>`;
      notify('Bridge connection test failed: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  }

  async function buildAttachmentWithBlob(mode, baseFileName) {
    if (mode === 'none' || !activeAdapter) return null;
    const safeBase = String(baseFileName || 'MG_Document').replace(/[\/\\:*?"<>|]+/g, '_');

    if (mode === 'file') {
      const f = document.getElementById('mgz-custom-file')?.files?.[0];
      if (!f) throw new Error('Please choose your saved PDF file first.');
      const base64 = await blobToBase64(f);
      return { blob: f, fileName: f.name || (safeBase + '.pdf'), mimeType: f.type || 'application/pdf', base64 };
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
      return { blob: pdfBlob, fileName: safeBase + '.pdf', mimeType: 'application/pdf', base64 };
    }

    if (mode === 'png') {
      if (typeof activeAdapter.getPngBlob !== 'function') {
        throw new Error('Ultra-HD PNG generator is not configured for this tool.');
      }
      const pngBlob = await activeAdapter.getPngBlob();
      const base64 = await blobToBase64(pngBlob);
      return { blob: pngBlob, fileName: safeBase + '_HD.png', mimeType: 'image/png', base64 };
    }

    return null;
  }

  async function openAttachmentPreview() {
    const attachMode = document.getElementById('mgz-attach-mode')?.value || 'pdf';
    if (attachMode === 'none') {
      notify('Attachment is set to None. Choose PDF or PNG to preview.', 'warn');
      return;
    }
    const btn = document.getElementById('mgz-preview-pdf-btn');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Generating...';
    }
    try {
      const draft = activeAdapter && typeof activeAdapter.getDraft === 'function' ? activeAdapter.getDraft() : {};
      clearPreviewCache();
      const built = await buildAttachmentWithBlob(attachMode, draft.baseFileName);
      if (!built || !built.blob) throw new Error('No attachment generated.');

      const blobUrl = URL.createObjectURL(built.blob);
      _cachedPreview = { mode: attachMode, ...built, url: blobUrl };

      const prevWrap = document.getElementById('mgz-pdf-preview-modal');
      const metaEl = document.getElementById('mgz-prev-meta');
      const iframe = document.getElementById('mgz-prev-iframe');
      const img = document.getElementById('mgz-prev-img');
      const sizeKb = Math.max(1, Math.round((built.blob.size || 0) / 1024));

      if (metaEl) metaEl.textContent = `${built.fileName} (${sizeKb} KB) • Exact file that will be emailed`;
      if (String(built.mimeType).startsWith('image/')) {
        iframe.classList.add('hidden');
        iframe.src = 'about:blank';
        img.src = blobUrl;
        img.classList.remove('hidden');
      } else {
        img.classList.add('hidden');
        img.src = '';
        iframe.src = blobUrl + '#toolbar=1&navpanes=0&view=FitH';
        iframe.classList.remove('hidden');
      }
      prevWrap.classList.remove('hidden');
    } catch (err) {
      notify('Preview failed: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  }

  function persistAllUsedEmails(toList, ccList, bccList, partyName) {
    const allEmails = Array.from(new Set([...toList, ...ccList, ...bccList]));
    if (partyName && toList.length) {
      rememberPartyEmail(partyName, toList.join(', '));
    }
    if (allEmails.length) {
      saveDirectoryEmails(allEmails, partyName);
    }
    lsSet(LS_KEYS.cc, ccList.join(', '));
    lsSet('mg_quote_email_cc', ccList.join(', '));
    lsSet(LS_KEYS.bcc, bccList.join(', '));

    if (activeAdapter && typeof activeAdapter.onSaveEmails === 'function' && allEmails.length) {
      try { activeAdapter.onSaveEmails(allEmails, partyName, { to: toList, cc: ccList, bcc: bccList }); } catch (_) {}
    }
  }

  async function sendDirect(reuseCachedPreview = false) {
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

    const toList = getFieldEmails('to');
    const ccList = getFieldEmails('cc');
    const bccList = getFieldEmails('bcc');
    const to = toList.join(', ');
    const cc = ccList.join(', ');
    const bcc = bccList.join(', ');
    const subject = (document.getElementById('mgz-subject')?.value || '').trim();
    const plainBody = (document.getElementById('mgz-body')?.value || '').trim();
    const attachMode = document.getElementById('mgz-attach-mode')?.value || 'pdf';
    const useSysSig = document.getElementById('mgz-use-sys-sig')?.checked !== false;

    if (!toList.length) { notify('Enter at least one valid recipient email in To.', 'error'); return; }
    if (!subject) { notify('Email subject cannot be empty.', 'error'); return; }

    const btn = document.getElementById('mgz-send-btn');
    const origHtml = btn.innerHTML;
    btn.disabled = true;

    try {
      const draft = activeAdapter && typeof activeAdapter.getDraft === 'function' ? activeAdapter.getDraft() : {};
      const senderMeta = (activeAdapter && typeof activeAdapter.getSenderMeta === 'function') ? activeAdapter.getSenderMeta() : {};

      let attachment = null;
      if (attachMode !== 'none') {
        if (reuseCachedPreview && _cachedPreview && _cachedPreview.mode === attachMode) {
          attachment = {
            fileName: _cachedPreview.fileName,
            mimeType: _cachedPreview.mimeType,
            base64: _cachedPreview.base64
          };
        } else {
          btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Preparing ${attachMode.toUpperCase()} Attachment...`;
          const built = await buildAttachmentWithBlob(attachMode, draft.baseFileName);
          if (built) {
            attachment = { fileName: built.fileName, mimeType: built.mimeType, base64: built.base64 };
          }
        }
      }

      const finalContent = useSysSig
        ? buildFullHtmlEmail(plainBody, true, senderMeta)
        : plainBody;

      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending via Zoho Mail...';
      const payload = {
        fromAddress,
        toAddress: to,
        ccAddress: cc,
        bccAddress: bcc,
        subject,
        content: finalContent,
        isHtml: useSysSig,
        mailFormat: useSysSig ? 'html' : 'plaintext',
        appendSignature: !useSysSig,
        attachment
      };
      const res = await fetch(bridgeUrl + '/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-key': bridgeKey
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || ('HTTP ' + res.status));

      persistAllUsedEmails(toList, ccList, bccList, draft.partyName);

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
    const toList = getFieldEmails('to');
    const ccList = getFieldEmails('cc');
    const bccList = getFieldEmails('bcc');
    const to = toList.join(', ');
    const cc = ccList.join(', ');
    const bcc = bccList.join(', ');
    const subject = (document.getElementById('mgz-subject')?.value || '').trim();
    const body = (document.getElementById('mgz-body')?.value || '').trim();
    const draft = activeAdapter && typeof activeAdapter.getDraft === 'function' ? activeAdapter.getDraft() : {};

    persistAllUsedEmails(toList, ccList, bccList, draft.partyName);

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
      if (bcc) params.set('bcc', bcc);
      if (subject) params.set('subject', subject);
      if (body) params.set('body', body);
      global.open('https://' + ZOHO_WEB_HOST + '/zm/#compose?' + params.toString(), '_blank', 'noopener,noreferrer');
      closeModal();
      notify('Opened Zoho Webmail! Draft body copied to clipboard (Ctrl+V if needed).', 'success');
    } else {
      const qp = [];
      if (cc) qp.push('cc=' + encodeURIComponent(cc));
      if (bcc) qp.push('bcc=' + encodeURIComponent(bcc));
      qp.push('subject=' + encodeURIComponent(subject));
      qp.push('body=' + encodeURIComponent(body));
      global.location.href = 'mailto:' + encodeURIComponent(to) + '?' + qp.join('&');
      closeModal();
      notify('Opening default email app with pre-filled draft.', 'success');
    }
  }

  function renderSubjectPresets() {
    const host = document.getElementById('mgz-subject-presets');
    if (!host) return;
    const variants = (activeAdapter && typeof activeAdapter.getSubjectVariants === 'function')
      ? (activeAdapter.getSubjectVariants() || [])
      : [];
    if (!variants.length) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    host.classList.remove('hidden');
    host.innerHTML = variants.map((v, i) => `
      <button type="button" data-idx="${i}" class="mgz-sub-preset px-2 py-0.5 rounded border text-[9.5px] font-black transition ${i === 0 ? 'bg-orange-600 text-white border-orange-600' : 'bg-slate-100 text-slate-800 border-slate-300 hover:bg-orange-50 hover:border-orange-400'}">${esc(v.label)}</button>
    `).join('');
    host.querySelectorAll('.mgz-sub-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-idx'), 10);
        const item = variants[idx];
        if (!item) return;
        const subInp = document.getElementById('mgz-subject');
        if (subInp) subInp.value = String(item.subject || '').toUpperCase();
        host.querySelectorAll('.mgz-sub-preset').forEach((b, j) => {
          b.className = 'mgz-sub-preset px-2 py-0.5 rounded border text-[9.5px] font-black transition ' +
            (j === idx ? 'bg-orange-600 text-white border-orange-600' : 'bg-slate-100 text-slate-800 border-slate-300 hover:bg-orange-50 hover:border-orange-400');
        });
      });
    });
  }

  function openModal() {
    if (activeAdapter && typeof activeAdapter.canSend === 'function') {
      if (!activeAdapter.canSend()) return;
    }
    ensureModalDOM();
    clearPreviewCache();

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

    setFieldEmails('to', toEmail);
    const savedCc = String(draft.cc || lsGet(LS_KEYS.cc) || '').trim();
    const ccEmails = parseEmailString(savedCc);
    if (!ccEmails.some(e => e.toLowerCase() === DEFAULT_CC_ALWAYS)) {
      ccEmails.unshift(DEFAULT_CC_ALWAYS);
    }
    setFieldEmails('cc', ccEmails);
    setFieldEmails('bcc', String(draft.bcc || lsGet(LS_KEYS.bcc) || '').trim());

    ['to', 'cc', 'bcc'].forEach(f => {
      const inp = document.getElementById(`mgz-${f}-input`);
      if (inp) inp.value = '';
    });

    document.getElementById('mgz-subject').value = String(draft.subject || '').trim();
    document.getElementById('mgz-body').value = String(draft.body || '').trim();
    document.getElementById('mgz-sig-preview-box')?.classList.add('hidden');
    renderSubjectPresets();

    updateStatusUI();
    const cfg = getConfig();
    if (cfg.bridgeUrl && cfg.bridgeKey && !getCachedZohoContacts().length) {
      syncContacts(true);
    }

    document.getElementById('mg-zoho-email-modal').classList.remove('hidden');
  }

  function closeModal() {
    clearPreviewCache();
    document.getElementById('mgz-pdf-preview-modal')?.classList.add('hidden');
    document.getElementById('mg-zoho-email-modal')?.classList.add('hidden');
  }

  global.MGZohoMailBridge = {
    version: '2.0',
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
    syncContacts,
    buildSystemSignatureHtml,
    buildPdfBlob: buildSmartDomPdfBlob,
    async generatePdf() {
      const domRoot = (activeAdapter && typeof activeAdapter.getPdfRoot === 'function' ? activeAdapter.getPdfRoot() : null)
        || document.getElementById('document-area')
        || document.getElementById('po-a4-sheet');
      if (domRoot) return await buildSmartDomPdfBlob(domRoot);
      if (activeAdapter && typeof activeAdapter.getPngBlob === 'function') {
        const pngBlob = await activeAdapter.getPngBlob();
        return await pngBlobToPdfBlob(pngBlob);
      }
      throw new Error('Document container not found for PDF generation.');
    }
  };
})(window);
