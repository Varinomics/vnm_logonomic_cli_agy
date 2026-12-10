import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const nonce = () => randomBytes(16).toString("hex");
const here = fileURLToPath(import.meta.url);

// This peer is an independent ACP oracle. It is not a native qualification and
// is also usable by an actual-host explicit-mode fixture through a native shim.
async function peer()
{
    const journal = process.argv[3];
    const log = value => appendFileSync(journal, `${JSON.stringify(value)}\n`);
    const host_path = process.env.AGY_CHAT_HOST_CONFIGURATION;
    const host = host_path ? JSON.parse(readFileSync(host_path, "utf8")) : undefined;
    if (host) {
        log({ event: "started", pid: process.pid, native_session_id: "native-acp-session" });
        process.once("SIGTERM", () => { log({ event: "signal", signal: "SIGTERM" }); process.exit(143); });
        process.once("exit", code => log({ event: "exit", code }));
    }
    const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
    const update = value => send({ method: "session/update", params: { sessionId: "native-acp-session", update: value } });
    let turns = 0;
    let current;
    let initialized = false;
    let created = false;
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
        const request = JSON.parse(line);
        log(request);
        assert.equal(request.jsonrpc, "2.0");
        if (request.method === "initialize") {
            assert.equal(initialized, false);
            assert.deepEqual(request.params, { protocolVersion: 1, clientCapabilities: {},
                clientInfo: { name: "logonomic", title: "Logonomic", version: "1.0.0" } });
            initialized = true;
            send({ id: request.id, result: { protocolVersion: 1, agentInfo: { name: "Independent ACP peer", version: "1" },
                agentCapabilities: { promptCapabilities: { image: true, audio: true }, loadSession: true } } });
        }
        else
        if (request.method === "session/new") {
            assert.equal(initialized, true);
            assert.equal(created, false);
            assert.equal(isAbsolute(request.params.cwd), true);
            assert.deepEqual(request.params.mcpServers, []);
            created = true;
            send({ id: request.id, result: { sessionId: "native-acp-session" } });
        }
        else
        if (request.method === "session/prompt") {
            assert.equal(created, true);
            assert.equal(request.params.sessionId, "native-acp-session");
            assert.equal(current, undefined);
            current = request.id;
            ++turns;
            if (request.params.prompt[0]?.text === "hold") {
                update({ sessionUpdate: "agent_message_chunk", messageId: "step-hold", content: { type: "text", text: "Holding native turn" } });
                continue;
            }
            assert.deepEqual(request.params.prompt, host ? [{ type: "text", text: host.expected.prompt }] :
                [{ type: "text", text: "hello **ACP**" }, { type: "text", text: "second block" }]);
            assert.equal(turns, 1);
            update({ sessionUpdate: "agent_thought_chunk", messageId: "step-1", content: { type: "text", text: "Native reasoning" } });
            const text = host?.expected.assistant_text ?? "## Native reply\n\n```mermaid\nflowchart TD\n  A-->B\n```";
            const split = host ? Math.floor(text.length / 2) : "## Native reply\n\n".length;
            update({ sessionUpdate: "agent_message_chunk", messageId: "step-2", content: { type: "text", text: text.slice(0, split) } });
            update({ sessionUpdate: "agent_message_chunk", messageId: "step-2", content: { type: "text", text: text.slice(split) } });
            update({ sessionUpdate: "tool_call", toolCallId: "native-tool", title: "Write fixture file", kind: "edit",
                status: "pending", rawInput: { path: "fixture.txt", text: "hello" } });
            send({ id: 700, method: "session/request_permission", params: { sessionId: "native-acp-session",
                toolCall: { toolCallId: "native-tool", title: "Write fixture file", kind: "edit", status: "pending",
                    rawInput: { path: "fixture.txt", text: "hello" } },
                options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject-once", name: "Reject once", kind: "reject_once" }] } });
        }
        else
        if (request.id === 700) {
            assert.deepEqual(request.result, { outcome: { outcome: "selected", optionId: "reject-once" } });
            update({ sessionUpdate: "tool_call_update", toolCallId: "native-tool", status: "failed",
                rawOutput: { permission: "denied", detail: "x".repeat(20000) },
                content: [{ type: "content", content: { type: "text", text: "Native permission denied" } }] });
            send({ id: current, result: { stopReason: "end_turn" } });
            current = undefined;
        }
        else
        if (request.method === "session/cancel") {
            assert.equal(request.params.sessionId, "native-acp-session");
            if (current) send({ id: current, result: { stopReason: "cancelled" } });
            current = undefined;
        }
        else {
            assert.fail(`Unexpected native operation: ${request.method}`);
        }
    }
    log({ event: "stdin_closed", turns });
}

class Stream
{
    constructor(registration, operation, payload)
    {
        this.frames = [];
        this.waiters = [];
        this.socket = createConnection({ host: "127.0.0.1", port: registration.port });
        this.socket.setEncoding("utf8");
        this.socket.on("error", error => {
            for (const waiter of this.waiters.splice(0)) waiter.reject(error);
        });
        this.socket.once("close", () => {
            this.closed = true;
            for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("fixture transport closed"));
        });
        let input = "";
        this.socket.on("data", chunk => {
            input += chunk;
            let end;
            while ((end = input.indexOf("\n")) >= 0) {
                const frame = JSON.parse(input.slice(0, end));
                input = input.slice(end + 1);
                this.frames.push(frame);
                for (const waiter of [...this.waiters]) {
                    if (waiter.predicate(frame)) {
                        this.waiters.splice(this.waiters.indexOf(waiter), 1);
                        waiter.resolve(frame);
                    }
                }
            }
        });
        this.socket.once("connect", () => this.socket.write(`${JSON.stringify({ ...registration, version: 2,
            operation, provider_session_id: "", transition_nonce: "", payload })}\n`));
    }

    wait(predicate)
    {
        const prior = this.frames.find(predicate);
        if (prior) return Promise.resolve(prior);
        if (this.closed) return Promise.reject(new Error("fixture transport closed"));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("fixture event deadline")), 10000);
            this.waiters.push({ predicate, resolve(value) { clearTimeout(timer); resolve(value); },
                reject(error) { clearTimeout(timer); reject(error); } });
        });
    }

    close() { this.socket.destroy(); }
}

