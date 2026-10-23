---
name: dsh-collaboration
description: Delegate independently verifiable research, code reading, implementation, and tests to local DeepSeek Harness through the Codex DSH Bridge. Use when the user asks for DSH collaboration or a substantial task benefits from delegation. Handle simple questions and tiny edits directly.
---

# Codex and DSH collaboration

Codex owns the goal, important decisions, and targeted acceptance. DSH executes scoped work and rework using a new private SDK runtime. The bridge does not control existing desktop conversations.

## Choose useful work before doing it yourself

Before extensive research, reading, or implementation, identify a piece with a clear deliverable and independent acceptance criteria. Delegate it while continuing non-overlapping work. Do not transfer an entire conversation. Respect the user's current permissions, sensitive-data restrictions, and cost budget; DSH model calls use the user's configured provider and may incur charges.

Simple questions, tiny edits, and indivisible shared-UI operations stay with Codex. A connection check or a model saying it delegated is not evidence of an actual delegated task.

## Dispatch

1. Use `dsh_doctor` to inspect the configured runtime and exact available provider/model routes when not already known for this session. It does not call a model. Use `dsh_recommend_model` with the relevant task type if routing is configured. Treat local routing history as evidence for that installation, not a universal model ranking.
2. Call `dsh_start_task` with a short title, existing absolute workspace `cwd`, and a prompt containing the goal, minimal deliverable, permitted files, acceptance criteria, and time/cost constraints. Choose `taskType` from the configured categories, or omit it to use the configured default route. Use `read-only` for research; `workspace-write` only for authorized implementation with exclusive file ownership.
3. Request native DSH subagents only when useful independent pieces exist. Give the root task room to organize and integrate its work; available child routes are the actual tool names returned by the doctor, not arbitrary model labels.
4. Wait using `dsh_wait_task` (at most 50 seconds per call). Use `dsh_task_status` for actual root/child evidence. Report meaningful progress rather than polling continuously.

## Accept results

- Require `status: completed`, a committed root response, completed tracked children, and a clean owned runtime exit. One turn ending, an idle state, or a model's completion claim is not sufficient.
- Check the changed files and important tests or sources yourself. Return specific failures to DSH for rework instead of repeating all its work locally.
- Use `dsh_record_feedback` only after independent verification, referencing a non-empty evidence file. Separate quality failures from network, budget, and environment failures. Do not count runtime completion itself as a quality pass.
- `dsh_send_message` steers this connection's running task; `dsh_cancel_task` stops only that task's owned runtime. `detached` tasks are readable from another connection but cannot be controlled there. Finished tasks are continued through a new scoped task, not by claiming to resume an unrelated desktop conversation.

## When tools are unavailable

Read [the installation reference](references/installation.md) for this installation's CLI and config location. Use the existing `doctor`, `run REQUEST.json`, `status TASK_ID`, `plan TASK_TYPE`, or `feedback REVIEW.json` commands. Keep the `run` process alive until it reports a terminal result. If the runtime remains unavailable, report the specific blocker and continue work that can be completed independently.

This skill is a workflow, not a permission grant or an enforcement engine. The optional global AGENTS rule makes discovery and useful delegation explicit for sessions that load it; it does not automatically install the bridge on other devices.
