import { decideBodyCacheRead } from "../../src/state-machines.ts";

let authorized = false;
let live = true;
let version = 1;
let cachedVersion = 0;
let servedVersion = 0;
let lastReadAuth = false;

export function requestAuth(ok: boolean) {
  authorized = ok;
}

export function serveFromCache() {
  const decision = decideBodyCacheRead(authorized, live, cachedVersion, version);
  if (decision === "deny") return;
  if (decision === "hit") {
    servedVersion = cachedVersion;
    lastReadAuth = authorized;
    return;
  }
  cachedVersion = version;
  servedVersion = version;
  lastReadAuth = authorized;
}

export function updateShare() {
  if (!live || version >= 3) return;
  version += 1;
  cachedVersion = 0;
  servedVersion = 0;
}

export function eraseShare() {
  live = false;
  authorized = false;
  cachedVersion = 0;
  servedVersion = 0;
}

export function revokeAccess() {
  authorized = false;
  servedVersion = 0;
}

export const neverServesUnauthorized = (): boolean =>
  servedVersion === 0 || lastReadAuth;

export const neverServesStaleOrErased = (): boolean =>
  servedVersion === 0 || (live && servedVersion === version);
