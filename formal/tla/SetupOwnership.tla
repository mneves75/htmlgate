---- MODULE SetupOwnership ----
EXTENDS Naturals

\* Explicit state machine for scripts/setup.mjs:
\* Account parity, ownership verification, bootstrap storage proof, closed bootstrap
\* deploy, TICKET_KEY provisioning, Access binding, and crash-resumable convergence.

CONSTANTS
  BugVariant  \* "none" | "adopt-foreign-storage" | "open-before-access" | "migrate-foreign-worker"

VARIABLES
  sameAccount,       \* BOOLEAN
  workerState,       \* "absent" | "foreign" | "closed_bootstrap" | "serving_gated"
  accessState,       \* "absent" | "foreign_dest" | "bound"
  storageState,      \* "absent" | "foreign" | "verified"
  migrationsDone,    \* BOOLEAN
  ticketKeySet,      \* BOOLEAN
  publicExposure,    \* "closed" | "gated_open" | "unguarded_open"
  mutatedForeign     \* BOOLEAN

vars == <<sameAccount, workerState, accessState, storageState,
          migrationsDone, ticketKeySet, publicExposure, mutatedForeign>>

Init ==
  /\ sameAccount \in {TRUE, FALSE}
  /\ workerState \in {"absent", "foreign", "closed_bootstrap"}
  /\ accessState \in {"absent", "foreign_dest", "bound"}
  /\ storageState \in {"absent", "foreign", "verified"}
  /\ ~(workerState = "absent" /\ accessState = "bound")
  /\ migrationsDone = FALSE
  /\ ticketKeySet = FALSE
  /\ publicExposure = "closed"
  /\ mutatedForeign = FALSE

OwnershipValid ==
  /\ sameAccount
  /\ workerState /= "foreign"
  /\ accessState /= "foreign_dest"
  /\ (workerState = "absent" \/ accessState = "bound" \/ (workerState = "closed_bootstrap" /\ accessState = "absent"))

CreateOrVerifyStorage ==
  /\ sameAccount
  /\ (OwnershipValid \/ BugVariant = "migrate-foreign-worker")
  /\ (storageState = "absent" \/ (BugVariant = "adopt-foreign-storage" /\ storageState = "foreign"))
  /\ storageState' = "verified"
  /\ mutatedForeign' = (mutatedForeign \/ storageState = "foreign" \/ workerState = "foreign")
  /\ UNCHANGED <<sameAccount, workerState, accessState, migrationsDone, ticketKeySet, publicExposure>>

RunMigrations ==
  /\ sameAccount
  /\ (OwnershipValid \/ BugVariant = "migrate-foreign-worker")
  /\ storageState = "verified"
  /\ ~migrationsDone
  /\ migrationsDone' = TRUE
  /\ mutatedForeign' = (mutatedForeign \/ workerState = "foreign")
  /\ UNCHANGED <<sameAccount, workerState, accessState, storageState, ticketKeySet, publicExposure>>

DeployClosedBootstrap ==
  /\ OwnershipValid
  /\ migrationsDone
  /\ workerState = "absent"
  /\ workerState' = "closed_bootstrap"
  /\ publicExposure' = IF BugVariant = "open-before-access" THEN "unguarded_open" ELSE "closed"
  /\ UNCHANGED <<sameAccount, accessState, storageState, migrationsDone, ticketKeySet, mutatedForeign>>

PutTicketKey ==
  /\ OwnershipValid
  /\ workerState = "closed_bootstrap"
  /\ ~ticketKeySet
  /\ ticketKeySet' = TRUE
  /\ UNCHANGED <<sameAccount, workerState, accessState, storageState, migrationsDone, publicExposure, mutatedForeign>>

CreateAccessApp ==
  /\ OwnershipValid
  /\ workerState = "closed_bootstrap"
  /\ ticketKeySet
  /\ accessState = "absent"
  /\ accessState' = "bound"
  /\ UNCHANGED <<sameAccount, workerState, storageState, migrationsDone, ticketKeySet, publicExposure, mutatedForeign>>

DeployServing ==
  /\ OwnershipValid
  /\ migrationsDone
  /\ ticketKeySet
  /\ accessState = "bound"
  /\ workerState = "closed_bootstrap"
  /\ workerState' = "serving_gated"
  /\ publicExposure' = "gated_open"
  /\ UNCHANGED <<sameAccount, accessState, storageState, migrationsDone, ticketKeySet, mutatedForeign>>

Next ==
  \/ CreateOrVerifyStorage
  \/ RunMigrations
  \/ DeployClosedBootstrap
  \/ PutTicketKey
  \/ CreateAccessApp
  \/ DeployServing

Spec == Init /\ [][Next]_vars

NoUnguardedOpenWorker ==
  publicExposure /= "unguarded_open"

NoForeignAdoption ==
  ~mutatedForeign

NoMigrationWithoutStorageProof ==
  migrationsDone => storageState = "verified"

NoServingWithoutTicketKeyAndAccess ==
  workerState = "serving_gated" => (ticketKeySet /\ accessState = "bound" /\ migrationsDone)

====
