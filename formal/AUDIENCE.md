# Share audience lifecycle

[AudienceLifecycle](tla/AudienceLifecycle.tla) checks which readers can obtain a content pointer under the proposed Share settings. It composes the reader, Share, ticket and settings-write lifecycles at the authorization point. The baseline for the source audit is commit 99031b2.

## Audience contract

| Mode | Anonymous on /p | Author on /s | Other Instance member on /s | Signed-in guest off the Allowlist on /s |
| --- | --- | --- | --- | --- |
| Private | Deny | Allow | Deny | Deny |
| Public | Allow | Allow | Allow | Deny |
| Restricted | Deny | Allow | Allow if listed on this Share | Allow if listed on this Share |
| Legacy Gated | Deny | Allow | Allow | Deny |

The Author is an Instance member. For a verified guest-audience identity that is also on the Allowlist, the Worker still uses current Allowlist membership when deciding the Share audience. Guest sign-in establishes an email for these Share reads. Instance management authority remains a separate precondition.

- A legacy row with absent scope resolves to Public when its public bit is set and Legacy Gated otherwise. A legacy unpublish changes Public to Legacy Gated and preserves an existing Private, Restricted or Legacy Gated setting and recipient list. Explicit publication clears recipients. Only explicit settings changes can widen a narrow audience.
- A settings write changes mode, recipients and tags atomically under the Author, live Share and live API Token predicates. A tags-only write preserves the access policy.
- A ticket remembers the verified reader's signed-in audience and the requested Version. Redemption checks the current Share audience, including current Allowlist membership for Instance tickets. Past authorization carries no entitlement to a later read. If the same audience is restored before expiry, a still-valid ticket can work again.
- During ticket grace, qualifying navigation can redirect to the Share gate if the current audience permits it. File bytes require a valid ticket and the retained Version named by the ticket. Grace looks up the latest Version for the redirect and does not serve that Version through the ticket.

## Audit of the original eight modules

| Module | Baseline production boundary | Audience transition or assumption surfaced by the audit |
| --- | --- | --- |
| StoreLifecycle | Store Version commit and pruning, views, expiry and trash CAS | Readability can change while a Version and its R2 object remain. A live storage pointer alone gives no authority to read. AudienceLifecycle keeps authorization separate from retention. |
| RevokeAllContainment | scripts/token.mjs revokeAll order, API Token liveness, mint/erase session markers and key rotation | Settings joins existing liveness-fenced writes. The new model separates API Token revocation, ticket invalidation and a reader losing eligibility. Provider rollout and session races stay with the existing model and operational checks. |
| TicketAccess | serveTicketFile, openTicket, Allowlist and expiry | This model tests a single request with preset validity. It has no issuance-to-redemption history or per-Share membership changes. AudienceLifecycle supplies those transitions while TicketAccess retains wrong-key and wrong-audience cases. |
| SetupOwnership | Account and storage checks, closed bootstrap, Access app and ticket key | Ownership gives no evidence about the scope of a second Access app. Guest routing and distinct verified audiences remain implementation and provider checks. |
| ViewerExport | Viewer and PDF response isolation | Export assumes a single gated/public authorization decision. In the proposal the audience predicate must cover viewer metadata, raw content and PDF, including ticketed Site assets. CSP stays in ViewerExport. |
| ApiWriteLifecycle | Rate limiting, route execution, finally cleanup and post-failure token recheck | The write outcome is abstract. AudienceLifecycle checks the additional commit-time constraint on a pending settings mutation. ApiWriteLifecycle retains response and cleanup behavior. |
| EraseSweepLifecycle | Erase tombstone, sweep ledger and asynchronous R2 cleanup | Logical erasure must end authorization at the row even while physical deletion is retried. AudienceLifecycle abstracts each terminal Share state while the sweep model covers cleanup. |
| ZipInflateAbort | Bounded ZIP inflation and sibling cancellation | Verified bytes still require a Share read decision. ZIP structure, size and cleanup are independent of audience. |

## Invariants and implementation boundaries

