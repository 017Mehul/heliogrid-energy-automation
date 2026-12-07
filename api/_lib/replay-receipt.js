import { createHmac, timingSafeEqual } from "node:crypto";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lifetime=15*60;
const sign=(id,expires,secret) => createHmac("sha256",secret).update(`heliogrid-replay-v1:${id}:${expires}`).digest("hex");
export function receiptFor(id, secret, now=Date.now()) {
  if(typeof secret!=="string"||secret.length<32||typeof id!=="string"||!uuid.test(id))return null;
  const expires=Math.floor(now/1000)+lifetime;
  return `${expires}.${sign(id,expires,secret)}`;
}
export function isReceiptValid(id, token, secret, now=Date.now()) {
  if(typeof secret!=="string"||secret.length<32||typeof id!=="string"||!uuid.test(id)||
      typeof token!=="string"||!/^\d{10}\.[a-f0-9]{64}$/.test(token))return false;
  const [expiry,signature]=token.split(".");
  const expires=Number(expiry), second=Math.floor(now/1000);
  if(expires<=second||expires>second+lifetime)return false;
  return timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(sign(id,expires,secret),"hex"));
}
