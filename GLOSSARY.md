# htmlgate

Agent-first HTML hosting that each operator runs in a cloud account they control. Agents publish HTML pages and static sites, and people read them behind a sign-in.

## Language

**Share**:
One published HTML page or Site with a stable URL.
_Avoid_: Page, paste, file, post, Drop (its name before 0.1)

**Version**:
One published body of a Share: a page (one HTML document) or a Site. A Share's URL shows its latest Version.
_Avoid_: Revision, edit, snapshot

**Site**:
A Version made of several files, published as a zip or a folder, that opens at its `index.html`.
_Avoid_: Bundle, archive, app

**Expiry**:
When a Share stops being reachable and becomes due for physical cleanup. By default, expiry uses the Instance's number of days after its latest publish. A Publisher can set a date.
_Avoid_: TTL, retention, lifetime

**Erase**:
To remove the Share and all Version records immediately and queue physical deletion of their bodies. The signed-in Author can erase a Share from the Instance's own pages, even if it was deleted before. Deleting only hides a Share.
_Avoid_: Purge, wipe, hard delete

**Ticket**:
A sealed, hour-long permission to read one Version of a Gated Site's files, issued after the Worker verifies the reader’s sign-in and permission for that Share. Each file read checks that permission again.
_Avoid_: Signed URL, capability, session

**Tags**:
The key and value labels a Publisher puts on a Share so it can find that Share again.
_Avoid_: Metadata, labels, attributes

**Instance**:
One deployment of htmlgate, living in a single Host and serving its own Shares.
_Avoid_: Server, tenant, site, install

**Host**:
The cloud provider account an Instance lives in.
_Avoid_: Provider, cloud, backend

**Operator**:
The person who sets up and configures an Instance in a Host they control.
_Avoid_: Admin, owner, user

**Author**:
The person a Share belongs to.
_Avoid_: Owner, account, member, user

**Publisher**:
An agent or command-line client that creates and updates Shares on an Instance for one Author.
_Avoid_: Agent, client, uploader, user

**Token**:
The secret a Publisher sends on every request, issued to one Author.
_Avoid_: Key, API key, password

**Viewer**:
A person who opens a Share.
_Avoid_: Reader, visitor, user

**Allowlist**:
The people an Operator has named who may sign in to an Instance and open its Gated Shares.
_Avoid_: Whitelist, access list, members

**Gated Share**:
A Share that only a person on the Allowlist can open, after signing in. Every Share starts gated.
_Avoid_: Locked share

**Private Share**:
A Share only its signed-in Author can open.

**Restricted Share**:
A Share its Author and the signed-in recipients named on that Share can open.

**Public Share**:
A Share that anyone holding its URL can open without signing in. Public visibility applies to every retained Version and every later Version while the Share stays public.
_Avoid_: Open share, unlisted share

## On pt-BR pages

An Instance set to `"language": "pt-BR"` shows these words on its pages. The landing uses the same ones.

| Term | pt-BR |
|---|---|
| Share | Share |
| Version | Versão |
| Instance | Instância |
| Author | autor |
| Publisher | publicador |
| Token | token |
| Allowlist | lista de acesso |
| Gated | Fechado |
| Public | Público |
| Site | site |
| Expiry | expiração (on pages: "Expira em") |
| Erase | eliminar (on pages: "Eliminar de vez") |
| Ticket | tíquete |
