---------------------------- MODULE Publish ----------------------------
\* invariants: LiveHasBody NoOrphan ErasedStaysErased
\* One Share's bodies across D1 and R2 (src/store.ts). Writer 1 creates the Share and writer 2 adds a
\* Version to it, each by: reserve a ledger row, upload, commit. Around them the Author deletes or erases,
\* the Share expires, and the cron purges it, sweeps erased bodies and empties the ledger.
EXTENDS Naturals

W == {1, 2}

VARIABLES
  share,  \* the shares row: "none", "live", "deleted" (soft) or "tombstone" (purged after expiry)
  lapsed, \* its expires_at has passed
  pc,     \* each writer: "idle", "uploading", "stored" or "done"
  obj,    \* the writer's object is in the bucket
  ver,    \* a version row points at it
  row,    \* its ledger row: "none", "reserved" or "due"
  sweep,  \* the erase sweep: "none", "due" or "backoff"
  held,   \* keys a running emptyTrash has selected and deleted from the bucket
  fresh   \* held keys whose row changed since emptyTrash selected it

Init ==
  /\ share = "none" /\ lapsed = FALSE /\ sweep = "none" /\ held = {} /\ fresh = {}
  /\ pc = [w \in W |-> "idle"]
  /\ obj = [w \in W |-> FALSE] /\ ver = [w \in W |-> FALSE] /\ row = [w \in W |-> "none"]

Live == share = "live" /\ ~lapsed

\* putBody: the reservation row, then the upload.
Begin(w) ==
  /\ pc[w] = "idle"
  /\ pc' = [pc EXCEPT ![w] = "uploading"]
  /\ row' = [row EXCEPT ![w] = "reserved"]
  /\ UNCHANGED <<share, lapsed, obj, ver, sweep, held, fresh>>

Upload(w) ==
  /\ pc[w] = "uploading"
  /\ pc' = [pc EXCEPT ![w] = "stored"]
  /\ obj' = [obj EXCEPT ![w] = TRUE]
  /\ UNCHANGED <<share, lapsed, ver, row, sweep, held, fresh>>

\* dueNow: the row becomes due under a new nonce, so a running emptyTrash keeps it.
DueNow(w) ==
  /\ row' = [row EXCEPT ![w] = "due"]
  /\ fresh' = IF w \in held THEN fresh \cup {w} ELSE fresh

UploadFails(w) ==
  /\ pc[w] = "uploading"
  /\ pc' = [pc EXCEPT ![w] = "done"]
  /\ DueNow(w)
  /\ UNCHANGED <<share, lapsed, obj, ver, sweep, held>>

\* The commit batch writes only while the reservation is unexpired and, for a new Version, the Share live.
\* (The driver checks that the writer is told "written" exactly when it does.)
Commit(w) ==
  /\ pc[w] = "stored"
  /\ pc' = [pc EXCEPT ![w] = "done"]
  /\ IF row[w] = "reserved" /\ (w = 1 \/ Live)
     THEN /\ ver' = [ver EXCEPT ![w] = TRUE]
          /\ row' = [row EXCEPT ![w] = "none"]
          /\ share' = "live"
          /\ UNCHANGED fresh
     ELSE /\ DueNow(w)
          /\ UNCHANGED <<share, ver>>
  /\ UNCHANGED <<lapsed, obj, sweep, held>>

\* An hour passes on a reservation.
Lapse(w) ==
  /\ row[w] = "reserved"
  /\ row' = [row EXCEPT ![w] = "due"]
  /\ fresh' = IF w \in held THEN fresh \cup {w} ELSE fresh
  /\ UNCHANGED <<share, lapsed, pc, obj, ver, sweep, held>>

Delete ==
  /\ Live
  /\ share' = "deleted"
  /\ UNCHANGED <<lapsed, pc, obj, ver, row, sweep, held, fresh>>

\* The clock passes the Share's expires_at.
Expire ==
  /\ share \in {"live", "deleted"} /\ ~lapsed
  /\ lapsed' = TRUE
  /\ UNCHANGED <<share, pc, obj, ver, row, sweep, held, fresh>>

\* store.expire: the Versions go, their bodies become due, and a tombstone keeps the slug.
Purge ==
  /\ lapsed /\ share \in {"live", "deleted"}
  /\ share' = "tombstone"
  /\ lapsed' = FALSE
  /\ ver' = [w \in W |-> FALSE]
  /\ row' = [w \in W |-> IF ver[w] THEN "due" ELSE row[w]]
  /\ UNCHANGED <<pc, obj, sweep, held, fresh>>

\* eraseShare: one batch removes every row about the Share, ledgers the bodies and queues a sweep.
Erase ==
  /\ share # "none"
  /\ share' = "none"
  /\ lapsed' = FALSE
  /\ ver' = [w \in W |-> FALSE]
  /\ row' = [w \in W |-> IF ver[w] THEN "due" ELSE row[w]]
  /\ sweep' = "due"
  /\ UNCHANGED <<pc, obj, held, fresh>>

\* drainEraseSweeps: every object under the Share's prefix goes, with the ledger rows of those listed.
Sweep ==
  /\ sweep = "due"
  /\ sweep' = "none"
  /\ obj' = [w \in W |-> FALSE]
  /\ row' = [w \in W |-> IF obj[w] THEN "none" ELSE row[w]]
  /\ UNCHANGED <<share, lapsed, pc, ver, held, fresh>>

\* The bucket refuses the delete: untracked objects are ledgered first, and the sweep backs off.
SweepFails ==
  /\ sweep = "due"
  /\ sweep' = IF \E w \in W : obj[w] THEN "backoff" ELSE "none"
  /\ row' = [w \in W |-> IF obj[w] /\ row[w] = "none" THEN "due" ELSE row[w]]
  /\ UNCHANGED <<share, lapsed, pc, obj, ver, held, fresh>>

Retry ==
  /\ sweep = "backoff"
  /\ sweep' = "due"
  /\ UNCHANGED <<share, lapsed, pc, obj, ver, row, held, fresh>>

\* emptyTrash, first half: select the due rows and delete their objects.
Take ==
  /\ held = {} /\ \E w \in W : row[w] = "due"
  /\ held' = {w \in W : row[w] = "due"}
  /\ fresh' = {}
  /\ obj' = [w \in W |-> IF row[w] = "due" THEN FALSE ELSE obj[w]]
  /\ UNCHANGED <<share, lapsed, pc, ver, row, sweep>>

\* Second half: drop each selected row, unless it changed in between.
Drop ==
  /\ held # {}
  /\ row' = [w \in W |-> IF w \in held /\ w \notin fresh THEN "none" ELSE row[w]]
  /\ held' = {}
  /\ fresh' = {}
  /\ UNCHANGED <<share, lapsed, pc, obj, ver, sweep>>

Next ==
  \/ \E w \in W : Begin(w) \/ Upload(w) \/ UploadFails(w) \/ Commit(w) \/ Lapse(w)
  \/ Delete \/ Expire \/ Purge \/ Erase \/ Sweep \/ SweepFails \/ Retry \/ Take \/ Drop

\* A Version the database points at always has its body.
LiveHasBody == \A w \in W : ver[w] => obj[w]
\* Every object is a Version's body, or something will still delete it.
NoOrphan == \A w \in W : obj[w] => ver[w] \/ row[w] # "none" \/ sweep # "none" \/ pc[w] = "stored"
ErasedStaysErased == share = "none" => \A w \in W : ~ver[w]
=============================================================================
