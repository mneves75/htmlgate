---- MODULE EraseSweepLifecycle ----
EXTENDS Naturals, FiniteSets

\* Explicit state machine for hard-erase R2 sweep durability (src/store.ts
\* eraseShare, eraseBodies, drainEraseSweeps + src/index.ts scheduled):
\* Models live/deleted/erased Shares, erase_sweeps ledger (absent/due/backed_off),
\* unledgered prefix objects, concurrent waitUntil(eraseBodies) and
\* scheduled(drainEraseSweeps) workers, transient R2 failures + 5-min backoff,
\* and an in-flight writer racing eraseShare.

CONSTANTS
  Slugs,      \* {"S1", "S2"}
  BugVariant  \* "none" | "no-erase-sweeps-ledger" | "delete-sweep-before-r2-delete" | "no-backoff-hol-block"

VARIABLES
  shareState,          \* [Slugs -> "live" | "deleted" | "erased"]
  hasVersion,          \* [Slugs -> BOOLEAN]
  sweepState,          \* [Slugs -> "absent" | "due" | "backed_off"]
  r2,                  \* subset of {1, 2, 3, 4} (1=S1 v1, 2=S2 v1, 3=S1 inflight, 4=S1 unledgered orphan)
  trash,               \* subset of {1, 2, 3, 4}
  writerPhase,         \* "idle" | "reserved" | "uploaded" | "done" (single-use key 3 for S1)
  wuPhase,             \* "idle" | "listed" | "deleted_r2"
  wuSlug,              \* Slugs
  wuSnap,              \* subset of {1, 2, 3, 4}
  cronPhase,           \* "idle" | "listed" | "deleted_r2"
  cronSlug,            \* Slugs
  cronSnap,            \* subset of {1, 2, 3, 4}
  erasedSlugs,         \* subset of Slugs
  s1FailedThisCycle    \* BOOLEAN

vars == <<shareState, hasVersion, sweepState, r2, trash, writerPhase,
          wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
          erasedSlugs, s1FailedThisCycle>>

InitVersionKey(s) == IF s = "S1" THEN 1 ELSE 2
SlugKeys(s) == IF s = "S1" THEN {1, 3, 4} ELSE {2}

Init ==
  /\ shareState = [s \in Slugs |-> "live"]
  /\ hasVersion = [s \in Slugs |-> TRUE]
  /\ sweepState = [s \in Slugs |-> "absent"]
  /\ r2 = {1, 2, 4}
  /\ trash = {}
  /\ writerPhase = "idle"
  /\ wuPhase = "idle"
  /\ wuSlug = "S1"
  /\ wuSnap = {}
  /\ cronPhase = "idle"
  /\ cronSlug = "S1"
  /\ cronSnap = {}
  /\ erasedSlugs = {}
  /\ s1FailedThisCycle = FALSE

SoftDelete(s) ==
  /\ shareState[s] = "live"
  /\ shareState' = [shareState EXCEPT ![s] = "deleted"]
  /\ UNCHANGED <<hasVersion, sweepState, r2, trash, writerPhase,
                 wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

\* In-flight writer on S1 (key 3): reserve in trash, upload to R2, attempt commit
WriterReserve ==
  /\ writerPhase = "idle"
  /\ shareState["S1"] /= "erased"
  /\ trash' = trash \cup {3}
  /\ writerPhase' = "reserved"
  /\ UNCHANGED <<shareState, hasVersion, sweepState, r2,
                 wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

WriterUpload ==
  /\ writerPhase = "reserved"
  /\ r2' = r2 \cup {3}
  /\ writerPhase' = "uploaded"
  /\ UNCHANGED <<shareState, hasVersion, sweepState, trash,
                 wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

