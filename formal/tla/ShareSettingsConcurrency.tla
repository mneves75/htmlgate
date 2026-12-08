---- MODULE ShareSettingsConcurrency ----
EXTENDS Naturals

\* Explicit state machine for Author Share Settings optimistic concurrency &
\* revocation containment (src/store.ts updateSettingsAtomic, src/ui-api.ts
\* handleUiApi, src/share-settings.ts serveShareSettings, src/state-machines.ts):
\* Models two concurrent Author sessions (tabs/SSR+UI) loading revisions,
\* submitting access or tags-only edits with or without expectedRevision,
\* concurrent revoke-all fencing, and Share erase.

CONSTANTS
  Sessions,    \* {"s1", "s2"}
  MaxRev,      \* 5
  MaxClock,    \* 4
  BugVariant   \* "none" | "skip-revocation-fence" | "skip-revision-check" | "allow-access-without-revision" | "conflict-before-stale" | "non-monotonic-revision" | "tags-overwrite-visibility"

VARIABLES
  clock,
  shareLive,
  shareRev,
  shareMode,
  revokedAt,
  sessionIssuedAt,
  draftRev,
  staleCommitted,
  conflictOverwrite,
  omittedRevAccessCommitted,
  staleLeakedExistence,
  nonMonotonicRevision,
  tagsOverwriteMode

vars == <<clock, shareLive, shareRev, shareMode, revokedAt, sessionIssuedAt,
          draftRev, staleCommitted, conflictOverwrite, omittedRevAccessCommitted,
          staleLeakedExistence, nonMonotonicRevision, tagsOverwriteMode>>

Modes == {"private", "restricted", "public"}

Init ==
  /\ clock = 1
  /\ shareLive = TRUE
  /\ shareRev = 1
  /\ shareMode = "restricted"
  /\ revokedAt = 0
  /\ sessionIssuedAt = [s \in Sessions |-> 1]
  /\ draftRev = [s \in Sessions |-> 0]
  /\ staleCommitted = FALSE
  /\ conflictOverwrite = FALSE
  /\ omittedRevAccessCommitted = FALSE
  /\ staleLeakedExistence = FALSE
  /\ nonMonotonicRevision = FALSE
  /\ tagsOverwriteMode = FALSE

SignIn(s, hasIat) ==
  /\ hasIat \in BOOLEAN
  /\ IF hasIat THEN
       /\ clock < MaxClock
       /\ clock' = clock + 1
       /\ sessionIssuedAt' = [sessionIssuedAt EXCEPT ![s] = clock + 1]
     ELSE
       /\ sessionIssuedAt[s] /= 0
       /\ clock' = clock
       /\ sessionIssuedAt' = [sessionIssuedAt EXCEPT ![s] = 0]
  /\ draftRev' = [draftRev EXCEPT ![s] = 0]
  /\ UNCHANGED <<shareLive, shareRev, shareMode, revokedAt, staleCommitted,
                 conflictOverwrite, omittedRevAccessCommitted, staleLeakedExistence,
                 nonMonotonicRevision, tagsOverwriteMode>>

LoadSettings(s) ==
  /\ shareLive
  /\ draftRev[s] /= shareRev
  /\ draftRev' = [draftRev EXCEPT ![s] = shareRev]
  /\ UNCHANGED <<clock, shareLive, shareRev, shareMode, revokedAt, sessionIssuedAt,
                 staleCommitted, conflictOverwrite, omittedRevAccessCommitted,
                 staleLeakedExistence, nonMonotonicRevision, tagsOverwriteMode>>

RevokeAll ==
  /\ clock < MaxClock
  /\ clock' = clock + 1
  /\ revokedAt' = clock + 1
  /\ UNCHANGED <<shareLive, shareRev, shareMode, sessionIssuedAt, draftRev,
                 staleCommitted, conflictOverwrite, omittedRevAccessCommitted,
                 staleLeakedExistence, nonMonotonicRevision, tagsOverwriteMode>>

