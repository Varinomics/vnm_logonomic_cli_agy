# Live session chat boundary

This package does not advertise `session-chat@2`. Its supported interactive
launch remains the native Antigravity terminal. Lifecycle, model, permission
attention and read-only history observations do not establish an interactive
chat connection to that terminal's running conversation.

## Native interfaces

The public interfaces have different ownership boundaries:

| Interface | Available evidence or operation | Boundary for live chat |
|---|---|---|
| Lifecycle hooks | Session, invocation and tool metadata; bounded additional context at a hook | No streaming answer callback or input operation for an idle running terminal |
| Owned native selection log | The selected root conversation identity | No content stream, live conversation lease or input operation |
| `statusLine` | Display state, including whether tool confirmation is pending | No native permission request identity or answer operation |
| `agy acp` | JSON-RPC agent owned by the ACP client; saved CLI conversations can be listed and resumed | Starting an ACP subprocess and resuming a saved conversation does not establish attachment to the original TUI runtime |
| Headless streaming JSON | Structured input and output for a print-mode invocation | A different execution mode from the original interactive terminal |

The [hook contract](https://antigravity.google/docs/hooks/) defines callbacks at
session, invocation and tool boundaries. The package's existing
[native conversation contract](native_conversation_contract.md) describes the
selection and status-line observations. Neither supplies the continuous native
content and same-runtime input authority required by live chat.

The [ACP guide](https://antigravity.google/docs/cli/acp/) starts an agent
subprocess over stdin/stdout. Sharing the CLI conversation store permits saved
conversation resume; it is not evidence that two presentations operate on one
live TUI execution. The [headless guide](https://antigravity.google/docs/cli/headless/)
likewise scopes streaming JSON to print mode. Replacing the terminal with one
of these modes would change the launch contract.

For permission responses specifically, the upstream collaborator's
[technical clarification](https://github.com/google-antigravity/antigravity-cli/issues/2053)
states that another local app has no supported API or hook for receiving and
answering dialogs belonging to an Antigravity-started CLI or App session.
ACP permission requests belong to the ACP client's sessions. `PreToolUse`
cannot answer a dialog already active in the terminal, and the local language
server is an internal interface. The package therefore supplies no rich-chat
permission response, question, form, attachment or App-action authority.

## Evidence and support condition

The official Linux x86_64 CLI archive for **1.5.27** was checked against its
installer manifest's SHA-512. Executing that binary's `--version` and
`acp --help` confirmed the version and the stdio-server entry point. Those
commands did not exercise an interactive conversation, model response,
packaged adapter, Logonomic host or renderer. Public documentation and the
upstream technical clarification establish the interface boundary; help output
alone does not prove that an undocumented interface is absent.

A supported integration needs an attachment interface for an already-running
interactive conversation: native content events, an immutable live binding,
closure notification and text dispatch checked against that binding. Native
permission or other structured response operations can be enabled only when
that interface also exposes their original request identities and withdrawal.
A supported in-process extension with equivalent authority would also qualify.
Until such a surface is established, transcript polling, terminal scraping and
another ACP or headless conversation cannot supply `session-chat@2`.

The observed version records evidence, not an upper compatibility limit. A
future native interface should be qualified against the shared chat contract
before the package declares the capability.