async function call(registration, operation, payload)
{
    const stream = new Stream(registration, operation, payload);
    try { return (await stream.wait(frame => frame.result !== undefined)).result; }
    finally { stream.close(); }
}

async function contracts()
{
    const asset = resolve(process.argv[2]);
    const { start_acp_chat } = await import(pathToFileURL(asset));
    const directory = await mkdtemp(join(tmpdir(), "agy-acp-contract-"));
    const registration_file = join(directory, "registration.json");
    const journal = join(directory, "peer.jsonl");
    const streams = [];
    let runtime;
    let ready;
    const readiness = new Promise(resolve => { ready = resolve; });
    try {
        runtime = await start_acp_chat({ registration_file, command: process.env.LOGONOMIC_PROVIDER_CHAT_NODE_EXECUTABLE || process.execPath,
            arguments: [here, "--peer", journal],
            cwd: directory, status(message) { if (message.includes("is ready")) ready(); } });
        await Promise.race([readiness, delay(10000).then(() => { throw new Error("fixture startup deadline"); })]);
        const registration = JSON.parse(await readFile(registration_file, "utf8"));
        const listed = await call(registration, "chat-list", { cursor: "", limit: 32 });
        assert.deepEqual(listed, { available: true, candidates: [{ id: "native-acp-session", title: "Antigravity ACP" }], cursor: "", more: false });
        assert.equal((await call(registration, "chat-open", { stream_id: nonce(), conversation_id: "unrelated" })).available, false);
        const first_id = nonce();
        const first = new Stream(registration, "chat-open", { stream_id: first_id, conversation_id: "native-acp-session" });
        streams.push(first);
        const opened = (await first.wait(frame => frame.result)).result;
        assert.equal(opened.input_available, true);
        assert.equal(opened.features.find(item => item.id === "approval").available, true);
        assert.equal(opened.features.find(item => item.id === "input_image").available, false);
        assert.equal(opened.features.find(item => item.id === "widgets").available, false);
        const submit = { stream_id: first_id, operation_id: nonce(),
            inputs: [{ kind: "text", text: "hello **ACP**" }, { kind: "text", text: "second block" }] };
        const submitted = call(registration, "chat-submit", submit);
        const permission_frame = await first.wait(frame => frame.changes?.some(change => change.kind === "request_upsert"));
        const permission = permission_frame.changes.find(change => change.kind === "request_upsert").request;
        assert.deepEqual(permission.data.decisions, [{ id: "allow-once", label: "Allow once", value: "allow-once" },
            { id: "reject-once", label: "Reject once", value: "reject-once" }]);
        assert.equal(permission_frame.state.input_available, false);
        first.close();
        await delay(20);
        assert.equal((await call(registration, "chat-respond", { stream_id: first_id, operation_id: nonce(),
            request_id: permission.id, revision: permission.revision, kind: "answer", response: { decision: "reject-once" } })).disposition,
        "unavailable");

        const second_id = nonce();
        const second = new Stream(registration, "chat-open", { stream_id: second_id, conversation_id: "native-acp-session" });
        streams.push(second);
        assert.equal((await second.wait(frame => frame.result)).result.input_available, false);
        const pending = (await second.wait(frame => frame.changes?.some(change => change.kind === "request_upsert")))
            .changes.find(change => change.kind === "request_upsert").request;
        const answer = { stream_id: second_id, operation_id: nonce(), request_id: pending.id, revision: pending.revision,
            kind: "answer", response: { decision: "reject-once" } };
        assert.equal((await call(registration, "chat-respond", { ...answer, operation_id: nonce(), revision: pending.revision + 1 }))
            .disposition, "unavailable");
        const answered = await call(registration, "chat-respond", answer);
        assert.deepEqual(answered, { disposition: "uncertain", reason: "agy_acp_permission_result_unconfirmed" });
        assert.deepEqual(await call(registration, "chat-respond", answer), answered);
        assert.deepEqual(await submitted, { disposition: "accepted", data: {} });
        assert.equal((await call(registration, "chat-submit", submit)).disposition, "accepted");
        assert.equal((await call(registration, "chat-submit", { ...submit, inputs: [{ kind: "text", text: "different" }] }))
            .disposition, "rejected");
        await second.wait(frame => frame.changes?.some(change => change.kind === "request_remove" && change.id === pending.id));
        const resource_frame = await second.wait(frame => frame.changes?.some(change => change.record?.kind === "tool_result" && change.record.data_resource));
        const reference = resource_frame.changes.find(change => change.record?.kind === "tool_result" && change.record.data_resource).record.data_resource;
        const resource = await call(registration, "chat-resource", { stream_id: second_id, resource_id: reference.id,
            version: reference.version, offset: 0, max_bytes: 32768 });
        assert.equal(resource.eof, true);
        assert.equal(JSON.parse(Buffer.from(resource.bytes_base64, "base64").toString()).output.detail.length, 20000);
        const markdown = second.frames.flatMap(frame => frame.changes ?? []).filter(change => change.record?.kind === "markdown")
            .map(change => change.record.text);
        assert.ok(markdown.some(text => text.includes("## Native reply") && text.includes("```mermaid")));
        assert.ok(second.frames.flatMap(frame => frame.changes ?? []).some(change => change.record?.kind === "reasoning"));
        second.close();

        const third_id = nonce();
        const third = new Stream(registration, "chat-open", { stream_id: third_id, conversation_id: "native-acp-session" });
        streams.push(third);
        assert.equal((await third.wait(frame => frame.result)).result.input_available, true);
        const held = call(registration, "chat-submit", { stream_id: third_id, operation_id: nonce(), inputs: [{ kind: "text", text: "hold" }] });
        await third.wait(frame => frame.changes?.some(change => change.record?.text === "Holding native turn"));
        const stopping = runtime.close();
        await assert.rejects(held, /fixture transport closed/);
        await stopping;
        await assert.rejects(readFile(registration_file), { code: "ENOENT" });
        const events = (await readFile(journal, "utf8")).trim().split("\n").map(line => JSON.parse(line));
        assert.equal(events.filter(item => item.method === "session/new").length, 1);
        assert.equal(events.filter(item => item.method === "session/prompt").length, 2);
        assert.equal(events.filter(item => item.id === 700).length, 1);
        assert.equal(events.filter(item => item.method === "session/cancel").length, 1);
        assert.equal(events.at(-1).event, "stdin_closed");
        assert.ok(!events.some(item => ["authenticate", "session/load", "session/resume", "session/set_mode"].includes(item.method)));
        console.log("PASS: explicit ACP native protocol, permissions, replay, projection, resources and process custody");
    }
    finally {
        for (const stream of streams) stream.close();
        await runtime?.close();
        await rm(directory, { recursive: true, force: true });
    }
}

if (process.argv[2] === "--peer") await peer();
else await contracts();
