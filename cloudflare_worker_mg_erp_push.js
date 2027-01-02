/**
 * MG Transformer ERP — Universal Cloud Web Push Worker (RFC 8291 + RFC 8292)
 * Zero dependencies. Runs on Cloudflare Workers + KV (MG_PUSH_SUBS).
 * Reusable across ALL MG Transformer ERP tools (Quotation, PI, PO, DC, Service Report, HR, etc.).
 *
 * Required Cloudflare Bindings / Secrets:
 *   - KV Namespace Binding: MG_PUSH_SUBS
 *   - Secret: BRIDGE_KEY         (same x-bridge-key used by mg-zoho-mail-bridge)
 *   - Secret: VAPID_PUBLIC_KEY   (65-byte uncompressed P-256 public key, base64url)
 *   - Secret: VAPID_PRIVATE_KEY  (32-byte P-256 private scalar 'd', base64url)
 * Optional Vars:
 *   - ALLOWED_ORIGIN_HOST        (default: "mgtransformer.com")
 *   - VAPID_SUBJECT              (default: "mailto:mukund.gawale@mgtransformer.com")
 */

const TEXT_ENCODER = new TextEncoder();

function buildHttpsBase(host, fallbackHost) {
  const clean = String(host || fallbackHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return 'https://' + clean;
}

function parseAllowedOrigins(env) {
  const raw = String(env.ALLOWED_ORIGIN_HOST || 'mgtransformer.com');
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((h) => buildHttpsBase(h, 'mgtransformer.com'));
}

function getCorsHeaders(request, env) {
  const origin = (request.headers.get('Origin') || '').trim().replace(/\/+$/, '');
  const allowed = parseAllowedOrigins(env);
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-bridge-key',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders
    }
  });
}

function timingSafeEqualStr(a, b) {
  const ba = TEXT_ENCODER.encode(String(a || ''));
  const bb = TEXT_ENCODER.encode(String(b || ''));
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

function checkBridgeKey(request, env) {
  const expected = String(env.BRIDGE_KEY || '').trim();
  if (!expected) return { ok: false, status: 500, error: 'BRIDGE_KEY secret not configured on Worker.' };
  const provided = String(request.headers.get('x-bridge-key') || '').trim();
  if (!provided || !timingSafeEqualStr(provided, expected)) {
    return { ok: false, status: 401, error: 'Unauthorized: invalid or missing x-bridge-key.' };
  }
  return { ok: true };
}

function b64urlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlDecode(str) {
  const clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, dataBytes);
  return new Uint8Array(sig);
}

async function hkdfExtractAndExpand(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const t1 = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return t1.slice(0, length);
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(String(str || '')));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function importVapidPrivateKey(publicKeyB64Url, privateKeyB64Url) {
  const pub = b64urlDecode(publicKeyB64Url);
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 public key (base64url).');
  }
  const x = b64urlEncode(pub.slice(1, 33));
  const y = b64urlEncode(pub.slice(33, 65));
  const d = String(privateKeyB64Url || '').trim();
  if (!d) throw new Error('VAPID_PRIVATE_KEY is missing.');
  return crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

