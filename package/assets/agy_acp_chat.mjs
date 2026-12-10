import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { Native_chat_projection, start_native_chat_endpoint } from "./session_chat_native_endpoint.mjs";

const max_bytes = 8 * 1024 * 1024;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const copy = value => JSON.parse(JSON.stringify(value));
const size = value => Buffer.byteLength(JSON.stringify(value));
const identity = value => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 256;
const rpc_id = value => typeof value === "string" || Number.isSafeInteger(value);
const key = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unavailable = reason => ({ disposition: "unavailable", reason });
const features = [
    ...["text", "markdown", "reasoning", "tools", "resources", "approval", "input_text"]
        .map(id => ({ id, available: true })),
    ...["image", "audio", "video", "file", "widgets", "choice", "form", "url", "input_image", "input_audio", "input_file"]
        .map(id => ({ id, available: false, reason: "agy_acp_native_route_unavailable" })),
];

/** One explicit ACP launch owns one new native session. No operation loads a
 * saved conversation, reconnects a lost process or replaces the selected ID. */
export async function start_acp_chat({ registration_file, command, arguments: args, initial_prompt,
    cwd = process.cwd(), status = message => process.stdout.write(`${message}\n`) })
{
    if (!isAbsolute(registration_file) || !isAbsolute(command) || !Array.isArray(args) ||
        !args.every(value => typeof value === "string") || !isAbsolute(cwd))
    {
        throw new Error("agy_acp_configuration_invalid");
    }
    let child;
    let endpoint;
    let session_id = "";
    let title = "Antigravity ACP";
    let live = true;
    let ready = false;
    let creating = false;
    let busy = false;
    let serial = 0;
    let turn = 0;
    let fallback_message = 0;
    let input = Buffer.alloc(0);
    let starting_timer;
    let stopping;
    let closed_resolve;
    const closed = new Promise(resolve => { closed_resolve = resolve; });
    const pending = new Map();
    const records = new Map();
    const permissions = new Map();
    const permission_ids = new Set();
    const views = new Set();
    let failure = "agy_acp_starting";

    function state()
    {
        const available = live && ready && !busy && permissions.size === 0;
        return { features, history_complete: ready, history_coverage: "retained_window", input_available: available,
            ...available ? {} : { input_reason: !live ? failure : !ready ? "agy_acp_starting" : "agy_acp_native_turn_pending" } };
    }

    function publish()
    {
        if (!live) {
            return;
        }
        const rows = [...records.values()];
        const requests = [...permissions.values()];
        if (rows.length > 16384 || requests.length > 128 || size([rows, requests]) > max_bytes) {
            void stop("agy_acp_retained_capacity");
            return;
        }
        for (const projection of views) {
            try {
                projection.publish(rows.map(row => projection.data({ ...row.record }, row.data)),
                    requests.map(held => projection.data({ id: held.id, kind: "approval", message_id: "", record_id: "", title: held.title,
                        prompt: held.title, response_available: !held.answered,
                        ...held.answered ? { response_reason: "agy_acp_permission_result_unconfirmed" } : {} },
                    { decisions: held.options.map(option => ({ id: option.optionId, label: option.name, value: option.optionId })),
                        detail: held.tool })), state());
            }
            catch {
                projection.fail("agy_acp_projection_unavailable");
            }
        }
    }

    function retire(reason)
    {
        if (!live) {
            return;
        }
        live = false;
        ready = false;
        failure = reason;
        clearTimeout(starting_timer);
        for (const projection of views) {
            projection.fail(reason);
        }
        views.clear();
        permissions.clear();
        for (const request of pending.values()) {
            request.reject(new Error(reason));
        }
        pending.clear();
    }

    function write(value)
    {
        const line = `${JSON.stringify(value)}\n`;
        if (!live || !child || child.stdin.destroyed || Buffer.byteLength(line) > max_bytes ||
            child.stdin.writableLength + Buffer.byteLength(line) > max_bytes)
        {
            throw new Error("agy_acp_transport_unavailable");
        }
        child.stdin.write(line, error => { if (error) void stop("agy_acp_transport_lost"); });
    }

    function request(method, params, operation)
    {
        if (pending.size >= 8) {
            return Promise.reject(new Error("agy_acp_request_capacity"));
        }
        const id = `logonomic:${++serial}`;
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            try {
                operation?.dispatched();
                write({ jsonrpc: "2.0", id, method, params });
            }
            catch (error) {
                pending.delete(id);
                reject(error);
            }
        });
    }

    function bind(id)
    {
        if (!identity(id) || (session_id && session_id !== id) || (!session_id && !creating)) {
            throw new Error("agy_acp_session_mismatch");
        }
        session_id = id;
    }

    function starting_deadline()
    {
        clearTimeout(starting_timer);
        if (!ready && [...permissions.values()].every(held => held.answered)) {
            starting_timer = setTimeout(() => { void stop("agy_acp_startup_timeout"); }, 30000);
            starting_timer.unref();
        }
    }

    function row(id, role, kind, message_id = id)
    {
        let held = records.get(id);
        if (!held) {
            held = { turn, data: {}, record: { id, message_id, turn_id: "", role, phase: "unknown",
                kind, revision: 1, state: "in_progress", label: "", text: "", tool_call_id: "", data: {} } };
            records.set(id, held);
        }
        return held;
    }

    function withdraw_permission(id)
    {
        const held = permissions.get(id);
        if (!held) return;
        if (!held.answered) {
            held.answered = true;
            write({ jsonrpc: "2.0", id: held.native_id, result: { outcome: { outcome: "cancelled" } } });
        }
        permissions.delete(id);
    }

    function update_tool(update)
    {
        if (!identity(update.toolCallId)) {
            throw new Error("agy_acp_tool_identity_invalid");
        }
        const id = key(["tool", update.toolCallId]);
        const held = row(id, "assistant", "tool_call");
        held.record.tool_call_id = update.toolCallId;
        if (typeof update.title === "string") held.record.label = update.title;
        for (const name of ["kind", "name", "locations", "rawInput", "rawOutput", "content", "status"]) {
            if (update[name] !== undefined && update[name] !== null) held.data[name] = copy(update[name]);
        }
        const native_state = held.data.status;
        held.record.state = native_state === "completed" ? "completed" : native_state === "failed" ? "failed" : "in_progress";
        if (held.data.rawOutput !== undefined || (Array.isArray(held.data.content) && held.data.content.length)) {
            const result = row(`${id}:result`, "tool", "tool_result", id);
            result.record.tool_call_id = update.toolCallId;
            result.record.label = held.record.label;
            result.record.state = held.record.state;
            result.data = { output: held.data.rawOutput ?? null, content: held.data.content ?? [], locations: held.data.locations ?? [] };
            result.record.text = (held.data.content ?? []).filter(item => item?.type === "content" && item.content?.type === "text")
                .map(item => item.content.text).filter(value => typeof value === "string").join("\n");
        }
        if (["in_progress", "completed", "failed"].includes(update.status)) {
            for (const [request_id, permission] of permissions) {
                if (permission.tool.toolCallId === update.toolCallId &&
                    (permission.answered || update.status === "completed" || update.status === "failed"))
                {
                    withdraw_permission(request_id);
                }
            }
        }
        ++fallback_message;
    }

    function update(params)
    {
        if (creating && !session_id) bind(params.sessionId);
        if (params.sessionId !== session_id || !object(params.update)) return;
        const message = params.update;
        const kind = message.sessionUpdate;
        if (["agent_message_chunk", "agent_thought_chunk", "user_message_chunk"].includes(kind)) {
            if (!object(message.content)) throw new Error("agy_acp_content_invalid");
            const role = kind === "user_message_chunk" ? "user" : "assistant";
            if (role === "user") {
                for (const [id, held] of records) {
                    if (held.turn === turn && held.local_input) records.delete(id);
                }
            }
            const native_id = identity(message.messageId) ? message.messageId : `turn:${turn}:message:${fallback_message}`;
            const message_id = key(["message", native_id]);
            const content_kind = kind === "agent_thought_chunk" ? "reasoning" : "markdown";
            const held = row(key([native_id, kind]), role, content_kind, message_id);
            if (message.content.type === "text" && typeof message.content.text === "string") {
                held.record.text += message.content.text;
            }
            else {
                // Unsupported media remains typed native content, without a
                // claim that it can be rendered or submitted by this slice.
                const extra = row(`content:${++serial}`, role, "tool_result", message_id);
                extra.data = { native_content: copy(message.content), unavailable_reason: "agy_acp_content_route_unavailable" };
            }
        }
        else
        if (kind === "tool_call" || kind === "tool_call_update") {
            update_tool(message);
        }
        else
        if (kind === "session_info_update" && typeof message.title === "string") {
            title = message.title.slice(0, 256) || "Antigravity ACP";
        }
        publish();
    }

    function permission(message)
    {
        const params = message.params;
        bind(params.sessionId);
        const options = params.options;
        const id = key(["permission", message.id]);
        if (!object(params.toolCall) || !identity(params.toolCall.toolCallId) || !Array.isArray(options) ||
            options.length === 0 || options.length > 32 || !options.every(option => object(option) &&
                identity(option.optionId) && typeof option.name === "string" && Buffer.byteLength(option.name) <= 1024) ||
            new Set(options.map(option => option.optionId)).size !== options.length || permission_ids.has(id) ||
            permission_ids.size >= 1024)
        {
            throw new Error("agy_acp_permission_invalid");
        }
        permission_ids.add(id);
        permissions.set(id, { id, native_id: message.id, tool: copy(params.toolCall), options: copy(options), answered: false,
            title: typeof params.toolCall.title === "string" ? params.toolCall.title : "Antigravity permission" });
        starting_deadline();
        publish();
    }

    function receive(message)
    {
        if (!object(message) || message.jsonrpc !== "2.0") throw new Error("agy_acp_frame_invalid");
        if (typeof message.method === "string") {
            if (!object(message.params)) throw new Error("agy_acp_frame_invalid");
            if (message.method === "session/update" && message.id === undefined) update(message.params);
            else
            if (message.method === "session/request_permission" && rpc_id(message.id)) permission(message);
            else
            if (message.method === "$/cancel_request" && message.id === undefined && rpc_id(message.params.requestId)) {
                withdraw_permission(key(["permission", message.params.requestId]));
                starting_deadline();
                publish();
            }
            else
            if (rpc_id(message.id)) {
                write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Client method unavailable" } });
            }
            return;
        }
        const held = pending.get(message.id);
        if (!held || (message.result === undefined) === (message.error === undefined)) {
            throw new Error("agy_acp_response_invalid");
        }
        pending.delete(message.id);
        held.resolve(message);
    }

    async function prompt(inputs, operation)
    {
        if (!live || !ready || busy || permissions.size) return unavailable("agy_acp_input_unavailable");
        if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every(part => object(part) && part.kind === "text" &&
            typeof part.text === "string") || inputs.reduce((total, part) => total + Buffer.byteLength(part.text), 0) > 49152)
        {
            return { disposition: "rejected", reason: "agy_acp_text_input_required" };
        }
        if (operation.signal?.aborted) return unavailable("agy_acp_input_cancelled");
        busy = true;
        ++turn;
        ++fallback_message;
        const submitted_turn = turn;
        for (const part of inputs) {
            const held = row(`input:${++serial}`, "user", "markdown");
            held.local_input = true;
            held.record.text = part.text;
        }
        publish();
        try {
            const response = await request("session/prompt", { sessionId: session_id,
                prompt: inputs.map(part => ({ type: "text", text: part.text })) }, operation);
            if (response.error === undefined && !identity(response.result?.stopReason)) {
                throw new Error("agy_acp_prompt_receipt_invalid");
            }
            const completed = response.error ? "failed" : response.result.stopReason === "cancelled" ? "cancelled" : "completed";
            for (const held of records.values()) {
                if (held.turn === submitted_turn && held.record.state === "in_progress" && held.record.kind !== "tool_call" &&
                    held.record.kind !== "tool_result") held.record.state = completed;
            }
            if (response.error) {
                const held = row(`error:${++serial}`, "system", "text");
                held.record.state = "failed";
                held.record.text = typeof response.error.message === "string" ? response.error.message : "Antigravity rejected the prompt.";
                held.data = { code: response.error.code };
            }
            for (const id of permissions.keys()) withdraw_permission(id);
            busy = false;
            publish();
            return response.error ? { disposition: "rejected", reason: "agy_acp_prompt_rejected" } :
                { disposition: "accepted", data: {} };
        }
        catch {
            void stop("agy_acp_prompt_receipt_lost");
            return { disposition: "uncertain", reason: "agy_acp_prompt_receipt_lost" };
        }
    }

    async function stop(reason = "agy_acp_process_closed")
    {
        if (stopping) return stopping;
        stopping = (async () => {
            if (live && session_id && busy) {
                try { write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: session_id } }); }
                catch { /* Teardown never needs another native session. */ }
            }
            if (live) {
                try { for (const id of permissions.keys()) withdraw_permission(id); }
                catch { /* EOF also retires a native request whose transport is lost. */ }
            }
            retire(reason);
            await endpoint?.close();
            if (child && child.exitCode === null && child.signalCode === null) {
                child.stdin.end();
                const terminate = setTimeout(() => child.kill("SIGTERM"), 1000);
                const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
                terminate.unref();
                kill.unref();
                await closed;
                clearTimeout(terminate);
                clearTimeout(kill);
            }
        })();
        return stopping;
    }

    endpoint = await start_native_chat_endpoint({ registration_file,
        list(payload, authority) {
            if (!live || !session_id || (authority.provider_session_id && authority.provider_session_id !== session_id)) {
                return { available: false, reason: failure };
            }
            return { available: true, candidates: payload.cursor ? [] : [{ id: session_id, title }], cursor: "", more: false };
        },
        open(payload, authority, emit) {
            if (!live || !session_id || payload.conversation_id !== session_id ||
                (authority.provider_session_id && authority.provider_session_id !== session_id))
            {
                return { result: { available: false, reason: "agy_acp_conversation_unavailable" } };
            }
            const projection = new Native_chat_projection(emit);
            views.add(projection);
            const readiness = state();
            publish();
            return { result: { available: true, stream_id: payload.stream_id, conversation_id: session_id, title,
                    features, input_available: readiness.input_available,
                    ...readiness.input_reason ? { input_reason: readiness.input_reason } : {} },
                close() { views.delete(projection); projection.close(); },
                read_resource: request => projection.read_resource(request),
                submit(request, operation) {
                    return projection.closed ? unavailable("agy_acp_view_closed") : prompt(request.inputs, operation);
                },
                respond(request, operation) {
                    const held = permissions.get(request.request_id);
                    const shown = projection.requests.get(request.request_id);
                    if (!live || projection.closed || !held || held.answered || !shown || shown.revision !== request.revision) {
                        return unavailable("agy_acp_request_withdrawn");
                    }
                    const option = request.kind === "answer" && object(request.response) ?
                        held.options.find(item => item.optionId === request.response.decision) : undefined;
                    if ((request.kind !== "answer" || !option) && request.kind !== "cancel") {
                        return { disposition: "rejected", reason: "agy_acp_permission_answer_invalid" };
                    }
                    operation.dispatched();
                    held.answered = true;
                    write({ jsonrpc: "2.0", id: held.native_id, result: { outcome: request.kind === "cancel" ?
                        { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId } } });
                    starting_deadline();
                    publish();
                    // ACP has no response-to-response acknowledgement. A write,
                    // subsequent tool update or withdrawal is not a winner receipt.
                    return { disposition: "uncertain", reason: "agy_acp_permission_result_unconfirmed" };
                },
            };
        },
    });
    status("Antigravity ACP is starting. Use Logonomic Chat for input; this terminal shows process status.");
    child = spawn(command, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stderr.pipe(process.stderr);
    child.stdin.on("error", () => { void stop("agy_acp_transport_lost"); });
    child.on("error", () => { retire("agy_acp_process_unavailable"); });
    child.once("close", (code, signal) => {
        closed_resolve({ code, signal });
        retire("agy_acp_process_closed");
        void endpoint.close();
    });
    child.stdout.on("data", chunk => {
        if (!live) return;
        try {
            input = Buffer.concat([input, chunk]);
            let end;
            while ((end = input.indexOf(10)) >= 0) {
                if (end > max_bytes) throw new Error("agy_acp_frame_capacity");
                const line = input.subarray(0, end);
                input = input.subarray(end + 1);
                receive(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)));
            }
            if (input.length > max_bytes) throw new Error("agy_acp_frame_capacity");
        }
        catch {
            void stop("agy_acp_protocol_lost");
        }
    });
    child.stdout.once("end", () => { void stop("agy_acp_transport_lost"); });
    starting_deadline();
    void (async () => {
        try {
            const initialized = await request("initialize", { protocolVersion: 1, clientCapabilities: {},
                clientInfo: { name: "logonomic", title: "Logonomic", version: "1.0.0" } });
            if (initialized.error || initialized.result?.protocolVersion !== 1) throw new Error("agy_acp_protocol_unavailable");
            creating = true;
            const created = await request("session/new", { cwd, mcpServers: [] });
            if (created.error) throw new Error("agy_acp_session_unavailable");
            bind(created.result?.sessionId);
            creating = false;
            ready = true;
            clearTimeout(starting_timer);
            status("Antigravity ACP is ready in Logonomic Chat. Closing the chat view keeps this native session running.");
            publish();
            if (typeof initial_prompt === "string") {
                await prompt([{ kind: "text", text: initial_prompt }], { dispatched() {} });
            }
        }
        catch {
            status("Antigravity ACP could not start this chat session. Check native sign-in and the selected launch command.");
            await stop("agy_acp_startup_unavailable");
        }
    })();
    return { close: stop, closed };
}

async function main()
{
    const args = process.argv.slice(2);
    if (args.shift() !== "--registration") throw new Error("agy_acp_arguments_invalid");
    const registration_file = args.shift();
    let initial_prompt;
    if (args[0] === "--initial-prompt") {
        args.shift();
        initial_prompt = args.shift();
    }
    if (args.shift() !== "--") throw new Error("agy_acp_arguments_invalid");
    const command = args.shift();
    const runtime = await start_acp_chat({ registration_file, command, arguments: args, initial_prompt });
    const close = () => { void runtime.close(); };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    process.stdin.once("end", close);
    process.stdin.resume();
    const result = await runtime.closed;
    process.stdin.pause();
    process.exitCode = Number.isInteger(result.code) ? result.code : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    main().catch(() => {
        process.stderr.write("Antigravity ACP chat could not start.\n");
        process.exitCode = 1;
    });
}
