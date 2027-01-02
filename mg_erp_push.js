/**
 * MG Transformer ERP — Reusable Cloud Web Push Client (v1.0)
 * Drop into ANY MG Transformer ERP HTML tool:
 *   <script defer src="./mg_erp_push.js?v=20270102a"></script>
 *
 * Works when browser/app is minimized OR completely closed (Windows Chrome/Edge,
 * Android Chrome/PWA, iOS 16.4+ Home Screen PWA).
 * Shares the existing `mg_zoho_bridge_key` from localStorage — zero hardcoded secrets.
 */
(function () {
  'use strict';

  const DEFAULT_WORKER_HOSTS = [
    'mg-erp-push.mukund-gawale-0.workers.dev',
    'dawn-unit-ca3fmg-erp-push.mukund-gawale-0.workers.dev'
  ];
  const LS_WORKER_URL = 'mg_erp_push_url';
  const LS_BRIDGE_KEY = 'mg_zoho_bridge_key';
  const LS_PUSH_SUB_ACTIVE = 'mg_erp_push_active_v1';

  let _cfg = {
    appName: 'MG Transformer ERP',
    serviceWorkerUrl: './sw.js',
    workerUrl: '',
    getIdentity: null,
    onStatusChange: null
  };
  let _cachedVapidKey = '';
  let _resolvedWorkerUrl = '';
  let _currentEndpoint = '';
  let _cloudSubscribed = false;

  function getCandidateWorkerUrls() {
    const urls = [];
    const add = (u) => {
      const clean = String(u || '').trim().replace(/\/+$/, '');
      if (clean && !urls.includes(clean)) urls.push(clean);
    };
    if (_resolvedWorkerUrl) add(_resolvedWorkerUrl);
    if (_cfg.workerUrl) add(_cfg.workerUrl);
    try {
      const saved = localStorage.getItem(LS_WORKER_URL);
      if (saved) add(saved);
    } catch (_) {}
    DEFAULT_WORKER_HOSTS.forEach((h) => add('https://' + h));
    return urls;
  }

  function getWorkerUrl() {
    return getCandidateWorkerUrls()[0];
  }

  function getBridgeKey() {
    try {
      return (localStorage.getItem(LS_BRIDGE_KEY) || '').trim();
    } catch (_) {
      return '';
    }
  }

  function setBridgeKey(key) {
    try {
      if (key && String(key).trim()) {
        localStorage.setItem(LS_BRIDGE_KEY, String(key).trim());
      }
    } catch (_) {}
  }

  function getIdentity() {
    if (typeof _cfg.getIdentity === 'function') {
      try {
        const id = _cfg.getIdentity() || {};
        return {
          role: String(id.role || window.mgRole || 'staff').toLowerCase(),
          email: String(id.email || window.mgCurrentUserEmail || '').trim().toLowerCase(),
          name: String(id.name || window.mgUserName || '').trim()
        };
      } catch (_) {}
    }
    return {
      role: String(window.mgRole || 'staff').toLowerCase(),
      email: String(window.mgCurrentUserEmail || '').trim().toLowerCase(),
      name: String(window.mgUserName || '').trim()
    };
  }

  function detectDeviceLabel() {
    const ua = navigator.userAgent || '';
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    const os = /Windows/i.test(ua)
      ? 'Windows'
      : /Android/i.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Mac OS X/i.test(ua)
      ? 'macOS'
      : 'Device';
    const browser = /Edg\//i.test(ua)
      ? 'Edge'
      : /Chrome\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
      ? 'Firefox'
      : /Safari\//i.test(ua)
      ? 'Safari'
      : 'Browser';
    return `${os} ${browser}${isMobile ? ' (Mobile)' : ' (PC)'}`;
  }

  function urlBase64ToUint8Array(base64String) {
    const clean = String(base64String || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
    const raw = atob(clean + pad);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function emitStatus() {
    if (typeof _cfg.onStatusChange === 'function') {
      try {
        _cfg.onStatusChange(getStatus());
      } catch (_) {}
    }
  }

  function isPushSupported() {
    return (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      (location.protocol === 'https:' || location.hostname === 'localhost')
    );
  }

  async function ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    await navigator.serviceWorker.register(_cfg.serviceWorkerUrl || './sw.js');
    return navigator.serviceWorker.ready;
  }

  async function fetchVapidPublicKey() {
    if (_cachedVapidKey && _resolvedWorkerUrl) return _cachedVapidKey;
    const candidates = getCandidateWorkerUrls();
    let lastErr = null;
    for (const base of candidates) {
      try {
        const res = await fetch(`${base}/vapid-public-key`, { method: 'GET', cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.publicKey) {
          _resolvedWorkerUrl = base;
          _cachedVapidKey = String(data.publicKey).trim();
          try {
            localStorage.setItem(LS_WORKER_URL, base);
          } catch (_) {}
          return _cachedVapidKey;
        }
        lastErr = new Error(data.error || `HTTP ${res.status} from ${base}`);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Cloud push server unavailable.');
  }

  async function registerSubOnWorker(sub) {
    const bridgeKey = getBridgeKey();
    if (!bridgeKey) {
      return { ok: false, needsBridgeKey: true, error: 'Bridge Security Key not set on this device yet.' };
    }
    const id = getIdentity();
    const res = await fetch(`${getWorkerUrl()}/subscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bridge-key': bridgeKey
      },
      body: JSON.stringify({
        role: id.role,
        email: id.email,
        name: id.name,
        appName: _cfg.appName,
        deviceLabel: detectDeviceLabel(),
        subscription: sub.toJSON ? sub.toJSON() : sub
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Subscribe failed (HTTP ${res.status})`);
    }
    _currentEndpoint = sub.endpoint || '';
    _cloudSubscribed = true;
    try {
      localStorage.setItem(LS_PUSH_SUB_ACTIVE, '1');
    } catch (_) {}
    emitStatus();
    return { ok: true, id: data.id, role: data.role, email: data.email };
  }

  async function enable(opts = {}) {
    if (!isPushSupported()) {
      return { ok: false, error: 'Cloud Web Push requires HTTPS and a modern browser (Chrome/Edge/Android/iOS PWA).' };
    }

    let bridgeKey = getBridgeKey();
    if (!bridgeKey && opts.promptForKey !== false && !opts.silent) {
      const entered = window.prompt(
        'Enter MG Transformer Bridge Security Key (same key used for Zoho Direct Email) to activate Cloud Push Notifications on this device:'
      );
      if (entered && entered.trim()) {
        setBridgeKey(entered.trim());
        bridgeKey = entered.trim();
      }
    }

    let perm = Notification.permission;
    if (perm !== 'granted') {
      if (opts.silent) return { ok: false, permission: perm, error: 'Notification permission not granted yet.' };
      perm = await Notification.requestPermission();
    }
    if (perm !== 'granted') {
      emitStatus();
      return { ok: false, permission: perm, error: 'Browser notification permission was not granted.' };
    }

    const reg = await ensureServiceWorker();
    if (!reg || !reg.pushManager) {
      return { ok: false, error: 'Service Worker PushManager is unavailable.' };
    }

    let vapidKey = '';
    try {
      vapidKey = await fetchVapidPublicKey();
    } catch (e) {
      return { ok: false, permission: 'granted', error: e.message || 'Push server not reachable yet.' };
    }

    const appServerKey = urlBase64ToUint8Array(vapidKey);
    let sub = await reg.pushManager.getSubscription();

    // If existing subscription belongs to an older VAPID key, rotate it cleanly
    if (sub && sub.options && sub.options.applicationServerKey) {
      const existingBytes = new Uint8Array(sub.options.applicationServerKey);
      let same = existingBytes.length === appServerKey.length;
      if (same) {
        for (let i = 0; i < existingBytes.length; i++) {
          if (existingBytes[i] !== appServerKey[i]) {
            same = false;
            break;
          }
        }
      }
      if (!same) {
        try {
          await sub.unsubscribe();
        } catch (_) {}
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey
      });
    }

    _currentEndpoint = sub.endpoint || '';
    const regResult = await registerSubOnWorker(sub);
    return { ...regResult, permission: 'granted', endpoint: _currentEndpoint };
  }

  async function syncSubscription() {
    if (!isPushSupported() || Notification.permission !== 'granted') return { ok: false };
    if (!getBridgeKey()) return { ok: false, needsBridgeKey: true };
    try {
      return await enable({ silent: true, promptForKey: false });
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  async function send(opts = {}) {
    const bridgeKey = getBridgeKey();
    if (!bridgeKey) {
      return { ok: false, skipped: true, error: 'Bridge Security Key not set.' };
    }
    const id = getIdentity();
    const payload = {
      targetRole: opts.targetRole || 'all',
      targetEmail: opts.targetEmail || '',
      targetEndpoint: opts.targetEndpoint || '',
      excludeEmail: opts.excludeSelf ? id.email : (opts.excludeEmail || ''),
      excludeEndpoint: opts.excludeSelf ? _currentEndpoint : (opts.excludeEndpoint || ''),
      title: opts.title || `${_cfg.appName} Alert`,
      body: opts.body || '',
      url: opts.url || (location.pathname + location.search),
      tag: opts.tag || `mg-erp-${Date.now()}`,
      appName: opts.appName || _cfg.appName,
      eventType: opts.eventType || 'erp_alert',
      icon: opts.icon || '/MG_LOGO_WITH_NAME-removebg-preview.png',
      badge: opts.badge || '/MG_LOGO_WITH_NAME-removebg-preview.png',
      data: opts.data || {}
    };

    try {
      const res = await fetch(`${getWorkerUrl()}/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-key': bridgeKey
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || `Push send failed (HTTP ${res.status})` };
      }
      return data;
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  async function test() {
    const subRes = await enable({ silent: false, promptForKey: true });
    if (!subRes.ok || !subRes.endpoint) {
      return subRes;
    }
    return send({
      targetEndpoint: subRes.endpoint,
      excludeSelf: false,
      title: `${_cfg.appName} — Cloud Push Active`,
      body: 'Real cloud push delivered! This works even when Chrome or this app is minimized or closed.',
      url: location.pathname,
      tag: 'mg-erp-cloud-test-' + Date.now(),
      eventType: 'cloud_test'
    });
  }

  function getStatus() {
    return {
      pushSupported: isPushSupported(),
      permission: 'Notification' in window ? Notification.permission : 'unsupported',
      hasBridgeKey: Boolean(getBridgeKey()),
      cloudSubscribed: _cloudSubscribed || localStorage.getItem(LS_PUSH_SUB_ACTIVE) === '1',
      workerUrl: getWorkerUrl(),
      endpoint: _currentEndpoint
    };
  }

  function init(options = {}) {
    _cfg = { ..._cfg, ...options };
    if (isPushSupported()) {
      ensureServiceWorker()
        .then(() => {
          if (Notification.permission === 'granted' && getBridgeKey()) {
            return syncSubscription();
          }
        })
        .catch(() => {});
    }
    emitStatus();
    return getStatus();
  }

  window.MGErpPush = {
    init,
    enable,
    syncSubscription,
    send,
    test,
    getStatus,
    setBridgeKey,
    getWorkerUrl
  };
})();