async function createVapidAuthHeader(endpoint, env) {
  const origin = new URL(endpoint).origin;
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = b64urlEncode(TEXT_ENCODER.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = b64urlEncode(
    TEXT_ENCODER.encode(
      JSON.stringify({
        aud: origin,
        exp: nowSec + 12 * 3600,
        sub: String(env.VAPID_SUBJECT || 'mailto:mukund.gawale@mgtransformer.com').trim()
      })
    )
  );
  const unsigned = `${headerB64}.${payloadB64}`;
  const privateKey = await importVapidPrivateKey(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    TEXT_ENCODER.encode(unsigned)
  );
  const jwt = `${unsigned}.${b64urlEncode(new Uint8Array(sigBuf))}`;
  return `vapid t=${jwt}, k=${String(env.VAPID_PUBLIC_KEY).trim()}`;
}

/**
 * RFC 8291 + RFC 8188 aes128gcm Web Push Payload Encryption
 */
async function encryptWebPushPayload(subscription, payloadObj) {
  const uaPublicRaw = b64urlDecode(subscription?.keys?.p256dh || '');
  const authSecret = b64urlDecode(subscription?.keys?.auth || '');
  if (uaPublicRaw.length !== 65 || uaPublicRaw[0] !== 0x04) {
    throw new Error('Invalid subscription p256dh public key.');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscription auth secret.');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, asKeyPair.privateKey, 256)
  );

  const keyInfo = concatBytes(
    TEXT_ENCODER.encode('WebPush: info\0'),
    uaPublicRaw,
    asPublicRaw
  );
  const ikm = await hkdfExtractAndExpand(authSecret, ecdhSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfExtractAndExpand(salt, ikm, TEXT_ENCODER.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExtractAndExpand(salt, ikm, TEXT_ENCODER.encode('Content-Encoding: nonce\0'), 12);

  const plaintext = TEXT_ENCODER.encode(JSON.stringify(payloadObj));
  const record = concatBytes(plaintext, new Uint8Array([0x02])); // RFC 8188 final record delimiter

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, record)
  );

  // RFC 8188 header: salt(16) || rs(4, BE) || idlen(1) || keyid(65)
  const header = new Uint8Array(16 + 4 + 1 + asPublicRaw.length);
  header.set(salt, 0);
  const rsView = new DataView(header.buffer);
  rsView.setUint32(16, 4096, false);
  header[20] = asPublicRaw.length;
  header.set(asPublicRaw, 21);

  return concatBytes(header, ciphertext);
}

async function sendSinglePush(subRecord, payloadObj, env) {
  const endpoint = subRecord?.subscription?.endpoint;
  if (!endpoint) return { ok: false, status: 0, expired: true, error: 'Missing endpoint' };

  const bodyBytes = await encryptWebPushPayload(subRecord.subscription, payloadObj);
  const authHeader = await createVapidAuthHeader(endpoint, env);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Urgency': 'high'
    },
    body: bodyBytes
  });

  const expired = res.status === 404 || res.status === 410;
  let respText = '';
  if (!res.ok) {
    respText = (await res.text().catch(() => '')).slice(0, 240);
  }
  return {
    ok: res.ok,
    status: res.status,
    expired,
    error: res.ok ? '' : respText || `HTTP ${res.status}`
  };
}

async function listAllSubscriptions(env) {
  if (!env.MG_PUSH_SUBS) {
    throw new Error('KV namespace binding MG_PUSH_SUBS is not configured on Worker.');
  }
  const records = [];
  let cursor = undefined;
  for (let page = 0; page < 10; page++) {
    const listed = await env.MG_PUSH_SUBS.list({ prefix: 'sub:', cursor, limit: 100 });
    const values = await Promise.all(
      (listed.keys || []).map(async (k) => {
        const raw = await env.MG_PUSH_SUBS.get(k.name);
        if (!raw) return null;
        try {
          return { kvKey: k.name, ...JSON.parse(raw) };
        } catch {
          return null;
        }
      })
    );
    for (const v of values) if (v) records.push(v);
    if (listed.list_complete || !listed.cursor) break;
    cursor = listed.cursor;
  }
  return records;
}

