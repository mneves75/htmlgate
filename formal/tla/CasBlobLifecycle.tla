---- MODULE CasBlobLifecycle ----
EXTENDS Naturals

CONSTANT BugVariant
VARIABLES now, b1State, b1Ref, b1R2, b1Due, b1Owner, b1TrashPending,
          b2InFlight, b2Dropped,
          s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak

States == {"absent", "reserved", "live", "deleted"}
Owners == {"none", "otherToken", "thisToken"}

vars == <<now, b1State, b1Ref, b1R2, b1Due, b1Owner, b1TrashPending,
          b2InFlight, b2Dropped,
          s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

Init ==
  /\ now = 1
  /\ b1State = "absent"
  /\ b1Ref = 0
  /\ b1R2 = FALSE
  /\ b1Due = 0
  /\ b1Owner = "none"
  /\ b1TrashPending = FALSE
  /\ b2InFlight = FALSE
  /\ b2Dropped = FALSE
  /\ s1Ref = 0
  /\ s1Public \in BOOLEAN
  /\ s2Ref = 0
  /\ cloneWasPublic = FALSE
  /\ oracleLeak = FALSE

AdvanceClock ==
  /\ now < 4
  /\ now' = now + 1
  /\ UNCHANGED <<b1State, b1Ref, b1R2, b1Due, b1Owner, b1TrashPending,
                 b2InFlight, b2Dropped,
                 s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

StartInFlightB2 ==
  /\ ~b2InFlight
  /\ b2InFlight' = TRUE
  /\ UNCHANGED <<now, b1State, b1Ref, b1R2, b1Due, b1Owner, b1TrashPending,
                 b2Dropped,
                 s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

ReserveB1 ==
  /\ b1State \in {"absent", "deleted"}
  /\ ~b1TrashPending
  /\ b1State' = "reserved"
  /\ b1Ref' = 0
  /\ b1R2' = TRUE
  /\ b1Due' = 2
  /\ b1Owner' = "otherToken"
  /\ UNCHANGED <<now, b1TrashPending, b2InFlight, b2Dropped, s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

CommitS1 ==
  /\ s1Ref = 0
  /\ b1State \in {"reserved", "live"}
  /\ b1R2
  /\ (b1State = "live" \/ b1Due > now \/ BugVariant = "claim-expired-blob")
  /\ s1Ref' = 1
  /\ b1State' = "live"
  /\ b1Ref' = b1Ref + 1
  /\ b1Due' = 0
  /\ UNCHANGED <<now, b1R2, b1Owner, b1TrashPending, b2InFlight, b2Dropped, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

CloneS1ToS2 ==
  /\ s1Ref = 1
  /\ s2Ref = 0
  /\ b1State = "live"
  /\ s2Ref' = 1
  /\ b1Ref' = b1Ref + 1
  /\ cloneWasPublic' = (IF BugVariant = "clone-inherits-public" THEN (cloneWasPublic \/ s1Public) ELSE cloneWasPublic)
  /\ UNCHANGED <<now, b1State, b1R2, b1Due, b1Owner, b1TrashPending, b2InFlight, b2Dropped, s1Ref, s1Public, oracleLeak>>

EraseS1 ==
  /\ s1Ref = 1
  /\ s1Ref' = 0
  /\ b1Ref' = b1Ref - 1
  /\ IF b1Ref - 1 = 0
     THEN /\ b1State' = "reserved"
          /\ b1Due' = now
     ELSE /\ b1State' = b1State
          /\ b1Due' = b1Due
  /\ IF b2InFlight /\ BugVariant = "decrement-deletes-inflight-lease"
     THEN /\ b2InFlight' = FALSE
          /\ b2Dropped' = TRUE
     ELSE /\ UNCHANGED <<b2InFlight, b2Dropped>>
  /\ UNCHANGED <<now, b1R2, b1Owner, b1TrashPending, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

EraseS2 ==
  /\ s2Ref = 1
  /\ s2Ref' = 0
  /\ b1Ref' = b1Ref - 1
  /\ IF b1Ref - 1 = 0
     THEN /\ b1State' = "reserved"
          /\ b1Due' = now
     ELSE /\ b1State' = b1State
          /\ b1Due' = b1Due
  /\ UNCHANGED <<now, b1R2, b1Owner, b1TrashPending, b2InFlight, b2Dropped, s1Ref, s1Public, cloneWasPublic, oracleLeak>>

SelectTrashB1 ==
  /\ b1R2
  /\ ~b1TrashPending
  /\ (b1State = "reserved" \/ (b1State = "live" /\ BugVariant = "delete-live-ref-blob"))
  /\ (b1Due <= now \/ BugVariant = "delete-live-ref-blob")
  /\ b1TrashPending' = TRUE
  /\ UNCHANGED <<now, b1State, b1Ref, b1R2, b1Due, b1Owner, b2InFlight, b2Dropped, s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

EmptyTrashFinishB1 ==
  /\ b1TrashPending
  /\ b1TrashPending' = FALSE
  /\ b1R2' = FALSE
  /\ b1State' = IF b1State = "live" THEN "live" ELSE "deleted"
  /\ b1Due' = 0
  /\ UNCHANGED <<now, b1Ref, b1Owner, b2InFlight, b2Dropped, s1Ref, s1Public, s2Ref, cloneWasPublic, oracleLeak>>

PublisherCheckB1 ==
  /\ b1State \in {"reserved", "live"}
  /\ oracleLeak' = (IF b1Owner # "thisToken" /\ BugVariant = "cross-scope-blob-oracle" THEN TRUE ELSE oracleLeak)
  /\ UNCHANGED <<now, b1State, b1Ref, b1R2, b1Due, b1Owner, b1TrashPending, b2InFlight, b2Dropped, s1Ref, s1Public, s2Ref, cloneWasPublic>>

Next ==
  \/ AdvanceClock
  \/ StartInFlightB2
  \/ ReserveB1
  \/ CommitS1
  \/ CloneS1ToS2
  \/ EraseS1
  \/ EraseS2
  \/ SelectTrashB1
  \/ EmptyTrashFinishB1
  \/ PublisherCheckB1

NoDanglingCasBlob ==
  (s1Ref > 0 \/ s2Ref > 0) => (b1State = "live" /\ b1Ref = s1Ref + s2Ref /\ b1R2)

NoLeakedUnreferencedBlob ==
  (b1State = "live") => b1Ref > 0

InFlightLeaseProtectedFromDecrement ==
  ~b2Dropped

NoCrossScopeBlobOracle ==
  ~oracleLeak

CloneAlwaysPrivateOrGated ==
  ~cloneWasPublic

Spec == Init /\ [][Next]_vars
====
