---- MODULE StoreLifecycle ----
EXTENDS Naturals, FiniteSets

\* Explicit state machine for htmlgate's D1 + R2 storage lifecycle (src/store.ts):
\* Shares (absent/live/deleted/purged), CreateShare, AddVersion, UploadFail,
\* SoftDeleteShare, Versions, R2 objects, trash reservations with (due_at, gen) CAS,
\* concurrent writers, concurrent emptyTrash workers, hourly expiry, erasure, and views.

CONSTANTS
  Slugs,          \* e.g. {"S1", "S2"}
  MaxClock,       \* e.g. 2
  ReservationTtl, \* e.g. 1
  StorageLimit,   \* e.g. 3
  KeepVersions,   \* e.g. 1
  MaxUploads,     \* e.g. 2
  BugVariant      \* "none" or historical bug variant name

VARIABLES
  clock,
  nextBodyId,
  shareState,     \* [slug -> "absent" | "live" | "deleted" | "purged"]
  shareLatest,    \* [slug -> Nat]
  shareExpiry,    \* [slug -> 0..MaxClock+2] (0 = never)
  versions,       \* set of [slug: s, n: Nat, key: Nat]
  trash,          \* set of [key: Nat, dueAt: Nat, gen: Nat]
  views,          \* subset of Slugs having share_views rows
  r2,             \* set of body keys (Nat) present in R2
  writerPhase,    \* [1..2 -> "idle" | "reserved" | "uploaded"]
  writerSlug,     \* [1..2 -> Slugs]
  writerKey,      \* [1..2 -> Nat]
  etPhase,        \* [1..2 -> "idle" | "selected" | "deletedR2"]
  etSnapKey,      \* [1..2 -> Nat]
  etSnapDue,      \* [1..2 -> Nat]
  etSnapGen,      \* [1..2 -> Nat]
  foreignViewsDel \* BOOLEAN

vars == <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
          versions, trash, views, r2, writerPhase, writerSlug, writerKey,
          etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

IsLive(s) ==
  shareState[s] = "live" /\ (shareExpiry[s] = 0 \/ shareExpiry[s] > clock)

TrashKeys == {t.key : t \in trash}
VersionKeys == {v.key : v \in versions}
UsedSlots == Cardinality(versions) + Cardinality(trash)

Init ==
  /\ clock = 0
  /\ nextBodyId = 3
  /\ shareState = [s \in Slugs |-> "live"]
  /\ shareLatest = [s \in Slugs |-> 1]
  /\ shareExpiry = [s \in Slugs |-> 2]
  /\ versions = {[slug |-> "S1", n |-> 1, key |-> 1],
                 [slug |-> "S2", n |-> 1, key |-> 2]}
  /\ trash = {}
  /\ views = Slugs
  /\ r2 = {1, 2}
  /\ writerPhase = [w \in {1, 2} |-> "idle"]
  /\ writerSlug = [w \in {1, 2} |-> "S1"]
  /\ writerKey = [w \in {1, 2} |-> 0]
  /\ etPhase = [e \in {1, 2} |-> "idle"]
  /\ etSnapKey = [e \in {1, 2} |-> 0]
  /\ etSnapDue = [e \in {1, 2} |-> 0]
  /\ etSnapGen = [e \in {1, 2} |-> 0]
  /\ foreignViewsDel = FALSE

ClockTick ==
  /\ clock < MaxClock
  /\ clock' = clock + 1
  /\ UNCHANGED <<nextBodyId, shareState, shareLatest, shareExpiry,
                 versions, trash, views, r2, writerPhase, writerSlug, writerKey,
                 etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Writer Step 1: Reserve room in trash before R2 upload (symmetry-broken on idle writers)
Reserve(w, s) ==
  /\ writerPhase[w] = "idle"
  /\ (w = 1 \/ writerPhase[1] /= "idle")
  /\ nextBodyId <= 2 + MaxUploads
  /\ UsedSlots + 1 <= StorageLimit
  /\ LET k == nextBodyId IN
     /\ nextBodyId' = nextBodyId + 1
     /\ trash' = trash \cup {[key |-> k, dueAt |-> clock + ReservationTtl, gen |-> 1]}
     /\ writerPhase' = [writerPhase EXCEPT ![w] = "reserved"]
     /\ writerSlug' = [writerSlug EXCEPT ![w] = s]
     /\ writerKey' = [writerKey EXCEPT ![w] = k]
     /\ UNCHANGED <<clock, shareState, shareLatest, shareExpiry, versions, views, r2,
                    etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Writer Step 2a: R2.put succeeds
