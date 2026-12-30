// Genuine client-side end-to-end encryption using Web Crypto API (ECDH P-256 + AES-256-GCM)
// Private keys are stored strictly in the browser's IndexedDB and never leave the device.

const DB_NAME = 'nova_e2ee_keys';
const STORE_NAME = 'keypairs';

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'userId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function bufToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBuf(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function getOrCreateIdentityKeyPair(userId: number): Promise<{
  publicKeyJwk: string;
  privateKey: CryptoKey;
}> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('End-to-end encryption requires HTTPS or a modern browser.');
  }
  if (typeof indexedDB === 'undefined') {
    throw new Error('Local secure storage is unavailable in this browser mode.');
  }
  const db = await openKeyDb();
  const existing = await new Promise<{ userId: number; publicKeyJwk: string; privateKey: CryptoKey } | undefined>(
    (resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(userId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    },
  );

  if (existing) {
    return { publicKeyJwk: existing.publicKeyJwk, privateKey: existing.privateKey };
  }

  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey'],
  );

  const pubRaw = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const publicKeyJwk = JSON.stringify(pubRaw);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).put({
      userId,
      publicKeyJwk,
      privateKey: keyPair.privateKey,
    });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });

  return { publicKeyJwk, privateKey: keyPair.privateKey };
}

export async function getStoredPrivateKey(userId: number): Promise<CryptoKey | null> {
  try {
    const db = await openKeyDb();
    const rec = await new Promise<{ privateKey: CryptoKey } | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(userId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return rec?.privateKey ?? null;
  } catch {
    return null;
  }
}

async function deriveSharedAesKey(privateKey: CryptoKey, peerPublicKeyJwk: string): Promise<CryptoKey> {
  const peerJwk = JSON.parse(peerPublicKeyJwk) as JsonWebKey;
  const peerPublicKey = await crypto.subtle.importKey(
    'jwk',
    peerJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: peerPublicKey },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptMessageText(
  userId: number,
  peerPublicKeyJwk: string,
  plaintext: string,
): Promise<string> {
  const privateKey = await getStoredPrivateKey(userId);
  if (!privateKey) throw new Error('Local encryption key not initialized.');
  const aesKey = await deriveSharedAesKey(privateKey, peerPublicKeyJwk);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
  return JSON.stringify({
    v: 1,
    alg: 'ECDH-P256+AES-256-GCM',
    iv: bufToBase64(iv.buffer),
    ct: bufToBase64(ciphertext),
  });
}

export async function decryptMessageText(
  userId: number,
  peerPublicKeyJwk: string,
  payload: string,
): Promise<string> {
  try {
    const parsed = JSON.parse(payload) as { v?: number; iv?: string; ct?: string };
    if (!parsed?.iv || !parsed?.ct) return payload;
    const privateKey = await getStoredPrivateKey(userId);
    if (!privateKey) return '[Encrypted — key unavailable on this device]';
    const aesKey = await deriveSharedAesKey(privateKey, peerPublicKeyJwk);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(base64ToBuf(parsed.iv)) },
      aesKey,
      base64ToBuf(parsed.ct),
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return '[Unable to decrypt message]';
  }
}
