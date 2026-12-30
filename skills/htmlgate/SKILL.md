---
name: htmlgate
description: Publish an HTML page, or a static site from a folder or a zip, as a Share on the user's own htmlgate Instance and return its URL. Use when the user asks to publish, share or host an HTML page, site, report or explainer on their htmlgate, or to change when a Share expires or who can open it.
---

# Publishing to htmlgate

`htmlgate --help` lists the commands. This is what it does not say.

- **Signing in is the user's part.** `htmlgate status` exits 0 when you can publish. Otherwise ask the user to run `htmlgate login <instance-url>` themselves. Never ask for a token in chat, print one, or pass one as an argument.
- **A new Share is not public.** It opens to the people on the Instance's Allowlist, or only to the user where the Instance is set up that way. For someone in particular: `htmlgate settings <slug> --visibility restricted --email <address>`.
- **Make a Share public only when the user asks for that Share.** First tell them that every Version it keeps opens to anyone with the link, and later ones too. To show only the current content, publish it as a new Share and make that one public.
- **Publish again to the same URL** with `--slug <slug>`, or `--key <name>` from the first publish on. The new Version keeps the Share's audience, so check that first with `htmlgate settings <slug>`.
- **A Share expires,** by default 30 days after its latest publish. If the user wants it kept, ask which date, or `never`; do not choose for them.
- **It runs in a sandbox.** Scripts run. Forms, `alert()`, downloads, cookies and storage do not work.
- **One page is one file** of at most 2 MiB, with its CSS and data inside. With more files, publish the folder: `index.html` at its top, relative links only, no name starting with a dot.
- **Its scripts can send what it contains anywhere.** Leave out anything the user would not want its readers to see.
- **`htmlgate delete` hides a Share, and no command brings it back.** Only the user can erase it, on their Instance.
