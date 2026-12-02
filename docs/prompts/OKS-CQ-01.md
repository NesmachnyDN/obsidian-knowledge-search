# OKS-CQ-01 — Exact-base engineering quality gate

Authorized maintainer engineering-quality initiative. Bounded implementation
contract for CQ-01–03 only; no new runtime capabilities, source data, product
requirements or acceptance changes. Base: 2d8acfd486d371493fb722f873424c8cbcd3990c.
References: AGENTS, SECURITY, SDD, ADR-0023/0024/0025/0027, SPEC/ARCHITECTURE/ROADMAP.

Deliver a reproducible repository-wide source inventory, pinned developer-only
format/lint/clone tooling, exact-base non-regression check, deterministic
contract tests and a dedicated CI quality job alongside existing validation. Use the same
tools/configuration on base and candidate; no editable waiver ledger. Validate
source scope and tool failures. Do not permit new violations or inline bypasses.
Record measured baseline and limitations, tool/license rationale, commands and
observed outcomes. Preserve all existing validation/security checks. No external
inference, model download, private source access or production deployment.
Explicitly test failure for new formatting/duplicate/lint/size/boundary debt;
prove unchanged existing debt passes and reductions are permitted.

Independent reviewer must inspect exact full diff, test negative and unchanged
cases, verify no false green from omitted files/tool failures or weakening
license/security/SDD gates. No merge before independent APPROVE and green CI.
Subsequent runtime refactors and test decomposition require distinct bounded
contracts/PRs. The owner-authorized initiative does not reorder product CAP/AC.
