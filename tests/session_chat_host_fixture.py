"""Antigravity's explicit ACP native API fixture for actual Logonomic."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shlex
import subprocess
import sys


support = Path(sys.argv[sys.argv.index("--support-directory") + 1]).resolve(strict=True)
sys.path.insert(0, str(support))
from provider_chat_peer import assistant_text, Native_owner, parse_arguments, read_records, run_peer, selected_node


def main():
    options = parse_arguments("agy")
    root = options.directory
    manifest = json.loads((options.package_directory / "logonomic-cli-addon.json").read_text())
    if manifest["package_id"] != "logonomic.cli.agy":
        raise ValueError("Antigravity's host fixture requires the exported Antigravity package")
    for name in ("bin", "profile", "workspace"):
        (root / name).mkdir(mode=0o700)
    node = selected_node()
    source = Path(__file__).resolve().parent
    launcher = root / "bin/agy"
    # Antigravity preparation probes an actual native image. Cache this small
    # fixture shim in the same runner compiler cache as the application.
    with (root / "launcher-build.log").open("w") as log:
        subprocess.run(["ccache", "clang", "-O2", "-c", str(source / "support/agy_chat_host_launcher.c"),
                        "-o", str(root / "launcher.o")], stdout=log, stderr=subprocess.STDOUT, check=True, timeout=8)
        subprocess.run(["clang", str(root / "launcher.o"), "-o", str(launcher)],
                       stdout=log, stderr=subprocess.STDOUT, check=True, timeout=8)
    expected = {"prompt": f"LOGONOMIC_PROVIDER_CHAT_INPUT_{options.fixture_id}",
        "assistant_text": assistant_text(options.fixture_id), "native_session_id": "native-acp-session",
        "interactions": [{"kind": "approval", "title": "Write fixture file", "decision_id": "reject-once",
                          "disposition": "uncertain"}]}
    journal = root / "native-events.jsonl"
    configuration = root / "configuration.json"
    configuration.write_text(json.dumps({"expected": expected}) + "\n")
    owner = Native_owner(options, node, "agy_acp_chat.mjs", ("agy_acp_chat.mjs", "session_chat_native_endpoint.mjs"))

    def records():
        values = read_records(journal)
        starts = [value for value in values if value.get("event") == "started"]
        assert len(starts) == 1 and starts[0]["native_session_id"] == "native-acp-session", starts
        initialized = [value for value in values if value.get("method") == "initialize"]
        created = [value for value in values if value.get("method") == "session/new"]
        assert len(initialized) == 1 and len(created) == 1, values
        assert initialized[0]["params"] == {"protocolVersion": 1, "clientCapabilities": {},
            "clientInfo": {"name": "logonomic", "title": "Logonomic", "version": "1.0.0"}}, initialized
        assert created[0]["params"] == {"cwd": str(root / "workspace"), "mcpServers": []}, created
        allowed = {"initialize", "session/new", "session/prompt"}
        assert all(value.get("method") in allowed for value in values if "method" in value), values
        return values, starts[0]

    def assert_scenario(request):
        values, started = records()
        stage = request["stage"]
        if stage == "opened":
            owner.capture(started["pid"])
            assert owner.helper["argv"][-2:] == [str(launcher), "acp"], owner.helper
        elif stage == "native_loss":
            return owner.lose_native()
        elif stage in ("reopened", "complete"):
            owner.assert_live()
        elif stage != "retired":
            raise AssertionError("Unknown explicit ACP checkpoint")
        prompts = [value for value in values if value.get("method") == "session/prompt"]
        answers = [value for value in values if value.get("id") == 700]
        assert len(prompts) == (1 if stage in ("reopened", "complete") else 0), prompts
        if prompts:
            assert prompts[0]["params"] == {"sessionId": "native-acp-session",
                "prompt": [{"type": "text", "text": expected["prompt"]}]}, prompts
        if stage == "complete":
            assert len(answers) == 1 and answers[0]["result"] == {
                "outcome": {"outcome": "selected", "optionId": "reject-once"}}, answers
        else:
            assert not answers, answers
        assert request["selected_conversation"] == "native-acp-session", request
        return {"proof_kind": "native-api-fixture", "native_session_count": 1,
                "native_prompt_count": len(prompts), "native_permission_count": len(answers), "owner": owner.evidence()}

    def finish(_request):
        values, _started = records()
        exits = [value for value in values if value.get("event") == "exit"]
        assert len(exits) == 1, exits
        if options.lifecycle == "normal_quit":
            # Ordinary terminal custody may signal its tree before stdin reaches EOF.
            assert any(value.get("event") == "stdin_closed" for value in values) or (
                exits[0].get("code") == 143 and
                {"event": "signal", "signal": "SIGTERM"} in values), values
        return {**owner.assert_stopped(), "native_exit": exits[0],
                "native_signals": [value for value in values if value.get("event") == "signal"]}

    ready = {"scenario": "explicit_native_chat", "lifecycle": options.lifecycle,
        "launcher": {"runner_key": "direct", "script_body": shlex.quote(str(launcher)) + " acp",
            "environment": {"PATH": os.pathsep.join([str(root / "bin"), str(node.parent), "/usr/bin", "/bin"]),
                "AGY_CHAT_HOST_NODE": str(node), "AGY_CHAT_HOST_PEER": str(source / "agy_acp_chat_tests.mjs"),
                "AGY_CHAT_HOST_JOURNAL": str(journal), "AGY_CHAT_HOST_CONFIGURATION": str(configuration)}},
        "working_directory": str(root / "workspace"), "expected": expected}
    return run_peer("agy", options, ready, assert_scenario, finish, owner.cleanup)


if __name__ == "__main__":
    raise SystemExit(main())
