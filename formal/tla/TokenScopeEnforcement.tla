---- MODULE TokenScopeEnforcement ----
EXTENDS Naturals

CONSTANT BugVariant
VARIABLES rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
          childRole, childSlug, childAllowPublic, childExp, chainSigValid,
          chainTruncated, sharePublic, shareOwner, targetSlug, now,
          pendingWrite, observed

Roles == {"full", "publisher", "slug_writer"}
Slugs == {"s1", "s2"}
Owners == {"thisToken", "otherToken"}

Rank(r) == IF r = "full" THEN 2 ELSE IF r = "publisher" THEN 1 ELSE 0
MinRole(a, b) == IF Rank(a) <= Rank(b) THEN a ELSE b
ParentRole == IF midRole = "publisher" THEN MinRole(rootRole, "publisher") ELSE rootRole
HasPublisherAncestry == rootRole = "publisher" \/ midRole = "publisher"

EffectiveRole ==
  IF BugVariant = "role-widening" THEN childRole ELSE MinRole(ParentRole, childRole)

EffectiveAllowPublic ==
  IF ~rootAllowPublic THEN FALSE
  ELSE IF rootRole = "full" /\ EffectiveRole # "full" THEN childAllowPublic
  ELSE childAllowPublic

EffectiveSlug ==
  IF rootSlug # "none" THEN rootSlug ELSE childSlug

RootLive == ~rootRevoked /\ (rootExp = 0 \/ rootExp > now \/ BugVariant = "expired-token-read")
TokenValid ==
  /\ RootLive
  /\ (childExp = 0 \/ childExp > now \/ BugVariant = "expired-token-read")
  /\ chainSigValid
  /\ (~chainTruncated \/ BugVariant = "chain-truncation")
  /\ (Rank(childRole) <= Rank(ParentRole) \/ BugVariant = "role-widening")
  /\ (rootSlug = "none" \/ childSlug = "none" \/ childSlug = rootSlug)
  /\ (EffectiveRole # "slug_writer" \/ EffectiveSlug # "none")

InScope(s, owner) ==
  /\ (EffectiveSlug = "none" \/ s = EffectiveSlug)
  /\ ( \/ EffectiveRole = "full"
       \/ (EffectiveRole = "publisher" /\ owner = "thisToken")
       \/ (EffectiveRole = "slug_writer" /\ (~HasPublisherAncestry \/ owner = "thisToken")))

vars == <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
          childRole, childSlug, childAllowPublic, childExp, chainSigValid,
          chainTruncated, sharePublic, shareOwner, targetSlug, now,
          pendingWrite, observed>>

Init ==
  /\ rootRole \in Roles
  /\ midRole \in {"none", "publisher"}
  /\ (midRole = "publisher" => rootRole \in {"full", "publisher"})
  /\ rootSlug = IF rootRole = "slug_writer" THEN "s1" ELSE "none"
  /\ rootAllowPublic \in BOOLEAN
  /\ (rootRole = "full" => rootAllowPublic)
  /\ rootRevoked = FALSE
  /\ rootExp \in {0, 2, 3}
  /\ childRole \in Roles
  /\ childSlug \in {"none", "s1", "s2"}
  /\ childAllowPublic \in BOOLEAN
  /\ childExp \in {0, 2, 3}
  /\ chainSigValid \in BOOLEAN
  /\ chainTruncated \in BOOLEAN
  /\ (chainTruncated => ~chainSigValid \/ BugVariant = "chain-truncation")
  /\ sharePublic \in BOOLEAN
  /\ shareOwner \in Owners
  /\ targetSlug \in Slugs
  /\ now = 1
  /\ pendingWrite = FALSE
  /\ observed = <<"idle", "none", "none">>

AdvanceClock ==
  /\ now < 4
  /\ now' = now + 1
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, sharePublic, shareOwner, targetSlug, pendingWrite, observed>>

RevokeRoot ==
  /\ ~rootRevoked
  /\ rootRevoked' = TRUE
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, sharePublic, shareOwner, targetSlug, now, pendingWrite, observed>>

MakeSharePublic ==
  /\ ~sharePublic
  /\ sharePublic' = TRUE
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, shareOwner, targetSlug, now, pendingWrite, observed>>

ReadShare ==
  /\ LET auth == TokenValid
         code ==
           IF ~auth THEN "401"
           ELSE IF InScope(targetSlug, shareOwner) THEN "200"
           ELSE IF BugVariant = "slug-oracle" /\ targetSlug = "s1" THEN "403"
           ELSE "404"
     IN observed' = <<"read", code, targetSlug>>
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, sharePublic, shareOwner, targetSlug, now, pendingWrite>>

StartPut ==
  /\ ~pendingWrite
  /\ TokenValid
  /\ InScope(targetSlug, shareOwner)
  /\ (~sharePublic \/ EffectiveAllowPublic)
  /\ pendingWrite' = TRUE
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, sharePublic, shareOwner, targetSlug, now, observed>>

FinishPut ==
  /\ pendingWrite
  /\ pendingWrite' = FALSE
  /\ LET allowPub == EffectiveAllowPublic \/ (BugVariant = "allow-public-write-bypass")
         committed == TokenValid /\ InScope(targetSlug, shareOwner) /\ (~sharePublic \/ allowPub)
         code == IF committed THEN "200" ELSE IF ~TokenValid THEN "401" ELSE IF ~InScope(targetSlug, shareOwner) THEN "404" ELSE "403"
     IN observed' = <<"write", code, IF sharePublic THEN "public" ELSE "gated">>
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, sharePublic, shareOwner, targetSlug, now>>

ClearObservation ==
  /\ observed' = <<"idle", "none", "none">>
  /\ UNCHANGED <<rootRole, midRole, rootSlug, rootAllowPublic, rootRevoked, rootExp,
                 childRole, childSlug, childAllowPublic, childExp, chainSigValid,
                 chainTruncated, sharePublic, shareOwner, targetSlug, now, pendingWrite>>

Next ==
  IF observed[1] # "idle" THEN ClearObservation
  ELSE
    \/ AdvanceClock
    \/ RevokeRoot
    \/ MakeSharePublic
    \/ ReadShare
    \/ StartPut
    \/ FinishPut

NoWriteToPublicWithoutPermission ==
  (observed[1] = "write" /\ observed[2] = "200" /\ observed[3] = "public") => EffectiveAllowPublic

NoReadWhenExpiredOrRevoked ==
  (observed[1] = "read" /\ observed[2] = "200") => (RootLive /\ (childExp = 0 \/ childExp > now))

NoTruncatedChainAccepted ==
  (observed[2] = "200") => ~chainTruncated

NoRoleWidening ==
  (observed[2] = "200") => Rank(childRole) <= Rank(ParentRole)

NoOutOfScopeOracle ==
  (observed[1] = "read" /\ ~InScope(targetSlug, shareOwner)) => observed[2] \in {"401", "404"}

NoPublisherBypassViaSlugWriter ==
  (observed[2] = "200" /\ HasPublisherAncestry) => (shareOwner = "thisToken")

NoCrossSlugAccess ==
  (observed[2] = "200" /\ EffectiveSlug # "none") => (targetSlug = EffectiveSlug)

Spec == Init /\ [][Next]_vars
====
