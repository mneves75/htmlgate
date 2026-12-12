---- MODULE UiAssetDelivery ----
EXTENDS Naturals, Sequences

\* After the Author and asset lookup, classify at most two list members.
\* A standalone wildcard is a separate input, never a list member.
CONSTANT BugVariant
VARIABLES method, tags, cursor, phase
vars == <<method, tags, cursor, phase>>

Member == {"strong", "weak", "other", "quoted-star"}
Init ==
  /\ method \in {"GET", "HEAD"}
  /\ tags \in {<<>>, <<"*">>} \cup {<<a>> : a \in Member}
             \cup {<<a, b>> : a \in Member, b \in Member}
  /\ cursor = 1
  /\ phase = "checking"

Matches(tag) ==
  \/ tag \in {"*", "strong"}
  \/ (tag = "weak" /\ BugVariant /= "ignore-weak")
  \/ (tag = "quoted-star" /\ BugVariant = "split-quoted-comma")

Next ==
  /\ phase = "checking"
  /\ UNCHANGED <<method, tags>>
  /\ IF cursor > Len(tags) THEN
       /\ phase' = IF method = "HEAD" /\ BugVariant /= "head-sends-body"
                    THEN "headers-only" ELSE "body"
       /\ UNCHANGED cursor
     ELSE IF Matches(tags[cursor]) /\ ~(cursor > 1 /\ BugVariant = "first-only") THEN
       /\ phase' = "not-modified"
       /\ UNCHANGED cursor
     ELSE
       /\ cursor' = cursor + 1
       /\ UNCHANGED phase

HasMatch == \E i \in 1..Len(tags) : tags[i] \in {"*", "strong", "weak"}
NoSpurious304 == phase = "not-modified" => HasMatch
MatchingRequestRevalidates == phase /= "checking" /\ HasMatch => phase = "not-modified"
HeadNeverSendsBody == method = "HEAD" => phase /= "body"
UnmatchedGetReturnsBody == method = "GET" /\ ~HasMatch /\ phase /= "checking" => phase = "body"

Spec == Init /\ [][Next]_vars
====
