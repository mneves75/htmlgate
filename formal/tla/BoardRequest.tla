---- MODULE BoardRequest ----
EXTENDS Naturals
CONSTANT BugVariant

\* Request numbers distinguish successive visits to the same filter.
\* A canceled transport may still settle. Only the current request can commit.
VARIABLES current, outstanding, phase, retried, shown, lastGood
vars == <<current, outstanding, phase, retried, shown, lastGood>>

Init ==
  /\ current = 0
  /\ outstanding = {}
  /\ phase = "ready"
  /\ retried = FALSE
  /\ shown = 0
  /\ lastGood = 0

Choose(cached) ==
  /\ current < 3
  /\ current' = current + 1
  /\ retried' = FALSE
  /\ IF cached THEN
       /\ phase' = "ready"
       /\ shown' = current + 1
       /\ lastGood' = current + 1
       /\ UNCHANGED outstanding
     ELSE
       /\ phase' = "loading"
       /\ outstanding' = outstanding \cup {current + 1}
       /\ UNCHANGED <<shown, lastGood>>

Settle(id, ok) ==
  /\ UNCHANGED current
  /\ IF id /= current THEN
       /\ outstanding' = outstanding \ {id}
       /\ shown' = IF ok /\ BugVariant = "late-success" THEN id ELSE shown
       /\ phase' = IF ~ok /\ current \in outstanding /\ BugVariant = "late-error" THEN "error" ELSE phase
       /\ UNCHANGED <<lastGood, retried>>
     ELSE IF ok THEN
       /\ outstanding' = outstanding \ {id}
       /\ phase' = "ready"
       /\ shown' = id
       /\ lastGood' = id
       /\ UNCHANGED retried
     ELSE IF ~retried THEN
       /\ retried' = TRUE
       /\ UNCHANGED <<outstanding, phase, shown, lastGood>>
     ELSE
       /\ outstanding' = outstanding \ {id}
       /\ phase' = "error"
       /\ shown' = IF BugVariant = "discard-on-failure" THEN 0 ELSE shown
       /\ UNCHANGED <<lastGood, retried>>

Next ==
  \/ \E cached \in BOOLEAN : Choose(cached)
  \/ \E id \in outstanding, ok \in BOOLEAN : Settle(id, ok)

LoadingTracksLatest == (phase = "loading") <=> (current \in outstanding)
ReadyForCurrent == phase = "ready" => lastGood = current
KeepLastSuccess == shown = lastGood
FailureAfterRetry == phase = "error" => retried /\ lastGood < current

Spec == Init /\ [][Next]_vars
====
