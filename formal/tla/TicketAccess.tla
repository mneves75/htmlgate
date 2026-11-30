---- MODULE TicketAccess ----
EXTENDS Naturals

\* Explicit state machine for Gated site tickets, Allowlist revocation,
\* Share visibility/liveness, and expired-ticket navigation grace redirect
\* (src/index.ts serveTicketFile + src/ticket.ts).

CONSTANTS
  BugVariant  \* "none" | "skip-allowlist" | "expired-serves-file" | "grace-on-subresource" | "public-serves-gated"

VARIABLES
  viewerStatus,  \* "allowlisted" | "removed"
  shareStatus,   \* "live_gated" | "live_public" | "deleted" | "expired"
  ticketState,   \* "valid" | "expired_grace" | "expired_hard" | "wrong_aud" | "wrong_key"
  prefix,        \* "f" (ticket) | "p" (public)
  reqType,       \* "navigate" | "subresource"
  outcome        \* "idle" | "served_file" | "redirect_gate" | "not_found"

vars == <<viewerStatus, shareStatus, ticketState, prefix, reqType, outcome>>

Init ==
  /\ viewerStatus \in {"allowlisted", "removed"}
  /\ shareStatus \in {"live_gated", "live_public", "deleted", "expired"}
  /\ ticketState \in {"valid", "expired_grace", "expired_hard", "wrong_aud", "wrong_key"}
  /\ prefix \in {"f", "p"}
  /\ reqType \in {"navigate", "subresource"}
  /\ outcome = "idle"

ShareLive == shareStatus \in {"live_gated", "live_public"}

HandleTicketRequest ==
  /\ outcome = "idle"
  /\ prefix = "f"
  /\ LET authed == ticketState \notin {"wrong_aud", "wrong_key"} /\ (BugVariant = "skip-allowlist" \/ viewerStatus = "allowlisted")
         validTime == ticketState = "valid" \/ BugVariant = "expired-serves-file"
         canGraceRedirect ==
           authed /\ ticketState = "expired_grace" /\ ShareLive
           /\ (reqType = "navigate" \/ BugVariant = "grace-on-subresource")
     IN
     /\ outcome' =
          IF ~authed THEN "not_found"
          ELSE IF validTime THEN (IF ShareLive THEN "served_file" ELSE "not_found")
          ELSE IF canGraceRedirect THEN "redirect_gate"
          ELSE "not_found"
     /\ UNCHANGED <<viewerStatus, shareStatus, ticketState, prefix, reqType>>

HandlePublicRequest ==
  /\ outcome = "idle"
  /\ prefix = "p"
  /\ LET allowed == shareStatus = "live_public" \/ (BugVariant = "public-serves-gated" /\ shareStatus = "live_gated") IN
     /\ outcome' = IF allowed THEN "served_file" ELSE "not_found"
     /\ UNCHANGED <<viewerStatus, shareStatus, ticketState, prefix, reqType>>

Next == HandleTicketRequest \/ HandlePublicRequest

Spec == Init /\ [][Next]_vars

NoServedFileOffAllowlist ==
  (prefix = "f" /\ outcome = "served_file") => viewerStatus = "allowlisted"

NoServedFileForDeadShare ==
  outcome = "served_file" => ShareLive

NoServedFileOnExpiredOrBadTicket ==
  (prefix = "f" /\ outcome = "served_file") => ticketState = "valid"

GraceRedirectOnlyLiveNavigate ==
  outcome = "redirect_gate" =>
    (prefix = "f" /\ viewerStatus = "allowlisted" /\ ticketState = "expired_grace" /\ ShareLive /\ reqType = "navigate")

NoGatedLeakOnPublicPrefix ==
  (prefix = "p" /\ outcome = "served_file") => shareStatus = "live_public"

====