EraseShare ==
  /\ shareLive
  /\ shareLive' = FALSE
  /\ UNCHANGED <<clock, shareRev, shareMode, revokedAt, sessionIssuedAt, draftRev,
                 staleCommitted, conflictOverwrite, omittedRevAccessCommitted,
                 staleLeakedExistence, nonMonotonicRevision, tagsOverwriteMode>>

SaveSettings(s, kind, targetMode, sendRev) ==
  /\ kind \in {"access", "tags"}
  /\ targetMode \in Modes
  /\ sendRev \in BOOLEAN
  /\ draftRev[s] > 0
  /\ shareRev < MaxRev
  /\ LET isStale == sessionIssuedAt[s] = 0 \/ (revokedAt > 0 /\ sessionIssuedAt[s] <= revokedAt)
         badMissingRev == kind = "access" /\ ~sendRev /\ BugVariant /= "allow-access-without-revision"
         revFencePass == ~isStale \/ BugVariant = "skip-revocation-fence"
         revMatches == (~sendRev /\ (kind = "tags" \/ BugVariant = "allow-access-without-revision")) \/ (sendRev /\ draftRev[s] = shareRev) \/ BugVariant = "skip-revision-check"
         commits == ~badMissingRev /\ shareLive /\ revFencePass /\ revMatches
         nextRev == IF BugVariant = "non-monotonic-revision" THEN shareRev ELSE shareRev + 1
         nextMode == IF kind = "access" THEN targetMode
                     ELSE IF BugVariant = "tags-overwrite-visibility" THEN "public"
                     ELSE shareMode
         \* Without BugVariant="conflict-before-stale", stale sign-in fails with 403 before exposing 409/404.
         leaksExistence == ~commits /\ ~badMissingRev /\ isStale /\ BugVariant = "conflict-before-stale"
     IN
     /\ IF commits THEN
          /\ shareRev' = nextRev
          /\ shareMode' = nextMode
          /\ draftRev' = [draftRev EXCEPT ![s] = nextRev]
          /\ staleCommitted' = (staleCommitted \/ isStale)
          /\ conflictOverwrite' = (conflictOverwrite \/ (kind = "access" /\ sendRev /\ draftRev[s] /= shareRev))
          /\ omittedRevAccessCommitted' = (omittedRevAccessCommitted \/ (kind = "access" /\ ~sendRev))
          /\ nonMonotonicRevision' = (nonMonotonicRevision \/ (nextRev <= shareRev))
          /\ tagsOverwriteMode' = (tagsOverwriteMode \/ (kind = "tags" /\ nextMode /= shareMode))
          /\ UNCHANGED staleLeakedExistence
        ELSE
          /\ staleLeakedExistence' = (staleLeakedExistence \/ leaksExistence)
          /\ UNCHANGED <<shareRev, shareMode, draftRev, staleCommitted,
                         conflictOverwrite, omittedRevAccessCommitted,
                         nonMonotonicRevision, tagsOverwriteMode>>
  /\ UNCHANGED <<clock, shareLive, revokedAt, sessionIssuedAt>>

Next ==
  \/ \E s \in Sessions, hasIat \in BOOLEAN : SignIn(s, hasIat)
  \/ \E s \in Sessions : LoadSettings(s)
  \/ RevokeAll
  \/ EraseShare
  \/ \E s \in Sessions, k \in {"access", "tags"}, m \in Modes, sr \in BOOLEAN : SaveSettings(s, k, m, sr)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ clock \in 1..MaxClock
  /\ shareLive \in BOOLEAN
  /\ shareRev \in 1..MaxRev
  /\ shareMode \in Modes
  /\ revokedAt \in 0..MaxClock
  /\ sessionIssuedAt \in [Sessions -> 0..MaxClock]
  /\ draftRev \in [Sessions -> 0..MaxRev]

NoStaleSignInCommit == ~staleCommitted
NoLostUpdateOnAccess == ~conflictOverwrite
AccessRequiresExpectedRevision == ~omittedRevAccessCommitted
StaleTakesPrecedenceOverConflictAndMissing == ~staleLeakedExistence
RevisionStrictlyMonotonicOnCommit == ~nonMonotonicRevision
TagsOnlyPreservesAccessMode == ~tagsOverwriteMode

====