UploadOk(w) ==
  /\ writerPhase[w] = "reserved"
  /\ r2' = r2 \cup {writerKey[w]}
  /\ writerPhase' = [writerPhase EXCEPT ![w] = "uploaded"]
  /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                 versions, trash, views, writerSlug, writerKey,
                 etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Helper: dueNow re-ledgers key with fresh per-key gen (nonce) and monotonic dueAt on conflict
DueNowTrash(curTrash, k, curClock) ==
  LET existing == {t \in curTrash : t.key = k}
      without == curTrash \ existing
      newDue ==
        IF existing = {} THEN curClock
        ELSE LET prev == CHOOSE t \in existing : TRUE IN
             IF prev.dueAt <= curClock THEN
               IF BugVariant = "due-now-same-ms-race" THEN curClock
               ELSE IF prev.dueAt + 1 > curClock THEN prev.dueAt + 1 ELSE curClock
             ELSE curClock
      newGen ==
        IF BugVariant = "due-now-drops-nonce" \/ BugVariant = "due-now-same-ms-race" THEN 1
        ELSE IF existing = {} THEN 2
        ELSE LET prev == CHOOSE t \in existing : TRUE IN prev.gen + 1
  IN without \cup {[key |-> k, dueAt |-> newDue, gen |-> newGen]}

\* Writer Step 2b: R2.put fails -> reservation marked due now for cleanup
UploadFail(w) ==
  /\ writerPhase[w] = "reserved"
  /\ trash' = DueNowTrash(trash, writerKey[w], clock)
  /\ writerPhase' = [writerPhase EXCEPT ![w] = "idle"]
  /\ writerSlug' = [writerSlug EXCEPT ![w] = "S1"]
  /\ writerKey' = [writerKey EXCEPT ![w] = 0]
  /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                 versions, views, r2,
                 etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Writer Step 3: Commit createShare (when absent) or addVersion (when live), else dueNow
CommitWrite(w) ==
  /\ writerPhase[w] = "uploaded"
  /\ LET s == writerSlug[w]
         k == writerKey[w]
         resRows == {t \in trash : t.key = k}
         reserved ==
           IF BugVariant = "claim-expired-reservation" THEN resRows /= {}
           ELSE \E t \in resRows : t.dueAt > clock
     IN
     IF reserved /\ shareState[s] = "absent" THEN
       /\ shareState' = [shareState EXCEPT ![s] = "live"]
       /\ shareLatest' = [shareLatest EXCEPT ![s] = 1]
       /\ shareExpiry' = [shareExpiry EXCEPT ![s] = 0]
       /\ versions' = versions \cup {[slug |-> s, n |-> 1, key |-> k]}
       /\ trash' = trash \ resRows
       /\ writerPhase' = [writerPhase EXCEPT ![w] = "idle"]
       /\ writerSlug' = [writerSlug EXCEPT ![w] = "S1"]
       /\ writerKey' = [writerKey EXCEPT ![w] = 0]
       /\ UNCHANGED <<clock, nextBodyId, views, r2,
                      etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>
     ELSE IF reserved /\ IsLive(s) THEN
       LET nextV == shareLatest[s] + 1
           newVer == [slug |-> s, n |-> nextV, key |-> k]
           pruned == {v \in versions : v.slug = s /\ v.n <= nextV - KeepVersions}
           prunedTrash == {[key |-> v.key, dueAt |-> clock, gen |-> 1] : v \in pruned}
       IN
       /\ versions' = (versions \ pruned) \cup {newVer}
       /\ shareLatest' = IF BugVariant = "add-version-rechecks-live" THEN shareLatest ELSE [shareLatest EXCEPT ![s] = nextV]
       /\ trash' = (trash \ resRows) \cup prunedTrash
       /\ writerPhase' = [writerPhase EXCEPT ![w] = "idle"]
       /\ writerSlug' = [writerSlug EXCEPT ![w] = "S1"]
       /\ writerKey' = [writerKey EXCEPT ![w] = 0]
       /\ UNCHANGED <<clock, nextBodyId, shareState, shareExpiry, views, r2,
                      etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>
     ELSE
       /\ trash' = DueNowTrash(trash, k, clock)
       /\ writerPhase' = [writerPhase EXCEPT ![w] = "idle"]
       /\ writerSlug' = [writerSlug EXCEPT ![w] = "S1"]
       /\ writerKey' = [writerKey EXCEPT ![w] = 0]
       /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                      versions, views, r2,
                      etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* EmptyTrash Step 1: SELECT one due trash row (symmetry-broken on idle workers)
