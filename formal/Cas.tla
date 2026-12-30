---------------------------- MODULE Cas ----------------------------
\* invariants: LiveBytes NoBorrow NoOrphan ReferencedNotLedgered
\* One content-addressed blob (src/store.ts) and two tokens: 1 has the full role, 2 is a publisher, which may
\* see and reference only what it uploaded or what its own Shares hold. Each uploads the content once
\* (reserve and put, then the commit batch), resolves it, commits a Share that references it, and the Author
\* may erase that Share. Upload leases lapse and emptyTrash runs in two halves around them.
EXTENDS Naturals

T == {1, 2}

VARIABLES
  up,    \* each token's upload: "idle", "putting" or "done"
  obj,   \* the object under that upload's key exists
  row,   \* that key's ledger row: "none", "reserved" (the lease) or "due"
  owner, \* the key the blob row points at, 0 when there is no blob row
  grant, \* token 2 holds a blob grant
  res,   \* the key each token resolved the content to, 0 for none
  sh,    \* each token's Share: "none", "live" or "erased"
  held,  \* keys a running emptyTrash has selected
  fresh  \* held keys whose row changed since

Init ==
  /\ up = [t \in T |-> "idle"] /\ obj = [t \in T |-> FALSE] /\ row = [t \in T |-> "none"]
  /\ owner = 0 /\ grant = FALSE /\ res = [t \in T |-> 0] /\ sh = [t \in T |-> "none"]
  /\ held = {} /\ fresh = {}

Refs == IF sh[1] = "live" /\ sh[2] = "live" THEN 2 ELSE IF sh[1] = "live" \/ sh[2] = "live" THEN 1 ELSE 0
\* A blob row can be used while referenced or while its upload lease has not lapsed.
Usable == owner # 0 /\ (Refs > 0 \/ row[owner] = "reserved")
\* The publisher's scope: its grant, or its own live Share.
Allowed(t) == t = 1 \/ grant \/ sh[t] = "live"

DueNow(k) ==
  /\ row' = [row EXCEPT ![k] = "due"]
  /\ fresh' = IF k \in held THEN fresh \cup {k} ELSE fresh

\* putBlob: a usable blob is not uploaded again; the publisher gets its grant for having sent the bytes.
Begin(t) ==
  /\ up[t] = "idle"
  /\ IF Usable
     THEN /\ up' = [up EXCEPT ![t] = "done"]
          /\ grant' = (grant \/ t = 2)
          /\ UNCHANGED row
     ELSE /\ up' = [up EXCEPT ![t] = "putting"]
          /\ row' = [row EXCEPT ![t] = "reserved"]
          /\ UNCHANGED grant
  /\ UNCHANGED <<obj, owner, res, sh, held, fresh>>

\* The object lands, then one batch points the blob row at it if the lease holds and the old row is unusable.
Finish(t) ==
  /\ up[t] = "putting"
  /\ up' = [up EXCEPT ![t] = "done"]
  /\ obj' = [obj EXCEPT ![t] = TRUE]
  /\ LET wins == row[t] = "reserved" /\ ~Usable
         there == wins \/ Usable IN
     /\ owner' = IF wins THEN t ELSE owner
     /\ grant' = (grant \/ (t = 2 /\ there))
     /\ IF wins THEN UNCHANGED <<row, fresh>> ELSE DueNow(t)
  /\ UNCHANGED <<res, sh, held>>

Resolve(t) ==
  /\ sh[t] = "none"
  /\ res' = [res EXCEPT ![t] = IF Usable /\ Allowed(t) THEN owner ELSE 0]
  /\ UNCHANGED <<up, obj, row, owner, grant, sh, held, fresh>>

\* The publish checks again, in its own statement, that the resolved key is still the usable blob.
Commit(t) ==
  /\ res[t] # 0 /\ sh[t] = "none"
  /\ IF owner = res[t] /\ Usable /\ Allowed(t)
     THEN /\ sh' = [sh EXCEPT ![t] = "live"]
          /\ row' = [row EXCEPT ![owner] = "none"]
     ELSE UNCHANGED <<sh, row>>
  /\ res' = [res EXCEPT ![t] = 0]
  /\ UNCHANGED <<up, obj, owner, grant, held, fresh>>

\* eraseShare drops the reference; the last one ledgers the object and removes the blob row.
Erase(t) ==
  /\ sh[t] = "live"
  /\ sh' = [sh EXCEPT ![t] = "erased"]
  /\ IF Refs = 1
     THEN /\ DueNow(owner)
          /\ owner' = 0
     ELSE UNCHANGED <<row, fresh, owner>>
  /\ UNCHANGED <<up, obj, grant, res, held>>

Lapse(t) ==
  /\ row[t] = "reserved"
  /\ DueNow(t)
  /\ UNCHANGED <<up, obj, owner, grant, res, sh, held>>

Take ==
  /\ held = {} /\ \E t \in T : row[t] = "due"
  /\ held' = {t \in T : row[t] = "due"}
  /\ fresh' = {}
  /\ obj' = [t \in T |-> IF row[t] = "due" THEN FALSE ELSE obj[t]]
  /\ UNCHANGED <<up, row, owner, grant, res, sh>>

\* The ledger rows go unless re-ledgered, then unreferenced blob rows of those keys and grants without a blob.
Drop ==
  /\ held # {}
  /\ row' = [t \in T |-> IF t \in held /\ t \notin fresh THEN "none" ELSE row[t]]
  /\ owner' = IF owner \in held /\ Refs = 0 THEN 0 ELSE owner
  /\ grant' = (grant /\ owner' # 0)
  /\ held' = {} /\ fresh' = {}
  /\ UNCHANGED <<up, obj, res, sh>>

Next ==
  \/ \E t \in T : Begin(t) \/ Finish(t) \/ Resolve(t) \/ Commit(t) \/ Erase(t) \/ Lapse(t)
  \/ Take \/ Drop

\* A live Share's blob exists.
LiveBytes == \A t \in T : sh[t] = "live" => owner # 0 /\ obj[owner]
\* Whether missingBlobs tells each token that the blob is there.
Alias == [sees |-> <<Usable, sh[2] = "live" \/ (grant /\ Usable)>>]

\* The publisher never holds content it did not send.
NoBorrow == sh[2] = "live" => up[2] # "idle"
\* So emptyTrash never holds a referenced blob: its `ref_count = 0` guard is a second line of defence.
ReferencedNotLedgered == Refs > 0 => owner # 0 /\ row[owner] = "none"
\* Every object is the blob's, or something will still delete it.
NoOrphan == \A t \in T : obj[t] => owner = t \/ row[t] # "none"
=============================================================================
