import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';

function encryptionKey(keyMaterial: string): Buffer {
  return createHash('sha256')
    .update(`sasu:sso-id-token:v1:${keyMaterial}`, 'utf8')
    .digest();
}

/** 使用独立于 JWT_SECRET 的 key 派生 AES-256-GCM 密钥。 */
export function encryptIdToken(idToken: string, keyMaterial: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(keyMaterial), iv);
  const ciphertext = Buffer.concat([cipher.update(idToken, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(
    '.',
  );
}

export function decryptIdToken(encrypted: string, keyMaterial: string): string {
  const [version, ivPart, tagPart, ciphertextPart] = encrypted.split('.');
  if (version !== VERSION || !ivPart || !tagPart || !ciphertextPart) {
    throw new Error('invalid encrypted id_token');
  }
  const decipher = createDecipheriv(
    ALGORITHM,
    encryptionKey(keyMaterial),
    Buffer.from(ivPart, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
