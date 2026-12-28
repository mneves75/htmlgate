---- MODULE ShareSettingsClient ----
EXTENDS Naturals
CONSTANT BugVariant

VARIABLES phase, hasPrivateData, errorKind, lastAction
vars == <<phase, hasPrivateData, errorKind, lastAction>>

Init ==
  /\ phase = "idle"
  /\ hasPrivateData = TRUE
  /\ errorKind = "none"
  /\ lastAction = "none"

StartSave ==
  /\ phase \in {"idle", "error"}
  /\ phase' = "saving"
  /\ UNCHANGED <<hasPrivateData, errorKind, lastAction>>

StartReload ==
  /\ phase \in {"idle", "error"}
  /\ phase' = "reloading"
  /\ UNCHANGED <<hasPrivateData, errorKind, lastAction>>

SettleSave(outcome) ==
  /\ phase = "saving"
  /\ IF outcome = "ok" THEN
       /\ phase' = "idle"
       /\ errorKind' = "none"
       /\ lastAction' = "none"
       /\ UNCHANGED hasPrivateData
     ELSE IF outcome = "session_expired" THEN
       /\ lastAction' = "save_401"
       /\ IF BugVariant = "keep-emails-on-401" THEN
            /\ phase' = "error"
            /\ errorKind' = "session_expired"
            /\ UNCHANGED hasPrivateData
          ELSE
            /\ phase' = "expired"
            /\ hasPrivateData' = FALSE
            /\ errorKind' = "session_expired"
     ELSE
       /\ phase' = "error"
       /\ errorKind' = IF outcome = "stale" THEN "stale_sign_in" ELSE "generic"
       /\ lastAction' = "none"
       /\ UNCHANGED hasPrivateData

SettleReload(outcome) ==
  /\ phase = "reloading"
  /\ IF outcome = "ok" THEN
       /\ phase' = "idle"
       /\ errorKind' = "none"
       /\ lastAction' = "none"
       /\ UNCHANGED hasPrivateData
     ELSE IF outcome = "session_expired" THEN
       /\ lastAction' = "reload_401"
       /\ IF BugVariant = "swallow-reload-401" THEN
            /\ phase' = "error"
            /\ errorKind' = "generic"
            /\ UNCHANGED hasPrivateData
          ELSE
            /\ phase' = "expired"
            /\ hasPrivateData' = FALSE
            /\ errorKind' = "session_expired"
     ELSE IF outcome = "stale" THEN
       /\ lastAction' = "reload_stale"
       /\ phase' = "error"
       /\ errorKind' = IF BugVariant = "swallow-reload-stale" THEN "generic" ELSE "stale_sign_in"
       /\ UNCHANGED hasPrivateData
     ELSE
       /\ phase' = "error"
       /\ errorKind' = "generic"
       /\ lastAction' = "none"
       /\ UNCHANGED hasPrivateData

Next ==
  \/ StartSave
  \/ StartReload
  \/ \E o \in {"ok", "session_expired", "stale", "conflict"} : SettleSave(o)
  \/ \E o \in {"ok", "session_expired", "stale", "error"} : SettleReload(o)

ExpiredHidesPrivateData == phase = "expired" => ~hasPrivateData
Save401ExpiresSession == lastAction = "save_401" => phase = "expired" /\ ~hasPrivateData
Reload401ExpiresSession == lastAction = "reload_401" => phase = "expired" /\ ~hasPrivateData
ReloadStaleDistinguished == lastAction = "reload_stale" => errorKind = "stale_sign_in"

Spec == Init /\ [][Next]_vars
====
