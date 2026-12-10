# Live Antigravity chat modes

The package declares `session-chat@2` for a launcher that explicitly selects
`agy acp`. Logonomic owns the original ACP launch and its one native session.
The ordinary `agy` launcher remains the interactive Antigravity terminal.

## Choose the presentation at launch

For Logonomic's renderer, save a literal launcher such as `agy acp`, using the
same account environment, working directory and supported native options you
intend to use. Node.js must be available as `node` in that launch environment.
Antigravity uses its own cached authentication and settings. If sign-in is
needed, complete native `agy acp --login` separately; the bridge does not select
an authentication method, read credentials or change permission settings.

The managed ACP launch requires Antigravity **1.5.28 or newer**. The official
1.5.28 release fixes ACP startup resuming unrelated interrupted conversations;
that older behavior cannot satisfy the explicit new-session ownership contract.
This is a lower compatibility boundary, not a ceiling on newer releases. The
runtime still negotiates protocol version 1 rather than assuming compatibility
from the version alone.

Launch that saved entry, open Chat and choose its live Antigravity conversation.
The original runtime is an ACP process. The terminal/chat toggle refers to that
same runtime: the terminal contains process status and native diagnostics, while
Chat supplies conversation input. It is not a second interactive TUI. Closing
the chat view keeps the native session running; reopening selects the same live
ID with a new subscription. Closing the terminal stops the managed process.

The initial-message launch feature, when requested by Logonomic, submits the
given text verbatim as the first `session/prompt` on that newly created session.
It does not insert a different prompt or resume a saved conversation.

An unavailable Node executable, missing managed asset, ambiguous shell launcher
or non-session command such as `agy acp --login` leaves the original command
unchanged and withholds chat. The known incompatible older ACP runtime instead
fails managed launch preparation with an explicit update-required reason.
Normal terminal launch and account choices are preserved. ACP launches do not
claim the TUI hook, lifecycle or coordination delivery features.

## Continue an existing native terminal

Antigravity's own [Remote Control](https://antigravity.google/docs/remote-control/)
is the supported option for an already running TUI. Enter `/remote-control` in
that terminal and open the active-conversation URL it prints, signed into the
same Google account. Google's web UI shares the live messages, tools, approvals
and questions with the original terminal. `/remote-control off` disconnects the
web presentation while preserving the TUI; ending the TUI ends its tunnel.

Remote Control is Google's renderer. The package does not scrape its URL,
automate sign-in, embed its authenticated website or claim it as a Logonomic
chat connection. Starting ACP does not attach to that existing TUI conversation.

## Content and operations

| Surface | Explicit ACP support |
|---|---|
| Human input | Ordered text blocks sent to native `session/prompt` |
| Assistant output | Streamed text, Markdown and reasoning chunks; native message IDs retained in the projection mapping |
| Tools | Native tool-call identities, status, arguments, content and structured output; large JSON uses the shared bounded resource route |
| Permissions | Native `session/request_permission` option IDs and labels; selected options or native cancellation returned as typed ACP responses |
| Images, audio, video, generic files | Not advertised as rendering or input features in this slice |
| Forms, questions, URLs and Apps | No response or app-action authority advertised |
| Saved conversations | No list/load/resume/fork operation; discovery exposes only this launch's live native session |

Antigravity may advertise broader ACP capabilities than this package implements.
Those native advertisements do not enable unsupported Logonomic controls. The
client truthfully identifies itself as Logonomic. Availability of models to
named editors is not obtained by impersonating another client.

A completed `session/prompt` result is the native admission receipt. If the
transport or operation deadline interrupts that receipt, dispatch remains
uncertain and is not retried automatically. The native operation may still
finish and provide a late receipt.

ACP permission responses have no response-to-response acknowledgement. Writing
an answer, seeing a subsequent tool update or observing request withdrawal does
not establish who won a permission race. The bridge therefore reports such an
answer as uncertain, disables duplicate response authority, and removes the
request when native progress or completion withdraws it. Answers are never
converted into ordinary prompt text.

Native transport loss, process closure or invalid source state permanently
retires the selection. The bridge does not reconnect, manufacture a replacement
session, read a transcript to rebuild authority or scrape terminal output. The
shared endpoint owns bounded projection, exact event ordering, operation replay,
resource reads and view lifetime. Closing a view detaches only that view.

## Evidence boundary

The official Linux x86_64 **1.5.28** archive was verified against its release
asset's SHA-256. Baseline execution established the real `acp` stdio entry point,
protocol version 1 initialization using truthful Logonomic client metadata,
one native `session/new`, streamed native text with a step-keyed message ID and
a final `session/prompt` stop reason. The model endpoint was an isolated
loopback Gemini fixture with a test-only API key; no user account or subscription
was used. The production client does not call `authenticate`, and the baseline
also completed with native configuration alone and no such call.

Those observations establish the native protocol oracle, not packaged adapter,
host or renderer qualification. `agy_acp_chat_tests` is an independent protocol
fixture; `agy_provider_tests` covers launch preparation and normal-launch
preservation. Package validation and actual-host explicit-mode verification have
their own evidence. The observed native version is provenance; its known older
startup incompatibility separately justifies the minimum above.

## Primary references

- [Official ACP setup](https://antigravity.google/docs/cli/acp/).
- [Official ACP features, authentication and session ownership](https://antigravity.google/docs/ide/extensions/acp/).
- [Official Remote Control](https://antigravity.google/docs/remote-control/).
- [ACP prompt-turn protocol](https://agentclientprotocol.com/protocol/v1/prompt-turn).
- [ACP native tools and permission requests](https://agentclientprotocol.com/protocol/v1/tool-calls).
- [ACP request cancellation](https://agentclientprotocol.com/protocol/v1/cancellation).
- [Official 1.5.28 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.28).

The [existing native conversation contract](native_conversation_contract.md)
continues to describe the normal terminal's selection and status observations.
Those observations do not grant chat input authority over that terminal.