WriterCommit ==
  /\ writerPhase = "uploaded"
  /\ writerPhase' = "done"
  \* If S1 was erased, commit INSERT WHERE shares exists fails and calls dueNow(3), keeping 3 in trash.
  /\ trash' = IF shareState["S1"] = "erased" THEN (trash \cup {3}) ELSE (trash \ {3})
  /\ UNCHANGED <<shareState, hasVersion, sweepState, r2,
                 wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

\* Author erases Share s: deletes share/version rows, ledgers version keys in trash, inserts erase_sweeps
EraseShare(s) ==
  /\ shareState[s] \in {"live", "deleted"}
  /\ shareState' = [shareState EXCEPT ![s] = "erased"]
  /\ hasVersion' = [hasVersion EXCEPT ![s] = FALSE]
  /\ trash' = trash \cup {InitVersionKey(s)}
  /\ sweepState' =
       IF BugVariant = "no-erase-sweeps-ledger" THEN sweepState
       ELSE [sweepState EXCEPT ![s] = "due"]
  /\ erasedSlugs' = erasedSlugs \cup {s}
  /\ UNCHANGED <<r2, writerPhase, wuPhase, wuSlug, wuSnap,
                 cronPhase, cronSlug, cronSnap, s1FailedThisCycle>>

\* waitUntil(eraseBodies(s)) worker
WuStart(s) ==
  /\ wuPhase = "idle"
  /\ s \in erasedSlugs
  /\ LET listed == r2 \cap SlugKeys(s) IN
     /\ wuPhase' = "listed"
     /\ wuSlug' = s
     /\ wuSnap' = listed
     /\ IF BugVariant = "delete-sweep-before-r2-delete" THEN
          /\ sweepState' = [sweepState EXCEPT ![s] = "absent"]
          /\ UNCHANGED trash
        ELSE
          /\ trash' = trash \cup listed
          /\ UNCHANGED sweepState
  /\ UNCHANGED <<shareState, hasVersion, r2, writerPhase,
                 cronPhase, cronSlug, cronSnap, erasedSlugs, s1FailedThisCycle>>

WuDeleteR2 ==
  /\ wuPhase = "listed"
  /\ r2' = r2 \ wuSnap
  /\ wuPhase' = "deleted_r2"
  /\ UNCHANGED <<shareState, hasVersion, sweepState, trash, writerPhase,
                 wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

WuFinish ==
  /\ wuPhase = "deleted_r2"
  /\ trash' = trash \ wuSnap
  /\ sweepState' = [sweepState EXCEPT ![wuSlug] = "absent"]
  /\ wuPhase' = "idle"
  /\ wuSnap' = {}
  /\ UNCHANGED <<shareState, hasVersion, r2, writerPhase, wuSlug,
                 cronPhase, cronSlug, cronSnap, erasedSlugs, s1FailedThisCycle>>

WuFail ==
  /\ wuPhase = "listed"
  /\ wuPhase' = "idle"
  /\ wuSnap' = {}
  /\ UNCHANGED <<shareState, hasVersion, sweepState, r2, trash, writerPhase,
                 wuSlug, cronPhase, cronSlug, cronSnap, erasedSlugs, s1FailedThisCycle>>

\* scheduled(drainEraseSweeps) worker (processes head-of-line due slug: S1 before S2 if both due)
CronStart(s) ==
  /\ cronPhase = "idle"
  /\ sweepState[s] = "due"
  /\ (s = "S1" \/ sweepState["S1"] /= "due")
  /\ LET listed == r2 \cap SlugKeys(s) IN
     /\ cronPhase' = "listed"
     /\ cronSlug' = s
     /\ cronSnap' = listed
     /\ IF BugVariant = "delete-sweep-before-r2-delete" THEN
          /\ sweepState' = [sweepState EXCEPT ![s] = "absent"]
          /\ UNCHANGED trash
        ELSE
          /\ trash' = trash \cup listed
          /\ UNCHANGED sweepState
  /\ UNCHANGED <<shareState, hasVersion, r2, writerPhase,
                 wuPhase, wuSlug, wuSnap, erasedSlugs, s1FailedThisCycle>>

