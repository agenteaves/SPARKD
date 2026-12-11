const TREASURY_ADDRESS = "8D3DXWWrxbiHZWTNLJ2msx4MyZWVVCdbPm3oCCJqMB21";
const SOLANA_RPC = Deno.env.get("SOLANA_RPC_URL") || "https://api.mainnet-beta.solana.com";
const CDP_HOST = "api.cdp.coinbase.com";
const CDP_PATH = "/platform/v2/solana/accounts/send/transaction";
const CDP_NETWORK = "solana";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PLACEHOLDER_BLOCKHASH = "SysvarRecentB1ockHashes11111111111111111111";
const te = new TextEncoder();

function cat(...parts: Uint8Array[]) {
  const size = parts.reduce((n, x) => n + x.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
function b64u(x: Uint8Array) {
  let s = "";
  for (const b of x) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function b64d(s: string) {
  const raw = atob(s.replace(/\s+/g, ""));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function hex(x: Uint8Array) { return [...x].map(b => b.toString(16).padStart(2, "0")).join(""); }
function sv(n: number) {
  const out: number[] = [];
  do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n);
  return Uint8Array.from(out);
}
function u32(n: number) { return Uint8Array.of(n & 255, n >>> 8 & 255, n >>> 16 & 255, n >>> 24 & 255); }
function u64(n: number) {
  let x = BigInt(n);
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) { out[i] = Number(x & 255n); x >>= 8n; }
  return out;
}
function b58(s: string) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error("invalid_base58");
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n) { bytes.push(Number(n & 255n)); n >>= 8n; }
  bytes.reverse();
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  return Uint8Array.from([...Array(zeros).fill(0), ...bytes]);
}
function tx(to: string, lamports: number, recentBlockhash: string) {
  const from = b58(TREASURY_ADDRESS);
  const recipient = b58(to);
  const system = b58("11111111111111111111111111111111");
  const blockhash = b58(recentBlockhash);
  if ([from, recipient, system, blockhash].some(x => x.length !== 32)) throw new Error("invalid_solana_key_or_blockhash");
  const data = cat(u32(2), u64(lamports));
  const message = cat(
    Uint8Array.of(1, 0, 1),
    sv(3), from, recipient, system,
    blockhash,
    sv(1),
    Uint8Array.of(2),
    sv(2), Uint8Array.of(0, 1),
    sv(data.length), data,
  );
  const raw = cat(sv(1), new Uint8Array(64), message);
  let s = "";
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s);
}
function sort(v: any): any {
  if (Array.isArray(v)) return v.map(sort);
  if (!v || typeof v !== "object") return v;
  const o: any = {};
  for (const k of Object.keys(v).sort()) o[k] = sort(v[k]);
  return o;
}
async function apiJwt(id: string, sec: string) {
  const decoded = b64d(sec);
  const seed = decoded.length >= 32 ? decoded.slice(0, 32) : decoded;
  if (seed.length !== 32) throw new Error("invalid_cdp_api_key_secret");
  const pk = cat(Uint8Array.from([48,46,2,1,0,48,5,6,3,43,101,112,4,34,4,32]), seed);
  const key = await crypto.subtle.importKey("pkcs8", pk, { name: "Ed25519" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "EdDSA", kid: id, nonce: crypto.randomUUID().replace(/-/g, "") };
  const payload = { iss: "cdp", sub: id, nbf: now, exp: now + 120, uri: `POST ${CDP_HOST}${CDP_PATH}` };
  const input = `${b64u(te.encode(JSON.stringify(header)))}.${b64u(te.encode(JSON.stringify(payload)))}`;
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", key, te.encode(input)));
  return `${input}.${b64u(sig)}`;
}
async function walletJwt(sec: string, body: any) {
  const der = b64d(sec);
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const hash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(JSON.stringify(sort(body))))));
  const header = { alg: "ES256", typ: "JWT" };
  const payload = { iat: now, nbf: now, jti: crypto.randomUUID().replace(/-/g, ""), uris: [`POST ${CDP_HOST}${CDP_PATH}`], reqHash: hash };
  const input = `${b64u(te.encode(JSON.stringify(header)))}.${b64u(te.encode(JSON.stringify(payload)))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(input)));
  return `${input}.${b64u(sig)}`;
}
async function send(id: string, sec: string, ws: string, transaction: string, idem: string) {
  const body = { network: CDP_NETWORK, transaction };
  const [apiAuth, walletAuth] = await Promise.all([apiJwt(id, sec), walletJwt(ws, body)]);
  const r = await fetch(`https://${CDP_HOST}${CDP_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiAuth}`,
      "x-wallet-auth": walletAuth,
      "x-idempotency-key": idem,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`cdp_send_${r.status}:${b?.errorType || "unknown"}:${b?.errorMessage || ""}`);
  const sig = b?.signature || b?.transactionSignature;
  if (!sig) throw new Error("cdp_missing_transaction_signature");
  return sig;
}
async function rpc(method: string, params: unknown[]) {
  const r = await fetch(SOLANA_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const b = await r.json();
  if (!r.ok || b?.error) throw new Error(`solana_rpc:${b?.error?.message || r.status}`);
  return b.result;
}
async function latestBlockhash() {
  const result = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const blockhash = result?.value?.blockhash;
  const lastValidBlockHeight = Number(result?.value?.lastValidBlockHeight || 0);
  if (!blockhash || !lastValidBlockHeight) throw new Error("invalid_latest_blockhash");
  return { blockhash, lastValidBlockHeight };
}
async function blockHeight() { return Number(await rpc("getBlockHeight", [{ commitment: "confirmed" }]) || 0); }
async function bal() { return Number((await rpc("getBalance", [TREASURY_ADDRESS, { commitment: "confirmed" }]))?.value || 0); }
async function state(signature: string) {
  const x = (await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]))?.value?.[0];
  if (!x) return "pending";
  if (x.err) return "failed";
  return x.confirmationStatus === "confirmed" || x.confirmationStatus === "finalized" ? "confirmed" : "pending";
}
async function price() {
  const r = await fetch("https://api.coinbase.com/v2/prices/SOL-USD/spot");
  const b = await r.json();
  const p = Number(b?.data?.amount);
  if (!r.ok || !Number.isFinite(p) || p <= 0) throw new Error("invalid_sol_usd_price");
  return p;
}

export { TREASURY_ADDRESS, bal, b58, b64d, blockHeight, latestBlockhash, price, rpc, send, state, tx };
