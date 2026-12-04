---- MODULE AudienceLifecycle ----
EXTENDS Naturals

CONSTANT BugVariant
VARIABLES mode, invited, tagged, life, isAuthor, member, kept,
          ticket, tokenLive, settingsPending, observed

Modes == {"private", "public", "restricted", "gated"}
Lifetimes == {"live", "expired", "deleted", "erased"}
Sessions == {"instance", "guest"}
Versions == {1, 2}
Phases == {"none", "valid", "grace", "invalid"}
vars == <<mode, invited, tagged, life, isAuthor, member, kept,
          ticket, tokenLive, settingsPending, observed>>

\* The actor is the Share Author or an arbitrary other verified identity.
\* Version 2 is latest for this scope. The older retained Version may be pruned.
\* A ticket claim is <<phase, session audience, Version>> for this Share.
Init ==
  /\ mode \in Modes
  /\ invited \in BOOLEAN
  /\ (mode = "public" => ~invited)
  /\ tagged = FALSE
  /\ life = "live"
  /\ isAuthor \in BOOLEAN
  /\ member \in BOOLEAN
  /\ (isAuthor => member)
  /\ kept = Versions
  /\ ticket = <<"none", "instance", 2>>
  /\ tokenLive = TRUE
  /\ settingsPending = FALSE
  /\ observed = <<"idle", "none", 0>>

Live == life = "live"
AudienceAllows ==
  (isAuthor /\ member)
  \/ (mode = "restricted" /\ invited)
  \/ (mode \in {"public", "gated"} /\ member)
SignedAllows(session) == Live /\ (session = "guest" \/ member) /\ AudienceAllows

SetMembership ==
  /\ ~isAuthor
  /\ member' = ~member
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, kept,
                 ticket, tokenLive, settingsPending, observed>>

EndShare(reason) ==
  /\ Live
  /\ life' = reason
  /\ UNCHANGED <<mode, invited, tagged, isAuthor, member, kept,
                 ticket, tokenLive, settingsPending, observed>>

PruneVersion ==
  /\ kept = Versions
  /\ kept' = {2}
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member,
                 ticket, tokenLive, settingsPending, observed>>

IssueTicket(session, version) ==
  /\ SignedAllows(session)
  /\ version \in kept
  /\ ticket' = <<"valid", session, version>>
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 tokenLive, settingsPending, observed>>

MoveTicketTo(phase) ==
  /\ ticket[1] \in {"valid", "grace"}
  /\ (phase = "invalid" \/ ticket[1] = "valid")
  /\ ticket' = <<phase, ticket[2], ticket[3]>>
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 tokenLive, settingsPending, observed>>

RevokeToken ==
  /\ tokenLive
  /\ tokenLive' = FALSE
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 ticket, settingsPending, observed>>

BeginSettings ==
  /\ tokenLive /\ Live /\ ~settingsPending
  /\ settingsPending' = TRUE
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 ticket, tokenLive, observed>>

\* The settings credential belongs to the Author independently of the reader.
\* Choosing the submitted values at resolve represents any single pending payload.
FinishSettings(kind, nextMode, nextInvited, nextTagged) ==
  /\ settingsPending
  /\ settingsPending' = FALSE
  /\ LET commit == Live /\ (tokenLive \/ BugVariant = "skip-settings-token-fence")
     IN
       /\ mode' = IF commit /\ kind # "tags" THEN nextMode ELSE mode
       /\ invited' = IF commit /\ kind # "tags" THEN nextMode # "public" /\ nextInvited ELSE invited
       /\ tagged' = IF commit THEN nextTagged ELSE tagged
       /\ observed' =
            IF ~commit THEN <<"settings", "denied", 0>>
            ELSE IF kind \in {"tags", "unpublish"} THEN <<kind, mode, IF invited THEN 1 ELSE 0>>
            ELSE <<"settings", "committed", 0>>
  /\ UNCHANGED <<life, isAuthor, member, kept, ticket, tokenLive>>

LegacyUnpublish ==
  IF mode = "public" \/ BugVariant = "legacy-unpublish-widens"
  THEN FinishSettings("unpublish", "gated", FALSE, tagged)
  ELSE FinishSettings("unpublish", mode, invited, tagged)

ReadPublic(version) ==
  /\ observed' = <<"public", IF Live /\ mode = "public" /\ version \in kept THEN "served" ELSE "denied", version>>
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 ticket, tokenLive, settingsPending>>

ReadSigned(session, version) ==
  /\ observed' = <<session, IF SignedAllows(session) /\ version \in kept THEN "served" ELSE "denied", version>>
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 ticket, tokenLive, settingsPending>>