EmptySelect(e) ==
  /\ etPhase[e] = "idle"
  /\ (e = 1 \/ etPhase[1] /= "idle")
  /\ \E t \in trash :
       /\ t.dueAt <= clock
       /\ etPhase' = [etPhase EXCEPT ![e] = "selected"]
       /\ etSnapKey' = [etSnapKey EXCEPT ![e] = t.key]
       /\ etSnapDue' = [etSnapDue EXCEPT ![e] = t.dueAt]
       /\ etSnapGen' = [etSnapGen EXCEPT ![e] = t.gen]
       /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                      versions, trash, views, r2, writerPhase, writerSlug, writerKey, foreignViewsDel>>

\* EmptyTrash Step 2: R2.delete
EmptyDeleteR2(e) ==
  /\ etPhase[e] = "selected"
  /\ r2' = r2 \ {etSnapKey[e]}
  /\ etPhase' = [etPhase EXCEPT ![e] = "deletedR2"]
  /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                 versions, trash, views, writerPhase, writerSlug, writerKey,
                 etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* EmptyTrash Step 3: CAS DELETE FROM trash by (body_key, due_at, nonce/gen)
EmptyDeleteTrash(e) ==
  /\ etPhase[e] = "deletedR2"
  /\ LET k == etSnapKey[e]
         d == etSnapDue[e]
         g == etSnapGen[e]
         matched ==
           IF BugVariant = "empty-trash-ignores-cas" THEN {t \in trash : t.key = k}
           ELSE IF BugVariant = "due-now-two-empty-trash-race" THEN {t \in trash : t.key = k /\ t.dueAt = d}
           ELSE {t \in trash : t.key = k /\ t.dueAt = d /\ t.gen = g}
     IN
     /\ trash' = trash \ matched
     /\ etPhase' = [etPhase EXCEPT ![e] = "idle"]
     /\ etSnapKey' = [etSnapKey EXCEPT ![e] = 0]
     /\ etSnapDue' = [etSnapDue EXCEPT ![e] = 0]
     /\ etSnapGen' = [etSnapGen EXCEPT ![e] = 0]
     /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                    versions, views, r2, writerPhase, writerSlug, writerKey, foreignViewsDel>>

\* Store.deleteShare(slug): soft delete (keeps versions until expiry or erase)
SoftDeleteShare(s) ==
  /\ IsLive(s)
  /\ shareState' = [shareState EXCEPT ![s] = "deleted"]
  /\ UNCHANGED <<clock, nextBodyId, shareLatest, shareExpiry, versions, trash, views, r2,
                 writerPhase, writerSlug, writerKey, etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Store.expire(now): atomic D1 batch purging one expired Share with Versions
