---- MODULE RevokeAllContainment ----
EXTENDS Naturals

\* Explicit containment state machine for emergency revocation (scripts/token.mjs,
\* src/store.ts, src/api.ts, src/index.ts):
\* Models compromised device holding Access session, API token, ticket, in-flight
\* API write, in-flight POST /tokens mint, and in-flight POST /erase!

CONSTANTS
  BugVariant  \* "none" | "sessions-last" | "write-skips-token" | "mint-skips-marker" | "marker-after-tokens" | "erase-skips-marker"

VARIABLES
  step,              \* 0..5 (account -> sessions -> marker -> tokens -> ticketKey)
  sessionLive,       \* BOOLEAN
  markerSet,         \* BOOLEAN (revocations.at recorded in D1)
  tokensLive,        \* 0..2
  ticketLive,        \* BOOLEAN
  writeInFlight,     \* BOOLEAN
  writeAfterRevoke,  \* BOOLEAN
  mintInFlight,      \* "none" | "pre-marker" | "post-marker"
  eraseInFlight,     \* "none" | "pre-marker" | "post-marker"
  eraseAfterRevoke   \* BOOLEAN

vars == <<step, sessionLive, markerSet, tokensLive, ticketLive,
          writeInFlight, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

Init ==
  /\ step = 0
  /\ sessionLive = TRUE
  /\ markerSet = FALSE
  /\ tokensLive = 1
  /\ ticketLive = TRUE
  /\ writeInFlight = FALSE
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
     /\ tokensLive' = IF act = "tokens" THEN 0 ELSE tokensLive
     /\ ticketLive' = IF act = "ticketKey" THEN FALSE ELSE ticketLive
     /\ UNCHANGED <<writeInFlight, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

AttackerMintNow ==
  /\ sessionLive
  /\ tokensLive < 2
  /\ tokensLive' = tokensLive + 1
  /\ UNCHANGED <<step, sessionLive, markerSet, ticketLive, writeInFlight, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

StartMint(signedIn) ==
  /\ mintInFlight = "none"
  /\ (signedIn = "pre-marker" \/ (signedIn = "post-marker" /\ sessionLive /\ markerSet))
  /\ mintInFlight' = signedIn
  /\ UNCHANGED <<step, sessionLive, markerSet, tokensLive, ticketLive, writeInFlight, writeAfterRevoke, eraseInFlight, eraseAfterRevoke>>

FinishMint ==
  /\ mintInFlight /= "none"
  /\ LET lands == ~(markerSet /\ mintInFlight = "pre-marker") \/ BugVariant = "mint-skips-marker" IN
     /\ mintInFlight' = "none"
     /\ tokensLive' = IF lands /\ tokensLive < 2 THEN tokensLive + 1 ELSE tokensLive
     /\ UNCHANGED <<step, sessionLive, markerSet, ticketLive, writeInFlight, writeAfterRevoke, eraseInFlight, eraseAfterRevoke>>

StartWrite ==
  /\ ~writeInFlight
  /\ tokensLive > 0
  /\ writeInFlight' = TRUE
  /\ UNCHANGED <<step, sessionLive, markerSet, tokensLive, ticketLive, writeAfterRevoke, mintInFlight, eraseInFlight, eraseAfterRevoke>>

FinishWrite ==
  /\ writeInFlight
  /\ LET lands == tokensLive > 0 \/ BugVariant = "write-skips-token" IN
     /\ writeInFlight' = FALSE
     /\ writeAfterRevoke' = (writeAfterRevoke \/ (lands /\ tokensLive = 0))
     /\ UNCHANGED <<step, sessionLive, markerSet, tokensLive, ticketLive, mintInFlight, eraseInFlight, eraseAfterRevoke>>

StartErase(signedIn) ==
  /\ eraseInFlight = "none"
  /\ (signedIn = "pre-marker" \/ (signedIn = "post-marker" /\ sessionLive /\ markerSet))
  /\ eraseInFlight' = signedIn
  /\ UNCHANGED <<step, sessionLive, markerSet, tokensLive, ticketLive, writeInFlight, writeAfterRevoke, mintInFlight, eraseAfterRevoke>>

FinishErase ==
  /\ eraseInFlight /= "none"
  /\ LET lands == ~(markerSet /\ eraseInFlight = "pre-marker") \/ BugVariant = "erase-skips-marker" IN
     /\ eraseInFlight' = "none"
     /\ eraseAfterRevoke' = (eraseAfterRevoke \/ (lands /\ markerSet /\ eraseInFlight = "pre-marker"))
     /\ UNCHANGED <<step, sessionLive, markerSet, tokensLive, ticketLive, writeInFlight, writeAfterRevoke, mintInFlight>>

Next ==
  \/ RevokeStep
  \/ AttackerMintNow
  \/ StartMint("pre-marker")
  \/ StartMint("post-marker")
  \/ FinishMint
  \/ StartWrite
  \/ FinishWrite
  \/ StartErase("pre-marker")
  \/ StartErase("post-marker")
  \/ FinishErase

Spec == Init /\ [][Next]_vars

ContainmentNoPostRevokeCredential ==
  step = 5 => (~sessionLive /\ tokensLive = 0 /\ ~ticketLive)

ContainmentNoPostRevokeWrite ==
  ~writeAfterRevoke

ContainmentNoPostRevokeErase ==
  ~eraseAfterRevoke

====
