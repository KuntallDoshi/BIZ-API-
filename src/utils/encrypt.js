// encrypt.js
const crypto = require("crypto");

const initVectoryKey = "B!ztreezGrp@2023";
const keysize = 256;

function sha1(buffer) {
  return crypto.createHash("sha1").update(buffer).digest();
}

function getPasswordDeriveBytesKey(passPhrase = "") {
  const passwordBytes = Buffer.from(passPhrase, "utf8");

  // Same as C# PasswordDeriveBytes(passPhrase, null)
  let baseValue = sha1(passwordBytes);

  // Important:
  // .NET PasswordDeriveBytes internal legacy behavior effectively hashes 99 times here.
  // This matches your real C# output.
  for (let i = 1; i < 99; i++) {
    baseValue = sha1(baseValue);
  }

  const requiredBytes = keysize / 8;
  const blocks = [];

  let prefix = 0;

  while (Buffer.concat(blocks).length < requiredBytes) {
    let prefixBytes = Buffer.alloc(0);

    if (prefix > 0) {
      prefixBytes = Buffer.from(String(prefix), "ascii");
    }

    const block = sha1(Buffer.concat([prefixBytes, baseValue]));
    blocks.push(block);

    prefix++;
  }

  return Buffer.concat(blocks).subarray(0, requiredBytes);
}

function encryptData(plainText, passPhrase = "") {
  if (!plainText) return "";

  const initVectorBytes = Buffer.from(initVectoryKey, "utf8");
  const plainTextBytes = Buffer.from(plainText, "utf8");
  const keyBytes = getPasswordDeriveBytesKey(passPhrase);

  const cipher = crypto.createCipheriv("aes-256-cbc", keyBytes, initVectorBytes);

  const encrypted = Buffer.concat([
    cipher.update(plainTextBytes),
    cipher.final(),
  ]);

  return encrypted.toString("base64");
}

function decryptData(cipherText, passPhrase = "") {
  if (!cipherText) return "";

  const initVectorBytes = Buffer.from(initVectoryKey, "utf8");
  const cipherTextBytes = Buffer.from(cipherText, "base64");
  const keyBytes = getPasswordDeriveBytesKey(passPhrase);

  const decipher = crypto.createDecipheriv("aes-256-cbc", keyBytes, initVectorBytes);

  const decrypted = Buffer.concat([
    decipher.update(cipherTextBytes),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

module.exports = {
  encryptData,
  decryptData,
};