| Invariants | Baseline path and required extension for settings |
| --- | --- |
| PublicReadMatchesLivePublicShare, SignedReadMatchesCurrentAudience | src/index.ts handlePeople and serveShare select viewer, raw and PDF paths. src/store.ts viewableWithVersions, viewableVersion and siteFile select data under the live/owner predicates. Keep the public bit predicate for /p, including its file and card lookups. For /s, apply the current Share audience in the same D1 statement that selects metadata or the content pointer. |
| TicketUsesCurrentAudience, TicketUsesClaimedVersion, TicketServesOnlyWhileValid, AuthorizedTicketCanRead | src/index.ts siteUrl issues the ticket after an authorized Site read. serveTicketFile opens it using src/ticket.ts and passes the claim's slug and Version to siteFile. The proposal must carry current reader eligibility into the final Store lookup. A positive model observation means an authorized lookup with a retained file assumed present. |
| GraceRedirectRequiresNavigationAndAudience | serveTicketFile checks Fetch Metadata, the grace window and a live Share. Extend its viewableVersion check to current audience. The model assumes a matched route and valid file path syntax. |
| SettingsCommitRequiresLiveToken, SettingsCommitRequiresLiveShare | src/store.ts updateFields and setPublic illustrate the Author, live Share and LIVE_TOKEN checks. Use those checks in the UPDATE that applies the proposed settings, even if src/api.ts previously authenticated the Token. |
| TagsPreserveAccessPolicy, PublicHasNoRecipientGrants, LegacyUnpublishPreservesNarrowAudience | In the proposed settings UPDATE, a tags-only update leaves visibility and recipients alone. Legacy visibility mutations and explicit publication must preserve the mode and recipient rules above. Existing metadata filtering is separate from authorization. |

## Bounds and limits

The model has one Share, one focal reader (Author or non-Author), two credential classes, two Version numbers, one outstanding file ticket, and one pending settings update whose Author-scoped Token can be revoked. A bit represents membership in the Share's recipient set. A separate bit represents the tag value changing. Only the older of two Versions can be pruned. Time is represented by phases for the Share and the ticket. Advancing a ticket to invalid represents hard expiry or a key rotation becoming effective. The management payload is picked nondeterministically at completion, equivalent here to picking it at start because neither the payload nor a second writer participates in any intervening action.

Reads linearize at the final D1 selection. The spec checks a read observation at that state and then clears it before other transitions. It does not bound time to finish an already authorized R2 read, recall previously delivered bytes, or verify Cloudflare policy propagation or cache behavior. Share and tenant IDs, verified identity binding, cryptography, input normalization, HTTP errors, actual SQL/transaction semantics, multiple competing writers and multi-Share isolation remain outside this model. An implementation may deny a lookup for other reasons such as missing R2 data or disabled guest Access. A new Owner integration run must verify the route-to-SQL mapping using the combined feature changes.

These are bounded safety checks. Neither checker result proves unbounded safety, liveness, or equivalence to the Worker. Existing AST conformance checks keep their baseline scope. This model assumes effective revocation and a D1 lookup seeing the latest committed audience. It does not specify a stronger guarantee at response completion.

## Reproduce

Run the release gate's checker from the repository root with pinned Node and frozen dependencies.

~~~sh
pnpm run verify:model
~~~

For the same spec in TLC, use the official tla2tools v1.7.4 release. Run TLC in scratch so its state and trace files stay out of the spec directory. [Release](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4)

~~~sh
mkdir -p .scratch/audience-tlc
curl -fsSL --proto '=https' \
  https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar \
  -o .scratch/audience-tlc/tla2tools.jar
(cd .scratch/audience-tlc &&
  printf '%s\n' '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  tla2tools.jar' |
  shasum -a 256 -c) &&
cp formal/tla/AudienceLifecycle.tla formal/tla/AudienceLifecycle.cfg .scratch/audience-tlc/ &&
(cd .scratch/audience-tlc &&
  java -Xmx512m -XX:+UseParallelGC -jar tla2tools.jar -workers 1 -deadlock \
    -metadir tlc -config AudienceLifecycle.cfg AudienceLifecycle.tla)
~~~

Both checkers reached 168,168 distinct states, 535,649 generated, with an empty queue at depth 12 and zero invariant violations. everystate 0.4.3 passed all nine modules and caught all 40 configured controls. TLC 2.19 (revision 5a47802) caught the four controls for this module on the same invariants.

To replay a control in TLC, copy the config and set its BugVariant to a value below. Run the same TLC command with that config. Require exit 12 and the exact invariant name. The first control obtains a guest ticket while eligible, changes the audience, and tries a subsequent file read in the finite model.

| BugVariant | Expected invariant |
| --- | --- |
| skip-current-audience | TicketUsesCurrentAudience |
| use-latest-version | TicketUsesClaimedVersion |
| skip-settings-token-fence | SettingsCommitRequiresLiveToken |
| legacy-unpublish-widens | LegacyUnpublishPreservesNarrowAudience |
