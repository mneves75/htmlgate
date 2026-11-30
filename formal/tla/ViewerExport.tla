---- MODULE ViewerExport ----
EXTENDS Naturals

\* Explicit state machine for Share viewer, raw HTML, site files, and
\* header HTML-to-PDF export isolation (src/index.ts, src/pages.ts).

CONSTANTS
  BugVariant  \* "none" | "script-on-viewer" | "modals-on-raw" | "pdf-leaks-gated" | "same-origin-share"

VARIABLES
  route,                 \* "viewer" | "raw" | "pdf" | "site_file" | "site_pdf"
  prefix,                \* "s" | "p"
  shareVis,              \* "gated" | "public" | "deleted" | "expired"
  caller,                \* "anonymous" | "off_allowlist" | "allowlisted"
  status,                \* 0 (idle) | 200 | 404
  servedOrigin,          \* "none" | "instance" | "opaque_sandbox" | "same_origin_share"
  instanceScriptAllowed, \* BOOLEAN
  modalsAllowed          \* BOOLEAN

vars == <<route, prefix, shareVis, caller, status, servedOrigin, instanceScriptAllowed, modalsAllowed>>

Init ==
  /\ route \in {"viewer", "raw", "pdf", "site_file", "site_pdf"}
  /\ prefix \in {"s", "p"}
  /\ shareVis \in {"gated", "public", "deleted", "expired"}
  /\ caller \in {"anonymous", "off_allowlist", "allowlisted"}
  /\ status = 0
  /\ servedOrigin = "none"
  /\ instanceScriptAllowed = FALSE
  /\ modalsAllowed = FALSE

Authorized ==
  IF prefix = "p" THEN
    shareVis = "public" \/ (BugVariant = "pdf-leaks-gated" /\ route \in {"pdf", "site_pdf"} /\ shareVis = "gated")
  ELSE
    caller = "allowlisted" /\ shareVis \in {"gated", "public"}

Serve ==
  /\ status = 0
  /\ IF ~Authorized THEN
       /\ status' = 404
       /\ servedOrigin' = "opaque_sandbox"
       /\ instanceScriptAllowed' = FALSE
       /\ modalsAllowed' = FALSE
     ELSE IF route = "viewer" THEN
       /\ status' = 200
       /\ servedOrigin' = "instance"
       /\ instanceScriptAllowed' = (BugVariant = "script-on-viewer")
       /\ modalsAllowed' = FALSE
     ELSE
       /\ status' = 200
       /\ servedOrigin' = IF BugVariant = "same-origin-share" THEN "same_origin_share" ELSE "opaque_sandbox"
       /\ instanceScriptAllowed' = FALSE
       /\ modalsAllowed' = (route \in {"pdf", "site_pdf"} \/ (BugVariant = "modals-on-raw" /\ route = "raw"))
  /\ UNCHANGED <<route, prefix, shareVis, caller>>

Next == Serve

Spec == Init /\ [][Next]_vars

InstanceNeverRunsScript ==
  servedOrigin = "instance" => ~instanceScriptAllowed

ShareAlwaysOpaqueSandbox ==
  (status = 200 /\ route /= "viewer") => servedOrigin = "opaque_sandbox"

ModalsOnlyOnExplicitPdfRoute ==
  modalsAllowed => route \in {"pdf", "site_pdf"}

NoUnauthorizedExport ==
  (status = 200) =>
    ((prefix = "p" => shareVis = "public") /\ (prefix = "s" => (caller = "allowlisted" /\ shareVis \in {"gated", "public"})))

====
