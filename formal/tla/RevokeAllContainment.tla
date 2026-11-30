---- MODULE RevokeAllContainment ----
EXTENDS Naturals

\* Explicit containment state machine for single-token revocation and emergency
\* revoke-all (scripts/token.mjs, src/store.ts, src/api.ts, src/index.ts):
\* Tracks two distinct Publisher tokens (tok1, tok2) so revoking the initiating
\* token while a sibling stays live is explicitly checked alongside revoke-all,
\* in-flight writes, in-flight POST /tokens mint, and in-flight POST /erase!

CONSTANTS
  BugVariant  \* "none" | "sessions-last" | "write-skips-token" | "mint-skips-marker" | "marker-after-tokens" | "erase-skips-marker"

VARIABLES
  step,              \* 0..5 (account -> sessions -> marker -> tokens -> ticketKey)
  sessionLive,       \* BOOLEAN
  markerSet,         \* BOOLEAN (revocations.at recorded in D1)
  tok1Live,          \* BOOLEAN (compromised initiating token)
  tok2Live,          \* BOOLEAN (sibling live token)
  ticketLive,        \* BOOLEAN
  writeTok,          \* 0 (none) | 1 | 2
  writeAfterRevoke,  \* BOOLEAN
  mintInFlight,      \* "none" | "pre-marker" | "post-marker"
  eraseInFlight,     \* "none" | "pre-marker" | "post-marker"
  eraseAfterRevoke   \* BOOLEAN

vars == <<step, sessionLive, markerSet, tok1Live, tok2Live, ticketLive,
          writeTok, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

Init ==
  /\ step = 0
  /\ sessionLive = TRUE
  /\ markerSet = FALSE
  /\ tok1Live = TRUE
  /\ tok2Live = TRUE
  /\ ticketLive = TRUE
  /\ writeTok = 0
  /\ writeAfterRevoke = FALSE
  /\ mintInFlight = "none"
  /\ eraseInFlight = "none"
  /\ eraseAfterRevoke = FALSE

ActionAt(i) ==
  IF BugVariant = "sessions-last" THEN
    IF i = 0 THEN "account" ELSE IF i = 1 THEN "marker" ELSE IF i = 2 THEN "tokens" ELSE IF i = 3 THEN "ticketKey" ELSE "sessions"
  ELSE IF BugVariant = "marker-after-tokens" THEN
    IF i = 0 THEN "account" ELSE IF i = 1 THEN "sessions" ELSE IF i = 2 THEN "tokens" ELSE IF i = 3 THEN "marker" ELSE "ticketKey"
  ELSE
    IF i = 0 THEN "account" ELSE IF i = 1 THEN "sessions" ELSE IF i = 2 THEN "marker" ELSE IF i = 3 THEN "tokens" ELSE "ticketKey"

RevokeStep ==
  /\ step < 5
  /\ LET act == ActionAt(step) IN
     /\ step' = step + 1
     /\ sessionLive' = IF act = "sessions" THEN FALSE ELSE sessionLive
     /\ markerSet' = IF act = "marker" THEN TRUE ELSE markerSet
     /\ tok1Live' = IF act = "tokens" THEN FALSE ELSE tok1Live
     /\ tok2Live' = IF act = "tokens" THEN FALSE ELSE tok2Live
     /\ ticketLive' = IF act = "ticketKey" THEN FALSE ELSE ticketLive
     /\ UNCHANGED <<writeTok, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

\* Individual token revocation while sibling tok2 stays live!
RevokeTok1Only ==
  /\ tok1Live
  /\ tok1Live' = FALSE
  /\ UNCHANGED <<step, sessionLive, markerSet, tok2Live, ticketLive,
                 writeTok, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

AttackerMintNow ==
  /\ sessionLive
  /\ ~tok1Live
  /\ tok1Live' = TRUE
  /\ UNCHANGED <<step, sessionLive, markerSet, tok2Live, ticketLive,
                 writeTok, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

