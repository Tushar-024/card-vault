// Key hierarchy
//   DEK  random AES-256-GCM key that encrypts the vault. Held only in memory while unlocked.
//   The DEK is stored twice, each copy wrapped (AES-GCM) by a key-encryption key:
//     passphrase KEK = PBKDF2-SHA256(passphrase, salt, 600k)
//     Face ID KEK    = HKDF-SHA256(passkey PRF output). The PRF secret lives in the passkey,
//                      which the phone releases only after Face ID.
//   Backup file = "CVAULT1" | salt(16) | iv(12) | AES-GCM(PBKDF2(backup passphrase), JSON)

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = crypto.subtle;

export const PBKDF2_ITERATIONS = 600_000;
export const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

export const b64 = (buf) => {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
};
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function newDek() {
  return subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

async function passphraseKek(passphrase, salt, iterations = PBKDF2_ITERATIONS) {
  const base = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'],
  );
}

async function prfKek(prfOutput) {
  const base = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('card-vault face-id kek v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey'],
  );
}

async function wrap(dek, kek) {
  const iv = rand(12);
  const wrapped = await subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv });
  return { iv: b64(iv), key: b64(wrapped) };
}

async function unwrap(w, kek) {
  return subtle.unwrapKey('raw', unb64(w.key), kek, { name: 'AES-GCM', iv: unb64(w.iv) },
    { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function wrapWithPassphrase(dek, passphrase) {
  const salt = rand(16);
  const kek = await passphraseKek(passphrase, salt);
  return { salt: b64(salt), iterations: PBKDF2_ITERATIONS, ...(await wrap(dek, kek)) };
}

/** Throws if the passphrase is wrong (GCM tag check fails). */
export async function unwrapWithPassphrase(w, passphrase) {
  const kek = await passphraseKek(passphrase, unb64(w.salt), w.iterations);
  return unwrap(w, kek);
}

export async function wrapWithPrf(dek, prfOutput) {
  return wrap(dek, await prfKek(prfOutput));
}
export async function unwrapWithPrf(w, prfOutput) {
  return unwrap(w, await prfKek(prfOutput));
}

export async function encryptJson(dek, obj) {
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, dek, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(ct) };
}

export async function decryptJson(dek, box) {
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, dek, unb64(box.ct));
  return JSON.parse(dec.decode(pt));
}

// ---- Backup file ----

const MAGIC = enc.encode('CVAULT1');

export async function encryptBackup(obj, passphrase) {
  const salt = rand(16), iv = rand(12);
  const kek = await passphraseKek(passphrase, salt);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, kek, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(MAGIC.length + 16 + 12 + ct.length);
  out.set(MAGIC, 0); out.set(salt, MAGIC.length); out.set(iv, MAGIC.length + 16); out.set(ct, MAGIC.length + 28);
  return out;
}

export class BackupError extends Error {}

export async function decryptBackup(bytes, passphrase) {
  const u = new Uint8Array(bytes);
  if (u.length < MAGIC.length + 28 + 16 || !MAGIC.every((b, i) => u[i] === b)) {
    throw new BackupError('This is not a Card Vault backup file.');
  }
  const salt = u.slice(MAGIC.length, MAGIC.length + 16);
  const iv = u.slice(MAGIC.length + 16, MAGIC.length + 28);
  const kek = await passphraseKek(passphrase, salt);
  let pt;
  try {
    pt = await subtle.decrypt({ name: 'AES-GCM', iv }, kek, u.slice(MAGIC.length + 28));
  } catch {
    throw new BackupError('Wrong backup passphrase, or the file is damaged.');
  }
  return JSON.parse(dec.decode(pt));
}

// ---- Face ID passkey with the WebAuthn PRF extension ----

const PRF_SALT = enc.encode('card-vault prf salt v1').slice(0); // fixed: same input → same secret

export function passkeysSupported() {
  return !!(window.PublicKeyCredential && navigator.credentials?.create);
}

/** Creates the passkey and returns { credId, prf }. prf is null if this device can't give a PRF secret. */
export async function createPasskey() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: rand(32),
      rp: { id: location.hostname, name: 'Card Vault' },
      user: { id: rand(16), name: 'Card Vault', displayName: 'Card Vault' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
      timeout: 120_000,
      extensions: { prf: { eval: { first: PRF_SALT } } },
    },
  });
  const ext = cred.getClientExtensionResults?.().prf;
  const credId = new Uint8Array(cred.rawId);
  if (ext?.results?.first) return { credId, prf: new Uint8Array(ext.results.first) };
  if (ext && ext.enabled === false) return { credId, prf: null };
  // Some platforms only return the PRF secret on sign-in, not on creation.
  const prf = await passkeyPrf(credId);
  return { credId, prf };
}

/** Face ID → the PRF secret. Throws if cancelled. */
export async function passkeyPrf(credId) {
  const a = await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: credId }],
      userVerification: 'required',
      timeout: 120_000,
      extensions: { prf: { eval: { first: PRF_SALT } } },
    },
  });
  const r = a.getClientExtensionResults?.().prf?.results?.first;
  return r ? new Uint8Array(r) : null;
}