ExpireShare(s) ==
  /\ shareExpiry[s] /= 0
  /\ shareExpiry[s] <= clock
  /\ \E v \in versions : v.slug = s
  /\ LET sVers == {v \in versions : v.slug = s}
         newTrash == {[key |-> v.key, dueAt |-> clock, gen |-> 1] : v \in sVers}
         otherExpired == {o \in Slugs : o /= s /\ shareExpiry[o] /= 0 /\ shareExpiry[o] <= clock /\ \E v \in versions : v.slug = o}
     IN
     IF BugVariant = "expire-views-after-versions" THEN
       /\ versions' = versions \ sVers
       /\ trash' = trash \cup {t \in newTrash : t.key \notin TrashKeys}
       /\ shareState' = [shareState EXCEPT ![s] = "purged"]
       /\ shareExpiry' = [shareExpiry EXCEPT ![s] = 0]
       /\ views' = views \ otherExpired
       /\ foreignViewsDel' = (foreignViewsDel \/ (otherExpired \cap views /= {}))
       /\ UNCHANGED <<clock, nextBodyId, shareLatest, r2, writerPhase, writerSlug, writerKey,
                      etPhase, etSnapKey, etSnapDue, etSnapGen>>
     ELSE
       /\ versions' = versions \ sVers
       /\ trash' = trash \cup {t \in newTrash : t.key \notin TrashKeys}
       /\ shareState' = [shareState EXCEPT ![s] = "purged"]
       /\ shareExpiry' = [shareExpiry EXCEPT ![s] = 0]
       /\ views' = views \ {s}
       /\ UNCHANGED <<clock, nextBodyId, shareLatest, r2, writerPhase, writerSlug, writerKey,
                      etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Store.countView(slug)
CountView(s) ==
  /\ s \notin views
  /\ (BugVariant = "count-view-without-live-guard" \/ IsLive(s))
  /\ views' = views \cup {s}
  /\ UNCHANGED <<clock, nextBodyId, shareState, shareLatest, shareExpiry,
                 versions, trash, r2, writerPhase, writerSlug, writerKey,
                 etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

\* Store.eraseShare(slug): permanent deletion of share, versions, views; bodies queued in trash + erase_sweeps
EraseShare(s) ==
  /\ shareState[s] /= "absent"
  /\ LET sVers == {v \in versions : v.slug = s}
         newTrash == {[key |-> v.key, dueAt |-> clock, gen |-> 1] : v \in sVers}
     IN
     /\ shareState' = [shareState EXCEPT ![s] = "absent"]
     /\ shareLatest' = [shareLatest EXCEPT ![s] = 0]
     /\ shareExpiry' = [shareExpiry EXCEPT ![s] = 0]
     /\ versions' = versions \ sVers
     /\ views' = views \ {s}
     /\ trash' = trash \cup {t \in newTrash : t.key \notin TrashKeys}
     /\ UNCHANGED <<clock, nextBodyId, r2, writerPhase, writerSlug, writerKey,
                    etPhase, etSnapKey, etSnapDue, etSnapGen, foreignViewsDel>>

Next ==
  \/ ClockTick
  \/ \E w \in {1, 2}, s \in Slugs : Reserve(w, s)
  \/ \E w \in {1, 2} : UploadOk(w)
  \/ \E w \in {1, 2} : UploadFail(w)
  \/ \E w \in {1, 2} : CommitWrite(w)
  \/ \E e \in {1, 2} : EmptySelect(e)
  \/ \E e \in {1, 2} : EmptyDeleteR2(e)
  \/ \E e \in {1, 2} : EmptyDeleteTrash(e)
  \/ \E s \in Slugs : SoftDeleteShare(s)
  \/ \E s \in Slugs : ExpireShare(s)
  \/ \E s \in Slugs : CountView(s)
  \/ \E s \in Slugs : EraseShare(s)

Spec == Init /\ [][Next]_vars

\* ======================== SAFETY INVARIANTS ========================

NoDanglingVersionBody ==
  \A v \in versions : v.key \in r2

ShareVersionConsistency ==
  /\ \A v \in versions : shareState[v.slug] /= "absent" /\ shareLatest[v.slug] >= v.n
  /\ \A s \in Slugs :
       shareState[s] = "live" => \E v \in versions : v.slug = s /\ v.n = shareLatest[s]

NoOrphanViewsAfterPurgeOrErase ==
  \A s \in views : shareState[s] = "live" \/ shareState[s] = "deleted"

ExpireBatchIsolation ==
  ~foreignViewsDel

UnexpiredStorageCap ==
  Cardinality(versions) + Cardinality({t \in trash : t.dueAt > clock}) <= StorageLimit

InFlightKeys ==
  {writerKey[w] : w \in {w2 \in {1, 2} : writerPhase[w2] /= "idle"}}
  \cup {etSnapKey[e] : e \in {e2 \in {1, 2} : etPhase[e2] = "selected"}}

NoLostReledgeredTrash ==
  \A k \in r2 : k \in VersionKeys \/ k \in TrashKeys \/ k \in InFlightKeys

====
