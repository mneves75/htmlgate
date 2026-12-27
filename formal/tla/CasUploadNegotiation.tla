---- MODULE CasUploadNegotiation ----
EXTENDS Naturals
CONSTANT BugVariant

VARIABLES diskChanged, checkedDigest, missingUploaded, uploadVerified, published, matchesChecked
vars == <<diskChanged, checkedDigest, missingUploaded, uploadVerified, published, matchesChecked>>

Init ==
  /\ diskChanged = FALSE
  /\ checkedDigest = "none"
  /\ missingUploaded = FALSE
  /\ uploadVerified = FALSE
  /\ published = FALSE
  /\ matchesChecked = TRUE

CheckBlobs ==
  /\ ~published
  /\ checkedDigest' = "v1"
  /\ UNCHANGED <<diskChanged, missingUploaded, uploadVerified, published, matchesChecked>>

MutateDisk ==
  /\ ~published
  /\ diskChanged' = TRUE
  /\ UNCHANGED <<checkedDigest, missingUploaded, uploadVerified, published, matchesChecked>>

UploadMissing ==
  /\ checkedDigest = "v1" /\ ~published /\ ~missingUploaded
  /\ LET actual == IF diskChanged THEN "v2" ELSE "v1"
     IN IF actual /= checkedDigest /\ BugVariant /= "skip-toctou-digest-check" THEN
          UNCHANGED vars
        ELSE
          /\ missingUploaded' = TRUE
          /\ uploadVerified' = TRUE
          /\ matchesChecked' = (actual = checkedDigest)
          /\ UNCHANGED <<diskChanged, checkedDigest, published>>

Publish ==
  /\ checkedDigest = "v1"
  /\ IF BugVariant = "publish-with-missing-blob" THEN
       /\ published' = TRUE
       /\ matchesChecked' = (missingUploaded /\ uploadVerified)
       /\ UNCHANGED <<diskChanged, checkedDigest, missingUploaded, uploadVerified>>
     ELSE
       /\ missingUploaded /\ uploadVerified
       /\ published' = TRUE
       /\ UNCHANGED <<diskChanged, checkedDigest, missingUploaded, uploadVerified, matchesChecked>>

Next == CheckBlobs \/ MutateDisk \/ UploadMissing \/ Publish

NeverPublishesUnverified == published => missingUploaded /\ uploadVerified /\ matchesChecked

Spec == Init /\ [][Next]_vars
====