RedeemTicket(kind) ==
  /\ LET phase == ticket[1]
         version == IF BugVariant = "use-latest-version" THEN 2 ELSE ticket[3]
         allowFile == SignedAllows(ticket[2])
                      \/ (BugVariant = "skip-current-audience" /\ Live /\ mode = "restricted"
                          /\ ticket[2] = "guest" /\ ~invited)
         decision ==
           IF phase = "valid" /\ allowFile /\ version \in kept THEN "served"
           ELSE IF phase = "grace" /\ kind = "navigation" /\ SignedAllows(ticket[2]) THEN "redirect"
           ELSE "denied"
     IN observed' = <<kind, decision, version>>
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 ticket, tokenLive, settingsPending>>

\* Check observations at the authorization point before changing state again.
ClearObservation ==
  /\ observed' = <<"idle", "none", 0>>
  /\ UNCHANGED <<mode, invited, tagged, life, isAuthor, member, kept,
                 ticket, tokenLive, settingsPending>>

Next ==
  IF observed[1] # "idle" THEN ClearObservation
  ELSE
    \/ SetMembership
    \/ \E reason \in Lifetimes \ {"live"}: EndShare(reason)
    \/ PruneVersion
    \/ \E s \in Sessions, v \in Versions: IssueTicket(s, v)
    \/ \E phase \in {"grace", "invalid"}: MoveTicketTo(phase)
    \/ RevokeToken
    \/ BeginSettings
    \/ \E m \in Modes, i \in BOOLEAN, t \in BOOLEAN: FinishSettings("policy", m, i, t)
    \/ FinishSettings("tags", mode, invited, ~tagged)
    \/ FinishSettings("legacy", "public", FALSE, tagged)
    \/ LegacyUnpublish
    \/ \E v \in Versions: ReadPublic(v)
    \/ \E s \in Sessions, v \in Versions: ReadSigned(s, v)
    \/ \E kind \in {"navigation", "asset"}: RedeemTicket(kind)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mode \in Modes
  /\ invited \in BOOLEAN /\ tagged \in BOOLEAN
  /\ life \in Lifetimes
  /\ isAuthor \in BOOLEAN /\ member \in BOOLEAN
  /\ (isAuthor => member)
  /\ kept \in {Versions, {2}}
  /\ ticket \in Phases \X Sessions \X Versions
  /\ tokenLive \in BOOLEAN /\ settingsPending \in BOOLEAN
  /\ observed \in
       ({"idle", "settings", "tags", "unpublish", "public", "instance", "guest", "navigation", "asset"}
        \X ({"none", "served", "denied", "redirect", "committed"} \union Modes)
        \X {0, 1, 2})

PublicReadMatchesLivePublicShare ==
  observed[1] = "public" =>
    ((observed[2] = "served") = (Live /\ mode = "public" /\ observed[3] \in kept))

SignedReadMatchesCurrentAudience ==
  observed[1] \in Sessions =>
    ((observed[2] = "served") = (SignedAllows(observed[1]) /\ observed[3] \in kept))

TicketRead == observed[1] \in {"navigation", "asset"}

TicketUsesCurrentAudience ==
  TicketRead /\ observed[2] = "served" => SignedAllows(ticket[2])

TicketUsesClaimedVersion ==
  TicketRead /\ observed[2] = "served" => observed[3] = ticket[3] /\ ticket[3] \in kept

TicketServesOnlyWhileValid ==
  TicketRead /\ observed[2] = "served" => ticket[1] = "valid"

AuthorizedTicketCanRead ==
  TicketRead /\ ticket[1] = "valid" /\ SignedAllows(ticket[2]) /\ ticket[3] \in kept =>
    observed[2] = "served"

GraceRedirectRequiresNavigationAndAudience ==
  TicketRead => ((observed[2] = "redirect") =
    (observed[1] = "navigation" /\ ticket[1] = "grace" /\ SignedAllows(ticket[2])))

SettingsCommitted == observed[1] \in {"tags", "unpublish"} \/ observed = <<"settings", "committed", 0>>
SettingsCommitRequiresLiveToken == SettingsCommitted => tokenLive
SettingsCommitRequiresLiveShare == SettingsCommitted => Live

TagsPreserveAccessPolicy ==
  observed[1] = "tags" => observed[2] = mode /\ (observed[3] = 1) = invited

PublicHasNoRecipientGrants == mode = "public" => ~invited

LegacyUnpublishPreservesNarrowAudience ==
  observed[1] = "unpublish" =>
    IF observed[2] = "public" THEN mode = "gated" /\ ~invited
    ELSE mode = observed[2] /\ invited = (observed[3] = 1)

====
