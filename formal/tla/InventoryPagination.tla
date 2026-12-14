---- MODULE InventoryPagination ----
CONSTANT BugVariant
VARIABLES phase, cursors, terminalSeen, reusedCursor

vars == <<phase, cursors, terminalSeen, reusedCursor>>

Init ==
  /\ phase = "reading"
  /\ cursors = {}
  /\ terminalSeen = FALSE
  /\ reusedCursor = FALSE

Continue(cursor) ==
  /\ phase = "reading"
  /\ IF cursor \in cursors /\ BugVariant /= "follow-repeated-cursor"
       THEN /\ phase' = "rejected"
            /\ UNCHANGED <<cursors, reusedCursor>>
       ELSE /\ UNCHANGED phase
            /\ cursors' = cursors \cup {cursor}
            /\ reusedCursor' = (reusedCursor \/ cursor \in cursors)
  /\ UNCHANGED terminalSeen

RejectIncomplete ==
  /\ phase = "reading"
  /\ phase' = IF BugVariant = "finish-incomplete-page" THEN "complete" ELSE "rejected"
  /\ UNCHANGED <<cursors, terminalSeen, reusedCursor>>

Finish ==
  /\ phase = "reading"
  /\ phase' = "complete"
  /\ terminalSeen' = TRUE
  /\ UNCHANGED <<cursors, reusedCursor>>

Next ==
  \/ \E cursor \in {"a", "b"} : Continue(cursor)
  \/ RejectIncomplete
  \/ Finish

Spec == Init /\ [][Next]_vars

ReportRequiresTerminalPage == (phase = "complete") => terminalSeen
EachContinuationIsFresh == ~reusedCursor

====
