// Sealed boxes for account sync: anyone can seal a message with the admin's
// public key; only the admin's private key opens it (ECDH P-256 + HKDF + AES-GCM).

const subtle = () => (globalThis.crypto && crypto.subtle) || null;
export const canSeal = () => !!subtle();
const te = new TextEncoder();
const td = new TextDecoder();
const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const INFO = te.encode('puckbros-account-v1');

async function boxKey(priv, pub, usage) {
  const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const base = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: INFO }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

let adminPub = null;
export async function seal(obj, publicJwk) {
  if (!adminPub) adminPub = await subtle().importKey('jwk', { ...publicJwk, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const key = await boxKey(eph.privateKey, adminPub, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj)));
  return { epk: b64(await subtle().exportKey('raw', eph.publicKey)), iv: b64(iv), ct: b64(ct) };
}

export async function open(box, privateKey) {
  const epk = await subtle().importKey('raw', unb64(box.epk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const key = await boxKey(privateKey, epk, 'decrypt');
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
  return JSON.parse(td.decode(pt));
}

// the admin key (a passphrase) unlocks the private key; throws if it is wrong
export async function unwrapAdminKey(passphrase, wrapped, algo = 'ECDH') {
  const base = await subtle().importKey('raw', te.encode(passphrase.trim()), 'PBKDF2', false, ['deriveKey']);
  const kek = await subtle().deriveKey({ name: 'PBKDF2', salt: unb64(wrapped.salt), iterations: wrapped.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const pkcs8 = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(wrapped.iv) }, kek, unb64(wrapped.ct));
  return subtle().importKey('pkcs8', pkcs8, { name: algo, namedCurve: 'P-256' }, true, algo === 'ECDSA' ? ['sign'] : ['deriveBits']);
}
export const exportKey = async (k) => subtle().exportKey('jwk', k);
export const importKey = async (jwk, algo = 'ECDH') => subtle().importKey('jwk', jwk, { name: algo, namedCurve: 'P-256' }, true, algo === 'ECDSA' ? ['sign'] : ['deriveBits']);

// admin commands: signed by the admin, checked by every game
const SIG = { name: 'ECDSA', hash: 'SHA-256' };
export async function signText(text, signKey) {
  return b64(await subtle().sign(SIG, signKey, te.encode(text)));
}
let signPub = null;
export async function verifyText(text, sig, publicJwk) {
  if (!signPub) signPub = await subtle().importKey('jwk', { ...publicJwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  try {
    return await subtle().verify(SIG, signPub, unb64(sig), te.encode(text));
  } catch {
    return false;
  }
}
