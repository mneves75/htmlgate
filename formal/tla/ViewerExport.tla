---- MODULE ViewerExport ----
EXTENDS Naturals

\* Explicit state machine for Share viewer, raw HTML, site files, and
\* direct header HTML-to-PDF export isolation (src/index.ts, src/pages.ts).
\* Includes NoTicketInPrintableUrl: top-level PDF URLs never carry bearer tickets.

CONSTANTS
  BugVariant  \* "none" | "script-on-viewer" | "modals-on-raw" | "pdf-leaks-gated" | "same-origin-share" | "ticket-in-pdf-url"

VARIABLES
  route,                 \* "viewer" | "raw" | "pdf_page" | "pdf_site" | "site_file"
  prefix,                \* "s" | "p"
  shareVis,              \* "gated" | "public" | "deleted" | "expired"
  caller,                \* "anonymous" | "off_allowlist" | "allowlisted"
  status,                \* 0 (idle) | 200 | 404
  servedOrigin,          \* "none" | "instance" | "opaque_sandbox" | "same_origin_share"
  instanceScriptAllowed, \* BOOLEAN
  modalsAllowed,         \* BOOLEAN
  topLevelUrlHasTicket   \* BOOLEAN

vars == <<route, prefix, shareVis, caller, status, servedOrigin, instanceScriptAllowed, modalsAllowed, topLevelUrlHasTicket>>

Init ==
  /\ route \in {"viewer", "raw", "pdf_page", "pdf_site", "site_file"}
  /\ prefix \in {"s", "p"}
  /\ shareVis \in {"gated", "public", "deleted", "expired"}
  /\ caller \in {"anonymous", "off_allowlist", "allowlisted"}
  /\ status = 0
  /\ servedOrigin = "none"
  /\ instanceScriptAllowed = FALSE
  /\ modalsAllowed = FALSE
  /\ topLevelUrlHasTicket = FALSE

Authorized ==
  IF prefix = "p" THEN
    shareVis = "public" \/ (BugVariant = "pdf-leaks-gated" /\ route \in {"pdf_page", "pdf_site"} /\ shareVis = "gated")
  ELSE
    caller = "allowlisted" /\ shareVis \in {"gated", "public"}

Serve ==
  /\ status = 0
  /\ IF ~Authorized THEN
       /\ status' = 404
       /\ servedOrigin' = "opaque_sandbox"
       /\ instanceScriptAllowed' = FALSE
       /\ modalsAllowed' = FALSE
       /\ topLevelUrlHasTicket' = FALSE
     ELSE IF route = "viewer" THEN
       /\ status' = 200
       /\ servedOrigin' = "instance"
       /\ instanceScriptAllowed' = (BugVariant = "script-on-viewer")
       /\ modalsAllowed' = FALSE
       /\ topLevelUrlHasTicket' = FALSE
     ELSE
       /\ status' = 200
       /\ servedOrigin' = IF BugVariant = "same-origin-share" THEN "same_origin_share" ELSE "opaque_sandbox"
       /\ instanceScriptAllowed' = FALSE
       /\ modalsAllowed' = (route \in {"pdf_page", "pdf_site"} \/ (BugVariant = "modals-on-raw" /\ route = "raw"))
       /\ topLevelUrlHasTicket' = (BugVariant = "ticket-in-pdf-url" /\ route = "pdf_site" /\ prefix = "s")
  /\ UNCHANGED <<route, prefix, shareVis, caller>>

Next == Serve

Spec == Init /\ [][Next]_vars

InstanceNeverRunsScript ==
  servedOrigin = "instance" => ~instanceScriptAllowed

ShareAlwaysOpaqueSandbox ==
  (status = 200 /\ route /= "viewer") => servedOrigin = "opaque_sandbox"

ModalsOnlyOnExplicitPdfRoute ==
  modalsAllowed => route \in {"pdf_page", "pdf_site"}

NoUnauthorizedExport ==
  (status = 200) =>
    ((prefix = "p" => shareVis = "public") /\ (prefix = "s" => (caller = "allowlisted" /\ shareVis \in {"gated", "public"})))

NoTicketInPrintableUrl ==
  (route \in {"pdf_page", "pdf_site"} /\ status = 200) => ~topLevelUrlHasTicket

====
