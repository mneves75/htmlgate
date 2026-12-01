---- MODULE ZipInflateAbort ----
EXTENDS Naturals

\* Explicit state machine for bounded concurrent zip inflate verification and
\* abort propagation (src/zip.ts verifyBytes + src/state-machines.ts ZipInflateBatch):
\* Tracks 2 concurrent inflate workers, reader lock lifecycle (idle/reading/cancelled/released),
\* batch phase (running/aborted), oversize/corrupt/CRC failures, and Promise.allSettled barrier.

CONSTANTS
  BugVariant  \* "none" | "no-sibling-cancel" | "forget-release-lock" | "swallow-error-on-abort"

VARIABLES
  batchPhase,            \* "running" | "aborted"
  workerPhase,           \* [1..2 -> "init" | "acquired" | "reading" | "done_ok" | "done_err" | "done_aborted"]
  readerState,           \* [1..2 -> "idle" | "reading" | "cancelled" | "released"]
  workerErr,             \* [1..2 -> "none" | "oversize" | "corrupt" | "crc"]
  completedOkAfterAbort, \* BOOLEAN
  settled,               \* BOOLEAN
  batchOutcome           \* "pending" | "resolved" | "rejected"

vars == <<batchPhase, workerPhase, readerState, workerErr,
          completedOkAfterAbort, settled, batchOutcome>>

Workers == {1, 2}

Init ==
  /\ batchPhase = "running"
  /\ workerPhase = [w \in Workers |-> "init"]
  /\ readerState = [w \in Workers |-> "idle"]
  /\ workerErr = [w \in Workers |-> "none"]
  /\ completedOkAfterAbort = FALSE
  /\ settled = FALSE
  /\ batchOutcome = "pending"

CancelActiveReaders(rs, self) ==
  IF BugVariant = "no-sibling-cancel" THEN rs
  ELSE [w \in Workers |-> IF w /= self /\ rs[w] = "reading" THEN "cancelled" ELSE rs[w]]

SkipIfAlreadyAborted(w) ==
  /\ ~settled
  /\ workerPhase[w] = "init"
  /\ batchPhase = "aborted"
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "done_aborted"]
  /\ UNCHANGED <<batchPhase, readerState, workerErr, completedOkAfterAbort, settled, batchOutcome>>

AcquireReader(w) ==
  /\ ~settled
  /\ workerPhase[w] = "init"
  /\ batchPhase = "running"
  /\ (w = 1 \/ workerPhase[1] /= "init")
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "acquired"]
  /\ readerState' = [readerState EXCEPT ![w] = "reading"]
  /\ UNCHANGED <<batchPhase, workerErr, completedOkAfterAbort, settled, batchOutcome>>

StartReading(w) ==
  /\ ~settled
  /\ workerPhase[w] = "acquired"
  /\ readerState[w] = "reading"
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "reading"]
  /\ UNCHANGED <<batchPhase, readerState, workerErr, completedOkAfterAbort, settled, batchOutcome>>

ObserveCancel(w) ==
  /\ ~settled
  /\ workerPhase[w] \in {"acquired", "reading"}
  /\ readerState[w] = "cancelled"
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "done_aborted"]
  /\ readerState' = IF BugVariant = "forget-release-lock" THEN readerState ELSE [readerState EXCEPT ![w] = "released"]
  /\ UNCHANGED <<batchPhase, workerErr, completedOkAfterAbort, settled, batchOutcome>>

FinishOk(w) ==
  /\ ~settled
  /\ workerPhase[w] \in {"acquired", "reading"}
  /\ readerState[w] = "reading"
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "done_ok"]
  /\ readerState' = [readerState EXCEPT ![w] = "released"]
  /\ completedOkAfterAbort' = (completedOkAfterAbort \/ batchPhase = "aborted")
  /\ UNCHANGED <<batchPhase, workerErr, settled, batchOutcome>>

HitError(w, kind) ==
  /\ ~settled
  /\ workerPhase[w] \in {"acquired", "reading"}
  /\ readerState[w] = "reading"
  /\ kind \in {"oversize", "corrupt", "crc"}
  /\ batchPhase' = "aborted"
  /\ workerErr' = [workerErr EXCEPT ![w] = kind]
  /\ LET nextPhase == IF BugVariant = "swallow-error-on-abort" THEN "done_aborted" ELSE "done_err"
         releasedSelf == [readerState EXCEPT ![w] = IF BugVariant = "forget-release-lock" THEN "cancelled" ELSE "released"]
     IN
     /\ workerPhase' = [workerPhase EXCEPT ![w] = nextPhase]
     /\ readerState' = CancelActiveReaders(releasedSelf, w)
  /\ UNCHANGED <<completedOkAfterAbort, settled, batchOutcome>>

SettleBatch ==
  /\ ~settled
  /\ \A w \in Workers : workerPhase[w] \in {"done_ok", "done_err", "done_aborted"}
  /\ settled' = TRUE
  /\ batchOutcome' = IF \E w \in Workers : workerPhase[w] = "done_err" THEN "rejected" ELSE "resolved"
  /\ UNCHANGED <<batchPhase, workerPhase, readerState, workerErr, completedOkAfterAbort>>

Next ==
  \/ \E w \in Workers : SkipIfAlreadyAborted(w)
  \/ \E w \in Workers : AcquireReader(w)
  \/ \E w \in Workers : StartReading(w)
  \/ \E w \in Workers : ObserveCancel(w)
  \/ \E w \in Workers : FinishOk(w)
  \/ \E w \in Workers : \E k \in {"oversize", "corrupt", "crc"} : HitError(w, k)
  \/ SettleBatch

Spec == Init /\ [][Next]_vars

NoLeakedReaderLock ==
  settled => \A w \in Workers : readerState[w] \in {"idle", "released"}

AbortCancelsAllActiveSiblings ==
  (batchPhase = "aborted" => \A w \in Workers : readerState[w] /= "reading") /\ ~completedOkAfterAbort

ErrorAlwaysPropagates ==
  (settled /\ \E w \in Workers : workerErr[w] /= "none") => batchOutcome = "rejected"

====