StartMint(signedIn) ==
  /\ mintInFlight = "none"
  /\ (signedIn = "pre-marker" \/ (signedIn = "post-marker" /\ sessionLive /\ markerSet))
  /\ mintInFlight' = signedIn
  /\ UNCHANGED <<step, sessionLive, markerSet, tok1Live, tok2Live, ticketLive,
                 writeTok, writeAfterRevoke, eraseInFlight, eraseAfterRevoke>>

FinishMint ==
  /\ mintInFlight /= "none"
  /\ LET lands == ~(markerSet /\ mintInFlight = "pre-marker") \/ BugVariant = "mint-skips-marker" IN
     /\ mintInFlight' = "none"
     /\ tok1Live' = IF lands THEN TRUE ELSE tok1Live
     /\ UNCHANGED <<step, sessionLive, markerSet, tok2Live, ticketLive,
                    writeTok, writeAfterRevoke, eraseInFlight, eraseAfterRevoke>>

StartWrite(t) ==
  /\ writeTok = 0
  /\ ((t = 1 /\ tok1Live) \/ (t = 2 /\ tok2Live))
  /\ writeTok' = t
  /\ UNCHANGED <<step, sessionLive, markerSet, tok1Live, tok2Live, ticketLive,
                 writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

FinishWrite ==
  /\ writeTok /= 0
  /\ LET initiatingLive == IF writeTok = 1 THEN tok1Live ELSE tok2Live
         anyLive == tok1Live \/ tok2Live
         \* Bug variant: checking global token presence or skipping token check allows revoked tok1 while tok2 is live!
         lands == initiatingLive \/ (BugVariant = "write-skips-token" /\ anyLive) \/ BugVariant = "write-skips-token"
     IN
     /\ writeTok' = 0
     /\ writeAfterRevoke' = (writeAfterRevoke \/ (lands /\ ~initiatingLive))
     /\ UNCHANGED <<step, sessionLive, markerSet, tok1Live, tok2Live, ticketLive,
                    mintInFlight, eraseInFlight, eraseAfterRevoke>>

StartErase(signedIn) ==
  /\ eraseInFlight = "none"
  /\ (signedIn = "pre-marker" \/ (signedIn = "post-marker" /\ sessionLive /\ markerSet))
  /\ eraseInFlight' = signedIn
  /\ UNCHANGED <<step, sessionLive, markerSet, tok1Live, tok2Live, ticketLive,
                 writeTok, writeAfterRevoke, mintInFlight, eraseAfterRevoke>>

FinishErase ==
  /\ eraseInFlight /= "none"
  /\ LET lands == ~(markerSet /\ eraseInFlight = "pre-marker") \/ BugVariant = "erase-skips-marker" IN
     /\ eraseInFlight' = "none"
     /\ eraseAfterRevoke' = (eraseAfterRevoke \/ (lands /\ markerSet /\ eraseInFlight = "pre-marker"))
     /\ UNCHANGED <<step, sessionLive, markerSet, tok1Live, tok2Live, ticketLive,
                    writeTok, writeAfterRevoke, mintInFlight>>

Next ==
  \/ RevokeStep
  \/ RevokeTok1Only
  \/ AttackerMintNow
  \/ StartMint("pre-marker")
  \/ StartMint("post-marker")
  \/ FinishMint
  \/ StartWrite(1)
  \/ StartWrite(2)
  \/ FinishWrite
  \/ StartErase("pre-marker")
  \/ StartErase("post-marker")
  \/ FinishErase

Spec == Init /\ [][Next]_vars

ContainmentNoPostRevokeCredential ==
  step = 5 => (~sessionLive /\ ~tok1Live /\ ~tok2Live /\ ~ticketLive)

ContainmentNoPostRevokeWrite ==
  ~writeAfterRevoke

ContainmentNoPostRevokeErase ==
  ~eraseAfterRevoke

====