function matchesTarget(rec, filter) {
  const recRole = String(rec.role || '').toLowerCase();
  const recEmail = String(rec.email || '').toLowerCase();
  const recEndpoint = String(rec.subscription?.endpoint || '');

  const excludeEndpoint = String(filter.excludeEndpoint || '').trim();
  if (excludeEndpoint && recEndpoint === excludeEndpoint) return false;

  const excludeEmail = String(filter.excludeEmail || '').trim().toLowerCase();
  if (excludeEmail && recEmail && recEmail === excludeEmail) return false;

  const targetEndpoint = String(filter.targetEndpoint || '').trim();
  if (targetEndpoint) return recEndpoint === targetEndpoint;

  const targetEmail = String(filter.targetEmail || '').trim().toLowerCase();
  if (targetEmail) return recEmail === targetEmail;

  const targetRole = String(filter.targetRole || 'all').trim().toLowerCase();
  if (targetRole === 'all' || !targetRole) return true;
  if (targetRole === 'owner') return recRole === 'owner';
  if (targetRole === 'staff') return recRole === 'staff' || recRole === 'engineer';
  return recRole === targetRole;
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (request.method === 'GET' && (path === '/' || path === '/health')) {
        return jsonResponse(
          {
            ok: true,
            service: 'mg-erp-push',
            vapidConfigured: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
            bridgeKeyConfigured: Boolean(env.BRIDGE_KEY),
            kvBound: Boolean(env.MG_PUSH_SUBS)
          },
          200,
          cors
        );
      }

      if (request.method === 'GET' && path === '/vapid-public-key') {
        const pub = String(env.VAPID_PUBLIC_KEY || '').trim();
        if (!pub) {
          return jsonResponse({ ok: false, error: 'VAPID_PUBLIC_KEY secret not configured.' }, 500, cors);
        }
        return jsonResponse({ ok: true, publicKey: pub }, 200, cors);
      }

      // All state-changing & send endpoints require x-bridge-key
      const auth = checkBridgeKey(request, env);
      if (!auth.ok) {
        return jsonResponse({ ok: false, error: auth.error }, auth.status, cors);
      }

      if (request.method === 'GET' && path === '/subscribers') {
        const subs = await listAllSubscriptions(env);
        return jsonResponse(
          {
            ok: true,
            count: subs.length,
            devices: subs.map((s) => ({
              role: s.role,
              email: s.email,
              name: s.name,
              appName: s.appName,
              deviceLabel: s.deviceLabel,
              updatedAt: s.updatedAt
            }))
          },
          200,
          cors
        );
      }

      if (request.method === 'POST' && path === '/subscribe') {
        if (!env.MG_PUSH_SUBS) {
          return jsonResponse({ ok: false, error: 'MG_PUSH_SUBS KV namespace is not bound.' }, 500, cors);
        }
        const body = await request.json().catch(() => null);
        const sub = body?.subscription;
        if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
          return jsonResponse({ ok: false, error: 'Invalid PushSubscription object.' }, 400, cors);
        }
        const hash = (await sha256Hex(sub.endpoint)).slice(0, 24);
        const kvKey = `sub:${hash}`;
        const record = {
          id: hash,
          role: String(body.role || 'staff').toLowerCase(),
          email: String(body.email || '').trim().toLowerCase(),
          name: String(body.name || '').trim().slice(0, 80),
          appName: String(body.appName || 'MG Transformer ERP').trim().slice(0, 80),
          deviceLabel: String(body.deviceLabel || '').trim().slice(0, 120),
          subscription: {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }
          },
          updatedAt: new Date().toISOString()
        };
        await env.MG_PUSH_SUBS.put(kvKey, JSON.stringify(record));
        return jsonResponse({ ok: true, id: hash, role: record.role, email: record.email }, 200, cors);
      }

      if (request.method === 'POST' && path === '/unsubscribe') {
        if (!env.MG_PUSH_SUBS) {
          return jsonResponse({ ok: false, error: 'MG_PUSH_SUBS KV namespace is not bound.' }, 500, cors);
        }
        const body = await request.json().catch(() => null);
        const endpoint = String(body?.endpoint || body?.subscription?.endpoint || '').trim();
        if (!endpoint) {
          return jsonResponse({ ok: false, error: 'endpoint is required.' }, 400, cors);
        }
        const hash = (await sha256Hex(endpoint)).slice(0, 24);
        await env.MG_PUSH_SUBS.delete(`sub:${hash}`);
        return jsonResponse({ ok: true, removed: hash }, 200, cors);
      }

      if (request.method === 'POST' && path === '/send') {
        if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
          return jsonResponse({ ok: false, error: 'VAPID secrets are not configured on Worker.' }, 500, cors);
        }
        const body = await request.json().catch(() => null);
        if (!body || !body.title) {
          return jsonResponse({ ok: false, error: 'Notification title is required.' }, 400, cors);
        }

        const allSubs = await listAllSubscriptions(env);
        const matched = allSubs.filter((rec) => matchesTarget(rec, body));

        const payload = {
          title: String(body.title).slice(0, 120),
          body: String(body.body || '').slice(0, 320),
          url: String(body.url || '/smart_quotation_pro_test.html'),
          tag: String(body.tag || `mg-erp-${Date.now()}`).slice(0, 80),
          appName: String(body.appName || 'MG Transformer ERP').slice(0, 80),
          eventType: String(body.eventType || 'erp_alert').slice(0, 50),
          icon: String(body.icon || '/MG_LOGO_WITH_NAME-removebg-preview.png'),
          badge: String(body.badge || '/MG_LOGO_WITH_NAME-removebg-preview.png'),
          data: body.data && typeof body.data === 'object' ? body.data : {},
          sentAt: new Date().toISOString()
        };

        let sent = 0;
        let failed = 0;
        let pruned = 0;
        const errors = [];

        await Promise.all(
          matched.map(async (rec) => {
            try {
              const r = await sendSinglePush(rec, payload, env);
              if (r.ok) {
                sent++;
              } else {
                failed++;
                if (r.expired && rec.kvKey) {
                  await env.MG_PUSH_SUBS.delete(rec.kvKey);
                  pruned++;
                }
                errors.push({ email: rec.email, status: r.status, error: r.error });
              }
            } catch (err) {
              failed++;
              errors.push({ email: rec.email, error: String(err?.message || err) });
            }
          })
        );

        return jsonResponse(
          {
            ok: true,
            totalRegistered: allSubs.length,
            matched: matched.length,
            sent,
            failed,
            pruned,
            errors: errors.slice(0, 5)
          },
          200,
          cors
        );
      }

      return jsonResponse({ ok: false, error: 'Not found.' }, 404, cors);
    } catch (err) {
      return jsonResponse({ ok: false, error: String(err?.message || err || 'Internal error') }, 500, cors);
    }
  }
};

export { encryptWebPushPayload, createVapidAuthHeader, b64urlEncode, b64urlDecode };
