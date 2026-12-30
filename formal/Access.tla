---------------------------- MODULE Access ----------------------------
\* invariants: SealedVersionOnly ClosedMeansUnread
\* Who reads one Share through the Worker (src/serve.ts, src/store.ts): a member and a guest, who may be listed as
\* recipients, and an anonymous visitor, while its visibility, recipients, Versions, expiry and the Allowlist
\* change. A reader may hold one sealed ticket, which the clock can age.
EXTENDS Naturals

Vis == {"private", "restricted", "gated", "public"}
Readers == {"member", "guest"}

VARIABLES
  vis, listed,  \* visibility, and whether the guest and the member are recipients
  share,        \* "live", "lapsed" (past expires_at), "deleted" or "gone" (purged or erased)
  latest,       \* the latest Version
  allowed,      \* the member is on the Allowlist
  holder,       \* who holds a ticket: "none", "member" or "guest"
  sealed        \* the Version it seals

vars == <<vis, listed, share, latest, allowed, holder, sealed>>

Init ==
  /\ vis = "gated" /\ listed = FALSE /\ share = "live" /\ latest = 1 /\ allowed = TRUE
  /\ holder = "none" /\ sealed = 0

\* The rule for a signed-in reader and for /p/, by visibility. "anon" is anyone on /p/.
Reads(r, v, l, s) ==
  /\ s = "live"
  /\ \/ r = "member" /\ allowed /\ (v \in {"gated", "public"} \/ (v = "restricted" /\ l))
     \/ r = "guest" /\ v = "restricted" /\ l
     \/ r = "anon" /\ v = "public"

\* A ticket serves only the Version it sealed, until it expires, to a reader who may still read: leaving the
\* Allowlist ends both the member's sign-in and a ticket sealed by it.
Ticketed == holder # "none" /\ Reads(holder, vis, listed, share)

Alias == [
  member |-> IF Reads("member", vis, listed, share) THEN latest ELSE 0,
  guest |-> IF Reads("guest", vis, listed, share) THEN latest ELSE 0,
  anon |-> IF Reads("anon", vis, listed, share) THEN latest ELSE 0,
  ticket |-> IF Ticketed THEN sealed ELSE 0
]

SetVis(v) ==
  /\ share = "live"
  /\ vis' = v
  /\ listed' = (listed /\ v # "public")
  /\ UNCHANGED <<share, latest, allowed, holder, sealed>>

List(on) ==
  /\ share = "live" /\ vis # "public"
  /\ listed' = on
  /\ UNCHANGED <<vis, share, latest, allowed, holder, sealed>>

Publish ==
  /\ share = "live" /\ latest = 1
  /\ latest' = 2
  /\ UNCHANGED <<vis, listed, share, allowed, holder, sealed>>

\* Opening the viewer seals a ticket for the latest Version.
Open(r) ==
  /\ Reads(r, vis, listed, share)
  /\ holder' = r /\ sealed' = latest
  /\ UNCHANGED <<vis, listed, share, latest, allowed>>

\* An expired ticket is as good as none. The driver keeps presenting it, so every later step checks that.
Age ==
  /\ holder # "none"
  /\ holder' = "none" /\ sealed' = 0
  /\ UNCHANGED <<vis, listed, share, latest, allowed>>

Disallow ==
  /\ allowed
  /\ allowed' = FALSE
  /\ UNCHANGED <<vis, listed, share, latest, holder, sealed>>

Close(to) ==
  /\ share' = to
  /\ UNCHANGED <<vis, listed, latest, allowed, holder, sealed>>

Expire == share = "live" /\ Close("lapsed")
Delete == share = "live" /\ Close("deleted")
\* The hourly run purges the Share.
Cron == share = "lapsed" /\ Close("gone")
Erase == share # "gone" /\ Close("gone")

Next ==
  \/ \E v \in Vis : SetVis(v)
  \/ \E on \in BOOLEAN : List(on)
  \/ \E r \in Readers : Open(r)
  \/ Publish \/ Age \/ Disallow \/ Expire \/ Delete \/ Cron \/ Erase

SealedVersionOnly == Ticketed => sealed <= latest /\ sealed > 0
ClosedMeansUnread == share # "live" => ~Ticketed /\ \A r \in {"member", "guest", "anon"} : ~Reads(r, vis, listed, share)
=============================================================================
