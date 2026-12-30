// Who the tests sign in as, an Instance's settings, and a stand-in for the Access team's certs endpoint.
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, type JWK } from "jose";

export const AUD = "test-aud-0123456789abcdef";
export const AUTHOR = "author@example.com";
export const VIEWER = "viewer@example.com";
export const STORAGE_LIMIT = 64 * 1024 * 1024;
/** The test Instances' ticket key (a Worker secret in a real Instance). Tests seal their own tickets with it. */
export const TICKET_KEY = randomBytes(32).toString("base64url");

export const settings = (teamUrl: string, over: Record<string, string> = {}): Record<string, string> => ({
  ACCESS_TEAM_URL: teamUrl,
  ACCESS_AUD: AUD,
  ACCESS_GUEST_AUD: "htmlgate-test-guests",
  AUTHOR_EMAIL: AUTHOR,
  ALLOWLIST: `${AUTHOR}, ${VIEWER.toUpperCase()}`,
  STORAGE_LIMIT_BYTES: String(STORAGE_LIMIT),
  TICKET_KEY,
  ...over,
});

export const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
export const close = (server: Server) => new Promise<void>((r) => {
  server.close(() => r());
  server.closeAllConnections();
});

/** A stand-in for the Access team's certs endpoint, and the private key that signs people in. */
export async function startCerts(): Promise<{ teamUrl: string; priv: JWK; close: () => Promise<void> }> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const pub = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  const server = createServer((req, res) => {
    if (req.url !== "/cdn-cgi/access/certs") return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [pub] }));
  });
  const teamUrl = await listen(server);
  return { teamUrl, priv: { ...(await exportJWK(privateKey)), kid: "test-key", alg: "RS256" }, close: () => close(server) };
}
