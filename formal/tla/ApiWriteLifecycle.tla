---- MODULE ApiWriteLifecycle ----
EXTENDS Naturals

\* Explicit state machine for htmlgate's API write lifecycle (src/api.ts handleApi
\* + src/state-machines.ts ApiWriteLifecycle):
\* Tracks write-limit gating, route execution with mandatory finally emptyTrash(),
\* concurrent token revocation, and mandatory fail-closed post-write token recheck
\* for every outcome other than ok_2xx and 401.

CONSTANTS
  BugVariant

VARIABLES
  phase,                 \* "authenticated" | "check_write_limit" | "execute_route" | "post_write_token_recheck" | "completed"
  tokenLive,             \* BOOLEAN
  revokedDuringAttempt,  \* BOOLEAN (became revoked before/during write without ok_2xx commit)
  routeRan,              \* BOOLEAN
  emptyTrashScheduled,   \* BOOLEAN
  pendingOutcome,        \* "none" | "ok_2xx" | "401" | "400" | "404" | "413" | "429" | "503_misconfigured" | "507" | "unexpected_error"
  finalOutcome,          \* "pending" | "ok_2xx" | "401" | "400" | "404" | "413" | "429" | "503" | "507" | "rethrow"
  recheckHitDbError      \* BOOLEAN

vars == <<phase, tokenLive, revokedDuringAttempt, routeRan, emptyTrashScheduled,
          pendingOutcome, finalOutcome, recheckHitDbError>>

Init ==
  /\ phase = "authenticated"
  /\ tokenLive = TRUE
  /\ revokedDuringAttempt = FALSE
  /\ routeRan = FALSE
  /\ emptyTrashScheduled = FALSE
  /\ pendingOutcome = "none"
  /\ finalOutcome = "pending"
  /\ recheckHitDbError = FALSE

RevokeToken ==
  /\ tokenLive
  /\ phase /= "completed"
  /\ tokenLive' = FALSE
  /\ revokedDuringAttempt' = (revokedDuringAttempt \/ pendingOutcome /= "ok_2xx")
  /\ UNCHANGED <<phase, routeRan, emptyTrashScheduled, pendingOutcome, finalOutcome, recheckHitDbError>>

BeginWrite ==
  /\ phase = "authenticated"
  /\ phase' = "check_write_limit"
  /\ UNCHANGED <<tokenLive, revokedDuringAttempt, routeRan, emptyTrashScheduled,
                 pendingOutcome, finalOutcome, recheckHitDbError>>

CheckWriteLimit(res) ==
  /\ phase = "check_write_limit"
  /\ res \in {"allowed", "missing_binding", "rate_limited", "limit_threw"}
  /\ IF res = "allowed" THEN
       /\ phase' = "execute_route"
       /\ UNCHANGED <<pendingOutcome, finalOutcome>>
     ELSE IF res = "missing_binding" THEN
       /\ phase' = "post_write_token_recheck"
       /\ pendingOutcome' = "503_misconfigured"
       /\ UNCHANGED finalOutcome
     ELSE IF res = "rate_limited" THEN
       /\ IF BugVariant = "skip-recheck-on-429" THEN
            /\ phase' = "completed"
            /\ pendingOutcome' = "429"
            /\ finalOutcome' = "429"
          ELSE
            /\ phase' = "post_write_token_recheck"
            /\ pendingOutcome' = "429"
            /\ UNCHANGED finalOutcome
     ELSE
       /\ IF BugVariant = "skip-recheck-on-throw" THEN
            /\ phase' = "completed"
            /\ pendingOutcome' = "unexpected_error"
            /\ finalOutcome' = "rethrow"
          ELSE
            /\ phase' = "post_write_token_recheck"
            /\ pendingOutcome' = "unexpected_error"
            /\ UNCHANGED finalOutcome
  /\ UNCHANGED <<tokenLive, revokedDuringAttempt, routeRan, emptyTrashScheduled, recheckHitDbError>>

ResolvedFailureOf(p) ==
  IF p = "503_misconfigured" THEN "503"
  ELSE IF p = "unexpected_error" THEN "rethrow"
  ELSE p

ExecuteRoute(outcome) ==
  /\ phase = "execute_route"
  /\ outcome \in {"ok_2xx", "401", "400", "404", "413", "507", "unexpected_error"}
  \* Mutating SQL writes check LIVE_TOKEN at commit, so ok_2xx can only commit while tokenLive.
  /\ (outcome /= "ok_2xx" \/ tokenLive)
  /\ routeRan' = TRUE
  /\ emptyTrashScheduled' = IF BugVariant = "skip-empty-trash-on-throw" /\ outcome = "unexpected_error" THEN FALSE ELSE TRUE
  /\ pendingOutcome' = outcome
  /\ IF outcome \in {"ok_2xx", "401"} THEN
       /\ IF BugVariant = "recheck-on-exempt-response" THEN
            /\ phase' = "post_write_token_recheck"
            /\ UNCHANGED finalOutcome
          ELSE
            /\ phase' = "completed"
            /\ finalOutcome' = outcome
     ELSE IF (BugVariant = "recheck-skipped-on-404" /\ outcome = "404") THEN
       /\ phase' = "completed"
       /\ finalOutcome' = "404"
     ELSE IF (BugVariant = "skip-recheck-on-throw" /\ outcome = "unexpected_error") THEN
       /\ phase' = "completed"
       /\ finalOutcome' = "rethrow"
     ELSE
       /\ phase' = "post_write_token_recheck"
       /\ UNCHANGED finalOutcome
  /\ UNCHANGED <<tokenLive, revokedDuringAttempt, recheckHitDbError>>

PostWriteTokenRecheck(dbOk) ==
  /\ phase = "post_write_token_recheck"
  /\ dbOk \in {TRUE, FALSE}
  /\ phase' = "completed"
  /\ IF ~dbOk THEN
       /\ recheckHitDbError' = TRUE
       /\ IF BugVariant = "fail-open-on-recheck-error" THEN
            finalOutcome' = ResolvedFailureOf(pendingOutcome)
          ELSE
            finalOutcome' = "503"
     ELSE
       /\ recheckHitDbError' = FALSE
       /\ finalOutcome' = IF ~tokenLive THEN "401" ELSE ResolvedFailureOf(pendingOutcome)
  /\ UNCHANGED <<tokenLive, revokedDuringAttempt, routeRan, emptyTrashScheduled, pendingOutcome>>

Next ==
  \/ RevokeToken
  \/ BeginWrite
  \/ \E r \in {"allowed", "missing_binding", "rate_limited", "limit_threw"} : CheckWriteLimit(r)
  \/ \E o \in {"ok_2xx", "401", "400", "404", "413", "507", "unexpected_error"} : ExecuteRoute(o)
  \/ \E ok \in {TRUE, FALSE} : PostWriteTokenRecheck(ok)

Spec == Init /\ [][Next]_vars

RevokedTokenNeverLearnsFailureCause ==
  (phase = "completed" /\ revokedDuringAttempt /\ pendingOutcome /= "ok_2xx") =>
    finalOutcome \in {"401", "503"}

RecheckFailureAlwaysFailsClosed503 ==
  (phase = "completed" /\ recheckHitDbError) => finalOutcome = "503"

EmptyTrashAlwaysScheduledWhenRouteRan ==
  routeRan => emptyTrashScheduled

ExemptRouteResponseCompletesImmediately ==
  (routeRan /\ pendingOutcome \in {"ok_2xx", "401"}) =>
    (phase = "completed" /\ finalOutcome = pendingOutcome)

====
