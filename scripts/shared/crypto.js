/**
 * crypto.js — BreedLink end-to-end encrypted messages (window.BLCrypto)
 *
 * How it works
 *   - Every user has an ECDH P-256 key pair made in the browser.
 *   - The public key goes to user_public_keys so others can encrypt to it.
 *   - The private key is encrypted with a key derived from the user's
 *     password (PBKDF2-SHA256, 600k rounds → AES-GCM) and stored in
 *     user_private_keys. The server never sees the password or the plain key.
 *   - After login the unlocked private key is kept in this browser's
 *     IndexedDB, and removed again on logout.
 *   - Two users share one AES-GCM key: ECDH(my private, their public) → HKDF.
 *     Message text is stored as "e2e1:<iv>:<ciphertext>" (base64).
 *
 * Loaded on every page by core.js. Other scripts wait for it with
 *   await window.BLCryptoReady   (resolves to BLCrypto, or null if it failed)
 */
(function () {
  'use strict';
  if (window.BLCrypto) return;

  var subtle = (window.crypto && window.crypto.subtle) || null;
  var PREFIX = 'e2e1:';
  var ITERATIONS = 600000;
  var CURVE = { name: 'ECDH', namedCurve: 'P-256' };
  var enc = new TextEncoder();
  var dec = new TextDecoder();

  /* ── Encoding helpers ─────────────────────────────────────────────── */
  function b64(buf) {
    var bytes = new Uint8Array(buf), s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function unb64(s) { return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }
  function rand(n) { return window.crypto.getRandomValues(new Uint8Array(n)); }

  /* ── Core crypto (no network, no storage) ─────────────────────────── */
  async function passwordKey(password, salt, iterations) {
    var base = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function wrapPrivate(privateKey, password) {
    var salt = rand(16), iv = rand(12);
    var key = await passwordKey(password, salt, ITERATIONS);
    var pkcs8 = await subtle.exportKey('pkcs8', privateKey);
    var ct = await subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, pkcs8);
    return { v: 1, iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  }

  // Throws if the password is wrong (AES-GCM authentication fails).
  async function unwrapPrivate(wrapped, password) {
    var key = await passwordKey(password, unb64(wrapped.salt), wrapped.iterations || ITERATIONS);
    var pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(wrapped.iv) }, key, unb64(wrapped.ct));
    var privateKey = await subtle.importKey('pkcs8', pkcs8, CURVE, true, ['deriveBits']);
    return { privateKey: privateKey, publicJwk: await publicFromPrivate(privateKey) };
  }

  async function publicFromPrivate(privateKey) {
    var jwk = await subtle.exportKey('jwk', privateKey);
    return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  }

  async function generatePair() {
    var kp = await subtle.generateKey(CURVE, true, ['deriveBits']);
    return { privateKey: kp.privateKey, publicJwk: await publicFromPrivate(kp.privateKey) };
  }

  // Same key on both sides: ECDH(a.priv, b.pub) == ECDH(b.priv, a.pub).
  async function sharedKey(privateKey, theirJwk, idA, idB) {
    var pub = await subtle.importKey('jwk', theirJwk, CURVE, false, []);
    var bits = await subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
    var hkdf = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: enc.encode([idA, idB].sort().join(':')), info: enc.encode('breedlink-e2e1') },
      hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encryptWith(key, text) {
    var iv = rand(12);
    var ct = await subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, enc.encode(text));
    return PREFIX + b64(iv) + ':' + b64(ct);
  }

  async function decryptWith(key, payload) {
    var parts = payload.slice(PREFIX.length).split(':');
    var pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(parts[0]) }, key, unb64(parts[1]));
    return dec.decode(pt);
  }

  function isEncrypted(text) { return typeof text === 'string' && text.indexOf(PREFIX) === 0; }
  function sameJwk(a, b) { return !!(a && b && a.x === b.x && a.y === b.y); }

  /* ── IndexedDB (unlocked key for this browser) ────────────────────── */
  var DB_NAME = 'breedlink-e2e', STORE = 'keys';
  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  async function idb(mode, fn) {
    var db = await openDb();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE, mode);
      var req = fn(tx.objectStore(STORE));
      tx.oncomplete = function () { db.close(); resolve(req ? req.result : undefined); };
      tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
    });
  }
  function idbGet(k) { return idb('readonly', function (s) { return s.get(k); }).catch(function () { return null; }); }
  function idbPut(k, v) { return idb('readwrite', function (s) { return s.put(v, k); }); }
  function idbClear() { return idb('readwrite', function (s) { return s.clear(); }); }

  /* ── Server key storage ───────────────────────────────────────────── */
  function sb() { return window.supabase; }

  // Plain select (not maybeSingle): db.js's maybeSingle hides errors, and a
  // failed read must never look like "no key yet" (that would replace keys).
  async function fetchOne(table, column, userId) {
    var r = await sb().from(table).select(column).eq('user_id', userId);
    if (r.error || !Array.isArray(r.data)) throw r.error || new Error('Could not read ' + table);
    return r.data[0] ? r.data[0][column] : null;
  }
  function fetchPublic(userId) { return fetchOne('user_public_keys', 'public_key', userId); }
  function fetchWrapped(userId) { return fetchOne('user_private_keys', 'wrapped', userId); }
  async function savePublic(userId, publicJwk) {
    var r = await sb().from('user_public_keys').upsert({ user_id: userId, public_key: publicJwk }, { onConflict: 'user_id' });
    if (r.error) throw r.error;
  }
  async function saveWrapped(userId, wrapped) {
    var r = await sb().from('user_private_keys').upsert({ user_id: userId, wrapped: wrapped }, { onConflict: 'user_id' });
    if (r.error) throw r.error;
  }
  async function publishNewPair(userId, password) {
    var pair = await generatePair();
    await saveWrapped(userId, await wrapPrivate(pair.privateKey, password));
    await savePublic(userId, pair.publicJwk);
    return pair;
  }

  /* ── Session state ────────────────────────────────────────────────── */
  var state = { userId: null, privateKey: null, publicJwk: null };
  var publicCache = new Map();   // contactId → Promise<jwk|null>
  var sharedCache = new Map();   // contactId + x → Promise<CryptoKey>
  var pendingUnlock = null;

  async function remember(userId, pair) {
    state = { userId: userId, privateKey: pair.privateKey, publicJwk: pair.publicJwk };
    sharedCache.clear();
    try { await idbPut(userId, { privateKey: pair.privateKey, publicJwk: pair.publicJwk }); }
    catch (e) { console.warn('[BLCrypto] could not keep key in this browser:', e); }
  }

  function getContactPublic(contactId) {
    if (!publicCache.has(contactId)) {
      var p = fetchPublic(contactId).catch(function () { return null; });
      publicCache.set(contactId, p);
      // Don't remember "no key yet": the contact may set one up any time.
      p.then(function (jwk) { if (!jwk) publicCache.delete(contactId); });
    }
    return publicCache.get(contactId);
  }

  function getShared(contactId, theirJwk) {
    var k = contactId + '|' + theirJwk.x;
    if (!sharedCache.has(k)) {
      var p = sharedKey(state.privateKey, theirJwk, state.userId, contactId);
      p.catch(function () { sharedCache.delete(k); });
      sharedCache.set(k, p);
    }
    return sharedCache.get(k);
  }

  /* ── Password prompt (for a browser that has no unlocked key) ─────── */
  function promptPassword(errorText) {
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:16px;';
      wrap.innerHTML =
        '<form style="background:var(--bg-card,#fff);color:var(--text-primary,#222);border-radius:14px;max-width:380px;width:100%;padding:22px;box-shadow:0 12px 40px rgba(0,0,0,.25);font-family:inherit;">' +
          '<h3 style="margin:0 0 8px;font-size:18px;">Unlock secure messages</h3>' +
          '<p style="margin:0 0 14px;font-size:14px;color:var(--text-secondary,#555);line-height:1.45;">Your messages are end-to-end encrypted. Enter your BreedLink password to read and send them on this device.</p>' +
          '<input type="password" autocomplete="current-password" required placeholder="Password" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border-color,#ccc);border-radius:8px;font-size:15px;background:transparent;color:inherit;">' +
          '<p data-err style="margin:8px 0 0;font-size:13px;color:#d33;min-height:1em;"></p>' +
          '<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px;">' +
            '<button type="button" data-cancel style="padding:9px 16px;border-radius:8px;border:1px solid var(--border-color,#ccc);background:transparent;color:inherit;cursor:pointer;">Not now</button>' +
            '<button type="submit" style="padding:9px 16px;border-radius:8px;border:0;background:var(--primary,#2e7d32);color:#fff;cursor:pointer;">Unlock</button>' +
          '</div>' +
        '</form>';
      var form = wrap.querySelector('form');
      var input = wrap.querySelector('input');
      wrap.querySelector('[data-err]').textContent = errorText || '';
      function done(value) { wrap.remove(); resolve(value); }
      form.addEventListener('submit', function (e) { e.preventDefault(); if (input.value) done(input.value); });
      wrap.querySelector('[data-cancel]').addEventListener('click', function () { done(null); });
      wrap.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); done(null); } });
      document.body.appendChild(wrap);
      setTimeout(function () { input.focus(); }, 50);
    });
  }

  async function unlockWithPrompt(userId) {
    var error = '';
    for (;;) {
      var password = await promptPassword(error);
      if (!password) return null;
      try {
        var wrapped = await fetchWrapped(userId);
        if (wrapped) {
          var pair;
          try { pair = await unwrapPrivate(wrapped, password); }
          catch (_) { error = 'That password is not correct.'; continue; }
          var serverPub = await fetchPublic(userId);
          if (!sameJwk(serverPub, pair.publicJwk)) await savePublic(userId, pair.publicJwk);
          await remember(userId, pair);
          return pair.privateKey;
        }
        // First time on any device: check the password before using it.
        var u = (await sb().auth.getUser()).data.user;
        var check = await sb().auth.signInWithPassword({ email: u.email, password: password });
        if (check.error) { error = 'That password is not correct.'; continue; }
        var fresh = await publishNewPair(userId, password);
        await remember(userId, fresh);
        return fresh.privateKey;
      } catch (e) {
        console.error('[BLCrypto] unlock failed:', e);
        error = 'Could not unlock right now. Please try again.';
      }
    }
  }

  /* ── Public API ───────────────────────────────────────────────────── */
  var BLCrypto = {
    supported: !!subtle && typeof indexedDB !== 'undefined',
    isEncrypted: isEncrypted,

    hasKey: function (userId) { return state.userId === userId && !!state.privateKey; },

    /** After a successful password sign-in: unlock or create this user's keys. */
    onLogin: async function (userId, password) {
      if (!this.supported || !userId || !password) return;
      try {
        var wrapped = await fetchWrapped(userId);
        var pair = null;
        if (wrapped) {
          try { pair = await unwrapPrivate(wrapped, password); }
          catch (_) {
            // Stored key was locked with an older password (reset elsewhere
            // without this browser). Start fresh: older encrypted messages
            // can no longer be read.
            console.warn('[BLCrypto] stored key does not match this password; creating new keys');
          }
        }
        if (pair) {
          var serverPub = await fetchPublic(userId);
          if (!sameJwk(serverPub, pair.publicJwk)) await savePublic(userId, pair.publicJwk);
        } else {
          pair = await publishNewPair(userId, password);
        }
        await remember(userId, pair);
      } catch (e) {
        console.error('[BLCrypto] onLogin:', e);
      }
    },

    /** After the password changed: lock the key with the new password. */
    onPasswordChanged: async function (userId, newPassword) {
      if (!this.supported || !userId || !newPassword) return;
      try {
        var local = this.hasKey(userId) ? state : await idbGet(userId);
        if (local && local.privateKey) {
          await saveWrapped(userId, await wrapPrivate(local.privateKey, newPassword));
          await remember(userId, { privateKey: local.privateKey, publicJwk: local.publicJwk });
        } else {
          // Password reset on a browser without the key: the old key is lost.
          await remember(userId, await publishNewPair(userId, newPassword));
        }
      } catch (e) {
        console.error('[BLCrypto] onPasswordChanged:', e);
      }
    },

    /**
     * Make sure this browser has the user's unlocked key.
     * Returns true when ready. With { prompt: true } asks for the password
     * if needed (returns false if the user cancels).
     */
    ensureKey: async function (userId, opts) {
      if (!this.supported || !userId) return false;
      if (this.hasKey(userId)) return true;
      if (pendingUnlock) return pendingUnlock;
      var self = this;
      pendingUnlock = (async function () {
        try {
          var local = await idbGet(userId);
          if (local && local.privateKey) {
            var serverPub = await fetchPublic(userId).catch(function () { return null; });
            if (sameJwk(serverPub, local.publicJwk)) {
              state = { userId: userId, privateKey: local.privateKey, publicJwk: local.publicJwk };
              sharedCache.clear();
              return true;
            }
          }
          if (!(opts && opts.prompt)) return false;
          return !!(await unlockWithPrompt(userId));
        } finally {
          pendingUnlock = null;
        }
      })();
      var ok = await pendingUnlock;
      return ok || self.hasKey(userId);
    },

    /**
     * Encrypt text for a conversation. Returns the "e2e1:…" string, or null
     * when the contact has no public key yet (caller decides what to do).
     */
    encryptFor: async function (myId, contactId, text) {
      if (!this.hasKey(myId)) throw new Error('Secure messages are locked on this device');
      var theirJwk = await getContactPublic(contactId);
      if (!theirJwk) return null;
      return encryptWith(await getShared(contactId, theirJwk), text);
    },

    /** Decrypt one stored text. Plain (old) messages are returned unchanged. */
    decryptText: async function (myId, contactId, text) {
      if (!isEncrypted(text)) return text;
      if (!this.hasKey(myId)) return '🔒 Encrypted message (unlock to read)';
      try {
        var theirJwk = await getContactPublic(contactId);
        if (!theirJwk) throw new Error('no key');
        return await decryptWith(await getShared(contactId, theirJwk), text);
      } catch (_) {
        return '🔒 This message can\'t be decrypted on this device';
      }
    },

    /** Decrypt message rows in place (row.text). */
    decryptRows: async function (rows, myId) {
      var self = this;
      await Promise.all((rows || []).map(async function (row) {
        if (!isEncrypted(row.text)) return;
        var other = row.sender_id === myId ? row.receiver_id : row.sender_id;
        row.text = await self.decryptText(myId, other, row.text);
        row.encrypted = true;
      }));
      return rows;
    },

    /** Forget the unlocked key in this browser (logout). */
    clear: async function () {
      state = { userId: null, privateKey: null, publicJwk: null };
      publicCache.clear();
      sharedCache.clear();
      try { await idbClear(); } catch (_) {}
    },

    // For tests.
    _internals: {
      generatePair: generatePair, wrapPrivate: wrapPrivate, unwrapPrivate: unwrapPrivate,
      sharedKey: sharedKey, encryptWith: encryptWith, decryptWith: decryptWith
    }
  };

  window.BLCrypto = BLCrypto;
})();
