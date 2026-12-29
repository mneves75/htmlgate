---- MODULE BoardRequest ----
EXTENDS Naturals
CONSTANT BugVariant

\* Request numbers distinguish successive visits to the same filter.
\* A canceled transport may still settle. Only the current request can commit.
\* Outcomes: "ok", "err", "auth401".
VARIABLES current, outstanding, phase, retried, seenAuth401, shown, lastGood, cacheCleared
vars == <<current, outstanding, phase, retried, seenAuth401, shown, lastGood, cacheCleared>>

Init ==
  /\ current = 0
  /\ outstanding = {}
  /\ phase = "ready"
  /\ retried = FALSE
  /\ seenAuth401 = FALSE
  /\ shown = 0
  /\ lastGood = 0
  /\ cacheCleared = FALSE

Choose(cached) ==
  /\ phase /= "expired"
  /\ current < 3
  /\ current' = current + 1
  /\ retried' = FALSE
  /\ UNCHANGED <<seenAuth401, cacheCleared>>
  /\ IF cached THEN
       /\ phase' = "ready"
       /\ shown' = current + 1
       /\ lastGood' = current + 1
       /\ UNCHANGED outstanding
     ELSE
       /\ phase' = "loading"
       /\ outstanding' = outstanding \cup {current + 1}
       /\ UNCHANGED <<shown, lastGood>>

Settle(id, outcome) ==
  /\ phase /= "expired"
  /\ UNCHANGED current
  /\ IF id /= current THEN
       /\ outstanding' = outstanding \ {id}
       /\ shown' = IF outcome = "ok" /\ BugVariant = "late-success" THEN id ELSE shown
       /\ phase' = IF outcome = "err" /\ current \in outstanding /\ BugVariant = "late-error" THEN "error" ELSE phase
       /\ UNCHANGED <<lastGood, retried, seenAuth401, cacheCleared>>
     ELSE IF outcome = "ok" THEN
       /\ outstanding' = outstanding \ {id}
       /\ phase' = "ready"
       /\ shown' = id
       /\ lastGood' = id
       /\ UNCHANGED <<retried, seenAuth401, cacheCleared>>
     ELSE IF outcome = "auth401" THEN
       /\ seenAuth401' = TRUE
       /\ IF BugVariant = "retry-on-401" THEN
            /\ retried' = TRUE
            /\ UNCHANGED <<outstanding, phase, shown, lastGood, cacheCleared>>
          ELSE
            /\ outstanding' = outstanding \ {id}
            /\ phase' = "expired"
            /\ shown' = IF BugVariant = "retain-data-on-401" THEN shown ELSE 0
            /\ cacheCleared' = IF BugVariant = "retain-data-on-401" THEN FALSE ELSE TRUE
            /\ retried' = FALSE
            /\ UNCHANGED lastGood
     ELSE IF ~retried THEN
       /\ retried' = TRUE
       /\ UNCHANGED <<outstanding, phase, seenAuth401, shown, lastGood, cacheCleared>>
     ELSE
       /\ outstanding' = outstanding \ {id}
       /\ phase' = "error"
       /\ shown' = IF BugVariant = "discard-on-failure" THEN 0 ELSE shown
       /\ UNCHANGED <<lastGood, retried, seenAuth401, cacheCleared>>

Next ==
  \/ \E cached \in BOOLEAN : Choose(cached)
  \/ \E id \in outstanding, outcome \in {"ok", "err", "auth401"} : Settle(id, outcome)

LoadingTracksLatest == (phase = "loading") <=> (current \in outstanding)
ReadyForCurrent == phase = "ready" => lastGood = current
KeepLastSuccess == phase = "expired" \/ shown = lastGood
FailureAfterRetry == phase = "error" => retried /\ lastGood < current
ExpiredClearsAndNoRetry == phase = "expired" => shown = 0 /\ cacheCleared /\ ~retried
Auth401NeverRetries == seenAuth401 => (~retried /\ phase = "expired")

Spec == Init /\ [][Next]_vars
====
