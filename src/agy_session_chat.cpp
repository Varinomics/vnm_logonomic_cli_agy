#include "agy_session_chat.h"
#include "agy_launcher.h"

#include <logonomic_cli_addon/ids.h>
#include <logonomic_cli_addon/launcher_utilities.h>
#include <logonomic_cli_addon/package_source.h>
#include <logonomic_cli_addon/session_chat_native_bridge.h>

#include <algorithm>
#include <cstdlib>
#include <filesystem>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>

namespace agy {
namespace addon = logonomic::cli_addon;

bool prepare_session_chat(
    const addon::Prepare_request& request,
    addon::Launch_patch& patch,
    addon::Invocation_context& context,
    std::chrono::steady_clock::time_point started)
{
    if (request.session_chat) {
        patch.session_chat = addon::Session_chat_preparation{
            false, addon::Json_value::object(), "agy_chat_requires_explicit_acp_launcher"};
    }
    const auto command = recognize_launcher(request.launcher.script_body, request.launcher.runner_key);
    if (!command || command->arguments.empty() || command->arguments.front() != "acp") {
        return false;
    }

    // Even an unavailable ACP chat launch keeps its native command. It must not
    // acquire the terminal hooks, selection observer or their feature authority.
    patch.disposition = addon::Launch_disposition{false, false, false};
    if (!request.session_chat) {
        if (request.initial_prompt) {
            context.fail(addon::Result_status::UNAVAILABLE, addon::reason::k_initial_prompt_unavailable,
                "agy_acp_chat_contract_unavailable");
        }
        else {
            context.succeed(addon::encode_launch_patch(patch, 3));
        }
        return true;
    }
    const auto unavailable = [&](const char* reason) {
        patch.session_chat = addon::Session_chat_preparation{false, addon::Json_value::object(), reason};
        if (request.initial_prompt) {
            context.fail(addon::Result_status::UNAVAILABLE, addon::reason::k_initial_prompt_unavailable, reason);
        }
        else {
            context.succeed(addon::encode_launch_patch(patch, 3));
        }
        return true;
    };
    if (!request.launch_environment || !command->sole_command) {
        return unavailable("agy_acp_launcher_unavailable");
    }
    const auto& environment = *request.launch_environment;
    const auto literal = addon::literal_launcher_invocation(request.launcher, environment.platform_id,
        std::span<const std::string>(request.launcher_argv));
    const bool windows = environment.platform_id == "windows-x86_64";
    if (!literal || literal->argv.size() < 2 || literal->argv.front() != command->program || literal->argv[1] != "acp" ||
        !std::all_of(command->environment.begin(), command->environment.end(),
            [windows](const auto& assignment) { return literal_assignment(assignment.second, windows); }))
    {
        return unavailable("agy_acp_launcher_not_literal");
    }
    // Recognition selects the provider and preserves its environment evidence.
    // Only the SDK's host-validated literal words supply native argument values.
    const auto native_arguments = std::span<const std::string>(literal->argv).subspan(1);
    for (const auto& argument : native_arguments) {
        const auto name = argument.substr(0, argument.find('='));
        if (name == "--login" || name == "--help" || name == "-h" || name == "--worker") {
            return unavailable("agy_acp_non_session_invocation");
        }
    }
    for (const auto* asset : {"assets/agy_acp_chat.mjs", "assets/session_chat_native_endpoint.mjs"}) {
        if (std::find(request.declared_assets.begin(), request.declared_assets.end(), asset) == request.declared_assets.end()) {
            return unavailable("agy_acp_assets_unavailable");
        }
    }
#ifdef _WIN32
    const auto* scratch = _wgetenv(L"LOGONOMIC_ADDON_SCRATCH_DIR");
    const auto scratch_path = scratch ? std::filesystem::path(scratch) : std::filesystem::path{};
#else
    const auto* scratch = std::getenv("LOGONOMIC_ADDON_SCRATCH_DIR");
    const auto scratch_path = scratch ? addon::path_from_utf8(scratch) : std::filesystem::path{};
#endif
    if (!scratch_path.is_absolute()) {
        return unavailable("agy_acp_scratch_unavailable");
    }
    const auto native = verified_launch(request.launcher, environment.effective_environment,
        request.working_directory, context, started);
    // Upstream 1.5.28 fixed ACP startup resuming unrelated interrupted work.
    // The explicit new-session contract cannot admit that known older behavior.
    // This is a lower compatibility boundary; newer versions negotiate ACP.
    if (native && !addon::version_is_at_least(native->version, 1, 5, 28)) {
        context.fail(addon::Result_status::UNAVAILABLE, "agy_acp_update_required",
            "Antigravity 1.5.28 or newer is required for this explicit ACP launch.");
        return true;
    }
    const auto node = addon::resolve_program("node", direct_environment(environment, *command), request.working_directory);
    if (!native || !node || !addon::native_image(*node)) {
        return unavailable("agy_acp_program_unavailable");
    }
    const auto registration = addon::path_to_utf8(scratch_path / ("agy-acp-" + addon::random_nonce_hex() + ".json"));
    auto prepared = patch;
    prepared.argv = std::vector<std::string>{addon::path_to_utf8(*node), "{{asset:assets/agy_acp_chat.mjs}}",
        "--registration", registration};
    if (request.initial_prompt) {
        prepared.argv->insert(prepared.argv->end(), {"--initial-prompt", request.initial_prompt->text});
        prepared.initial_prompt = addon::Initial_prompt_acknowledgment{
            addon::initial_prompt_text_digest_hex(request.initial_prompt->text)};
    }
    prepared.argv->insert(prepared.argv->end(), {"--", native->program});
    prepared.argv->insert(prepared.argv->end(), native_arguments.begin(), native_arguments.end());
    for (const auto& [name, value] : command->environment) {
        addon::set_environment(prepared.set, name, value);
    }
    disable_auto_updates(prepared.set);
    prepared.disposition = addon::Launch_disposition{true, false, false};
    auto binding = addon::Json_value::object();
    binding.set("registration_file", addon::Json_value(registration));
    prepared.session_chat = addon::Session_chat_preparation{true, std::move(binding), {}};
    addon::Contract_failure failure;
    if (!addon::validate_launch_patch(prepared, request.declared_assets, request.declared_assets, &failure)) {
        return unavailable("agy_acp_patch_unavailable");
    }
    patch = std::move(prepared);
    context.succeed(addon::encode_launch_patch(patch, 3));
    return true;
}

void handle_session_chat(addon::Invocation_context& context)
{
    static addon::Session_chat_native_bridge bridge([](
        const addon::Session_chat_target& target,
        addon::Invocation_context& invocation) -> std::optional<std::filesystem::path>
    {
        const auto* file = target.binding.find("registration_file");
        if (invocation.cancel_requested() || !target.binding.is_object() || target.binding.as_object().size() != 1 ||
            !file || !file->is_string() || file->as_string().find('\0') != std::string::npos)
        {
            return std::nullopt;
        }
        const auto path = addon::path_from_utf8(file->as_string());
        return path.is_absolute() ? std::optional(path) : std::nullopt;
    });
    bridge.handle(context);
}

} // namespace agy