CronDeleteR2 ==
  /\ cronPhase = "listed"
  /\ r2' = r2 \ cronSnap
  /\ cronPhase' = "deleted_r2"
  /\ UNCHANGED <<shareState, hasVersion, sweepState, trash, writerPhase,
                 wuPhase, wuSlug, wuSnap, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

CronFinish ==
  /\ cronPhase = "deleted_r2"
  /\ trash' = trash \ cronSnap
  /\ sweepState' = [sweepState EXCEPT ![cronSlug] = "absent"]
  /\ cronPhase' = "idle"
  /\ cronSnap' = {}
  /\ UNCHANGED <<shareState, hasVersion, r2, writerPhase, wuPhase, wuSlug, wuSnap,
                 cronSlug, erasedSlugs, s1FailedThisCycle>>

CronFail ==
  /\ cronPhase = "listed"
  /\ cronPhase' = "idle"
  /\ cronSnap' = {}
  /\ IF BugVariant = "no-backoff-hol-block" THEN
       UNCHANGED sweepState
     ELSE
       sweepState' = [sweepState EXCEPT ![cronSlug] = IF sweepState[cronSlug] = "absent" THEN "absent" ELSE "backed_off"]
  /\ s1FailedThisCycle' = (s1FailedThisCycle \/ cronSlug = "S1")
  /\ UNCHANGED <<shareState, hasVersion, r2, trash, writerPhase,
                 wuPhase, wuSlug, wuSnap, cronSlug, erasedSlugs>>

BackoffExpires(s) ==
  /\ sweepState[s] = "backed_off"
  /\ cronPhase = "idle"
  /\ sweepState' = [sweepState EXCEPT ![s] = "due"]
  /\ s1FailedThisCycle' = IF s = "S1" THEN FALSE ELSE s1FailedThisCycle
  /\ UNCHANGED <<shareState, hasVersion, r2, trash, writerPhase,
                 wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap, erasedSlugs>>

\* emptyTrash() cleans any due trash key whose owner is not actively mid-commit with live share
EmptyTrashKey(k) ==
  /\ k \in trash
  /\ ~(k = 3 /\ writerPhase \in {"reserved", "uploaded"} /\ shareState["S1"] /= "erased")
  /\ r2' = r2 \ {k}
  /\ trash' = trash \ {k}
  /\ UNCHANGED <<shareState, hasVersion, sweepState, writerPhase,
                 wuPhase, wuSlug, wuSnap, cronPhase, cronSlug, cronSnap,
                 erasedSlugs, s1FailedThisCycle>>

Next ==
  \/ \E s \in Slugs : SoftDelete(s)
  \/ WriterReserve
  \/ WriterUpload
  \/ WriterCommit
  \/ \E s \in Slugs : EraseShare(s)
  \/ \E s \in Slugs : WuStart(s)
  \/ WuDeleteR2
  \/ WuFinish
  \/ WuFail
  \/ \E s \in Slugs : CronStart(s)
  \/ CronDeleteR2
  \/ CronFinish
  \/ CronFail
  \/ \E s \in Slugs : BackoffExpires(s)
  \/ \E k \in {1, 2, 3, 4} : EmptyTrashKey(k)

Spec == Init /\ [][Next]_vars

NoSilentOrphanAfterSweepClears ==
  \A s \in erasedSlugs :
    (sweepState[s] = "absent" /\ (trash \cap SlugKeys(s) = {}) /\ (s /= "S1" \/ writerPhase \in {"idle", "done"})) =>
      (r2 \cap SlugKeys(s) = {})

NoHeadOfLineBlocking ==
  (s1FailedThisCycle /\ sweepState["S2"] = "due") => sweepState["S1"] /= "due"

ErasedShareNeverRevivesFromSweep ==
  \A s \in erasedSlugs : shareState[s] = "erased" /\ ~hasVersion[s]

====
