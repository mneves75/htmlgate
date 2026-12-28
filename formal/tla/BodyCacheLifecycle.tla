---- MODULE BodyCacheLifecycle ----
EXTENDS Naturals
CONSTANT BugVariant

VARIABLES authorized, live, version, cachedVersion, servedVersion, lastReadAuth
vars == <<authorized, live, version, cachedVersion, servedVersion, lastReadAuth>>

Init ==
  /\ authorized = FALSE
  /\ live = TRUE
  /\ version = 1
  /\ cachedVersion = 0
  /\ servedVersion = 0
  /\ lastReadAuth = FALSE

SetAuth(ok) ==
  /\ authorized' = ok
  /\ UNCHANGED <<live, version, cachedVersion, servedVersion, lastReadAuth>>

Serve ==
  IF BugVariant = "cache-before-auth" /\ cachedVersion > 0 THEN
    /\ servedVersion' = cachedVersion
    /\ lastReadAuth' = authorized
    /\ UNCHANGED <<authorized, live, version, cachedVersion>>
  ELSE IF authorized /\ live THEN
    /\ cachedVersion' = IF cachedVersion = version THEN cachedVersion ELSE version
    /\ servedVersion' = version
    /\ lastReadAuth' = TRUE
    /\ UNCHANGED <<authorized, live, version>>
  ELSE
    UNCHANGED vars

Update ==
  /\ live /\ version < 3
  /\ version' = version + 1
  /\ cachedVersion' = 0
  /\ servedVersion' = 0
  /\ UNCHANGED <<authorized, live, lastReadAuth>>

Erase ==
  /\ live' = FALSE
  /\ authorized' = FALSE
  /\ cachedVersion' = IF BugVariant = "serve-stale-after-erase" THEN cachedVersion ELSE 0
  /\ servedVersion' = IF BugVariant = "serve-stale-after-erase" /\ cachedVersion > 0 THEN cachedVersion ELSE 0
  /\ UNCHANGED <<version, lastReadAuth>>

Revoke ==
  /\ authorized' = FALSE
  /\ servedVersion' = IF BugVariant = "serve-after-revoke" /\ cachedVersion > 0 THEN cachedVersion ELSE 0
  /\ lastReadAuth' = IF BugVariant = "serve-after-revoke" /\ cachedVersion > 0 THEN FALSE ELSE lastReadAuth
  /\ UNCHANGED <<live, version, cachedVersion>>

Next ==
  \/ \E ok \in BOOLEAN : SetAuth(ok)
  \/ Serve
  \/ Update
  \/ Erase
  \/ Revoke

NeverServesUnauthorized == servedVersion = 0 \/ lastReadAuth
NeverServesStaleOrErased == servedVersion = 0 \/ (live /\ servedVersion = version)

Spec == Init /\ [][Next]_vars
====
