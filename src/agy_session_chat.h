#pragma once

#include <logonomic_cli_addon/adapter_runtime.h>
#include <logonomic_cli_addon/launch_preparation.h>

#include <chrono>

namespace agy {

// Handles only an explicitly selected ACP launch. A false return leaves the
// ordinary terminal preparation with the original launcher and authority.
bool prepare_session_chat(
    const logonomic::cli_addon::Prepare_request& request,
    logonomic::cli_addon::Launch_patch& patch,
    logonomic::cli_addon::Invocation_context& context,
    std::chrono::steady_clock::time_point started);

void handle_session_chat(logonomic::cli_addon::Invocation_context& context);

} // namespace agy
