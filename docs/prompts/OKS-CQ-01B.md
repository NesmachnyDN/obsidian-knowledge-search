# CQ-01B — detect new suppression directives using existing parsers

Base: 23d7abdb2fd2244b8b46ea37df64dfc6c297c2ad. Issue #184; follow-up to CQ-01 and CQ-06A. Engineering quality standard and SDD; preserve all SPEC/AC and ADR-0023/0024/0025/0027 product behavior. No feature or profile change.

Observed defect: JS/TS suppression scanning uses a line regex that misses adjacent comments and type-check expectation directives and can confuse strings with comments. Reuse the already pinned Prettier TypeScript/Babel parsers' comment locations; keep Python tokenizer, one common directive policy, fail closed on parser errors. Do not add a dependency, loosen quality rules, alter user runtime or introduce alternate lint engines. Detect new comments even when raw directive text is unchanged but its lexical context changed. Test TS/JS module extensions, inline/block/multiline and string/template non-directives, type-check directives, Python directives, legacy unchanged comments, and fail-closed parser errors. Keep configuration/workflow trust-boundary hardening as a separate review scope.

Exit: focused quality tests, real negative probes, exact-base quality ratchet, typecheck, Node/Python/build/package/license CI, independent exact-HEAD full-diff review, no new or increased debt. No Vault or model work.
