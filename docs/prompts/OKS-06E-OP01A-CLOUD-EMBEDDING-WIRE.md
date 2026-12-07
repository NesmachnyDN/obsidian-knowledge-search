# OKS-06E / OP-01A — Cloud embedding wire qualification candidate

Base: `0e2753e84adaa2b42c0308ca729151edc0023ca0` (#272). Existing #58/#78,
OKS-06E, CAP-04/07/09/10/14, ADR-0012/0015/0030, SECURITY and SDD.
Bounded ITERATION. Gate A and the current strict pilot remain unchanged.

## Scope and evidence

Separate wire model ID from model/space compatibility, without admitting a
cloud provider or creating a second provider runtime. Reuse the current
embedding payload bounds, ordinal/model/vector validation and local transport.
Extract the shared pure wire codec from LoopbackEmbeddingTransport; its local
request alias, space ID and response acceptance must remain unchanged.
Add a routed-cloud candidate codec for one fixed synthetic connection-check input,
using the configured bare model ID, exact HTTPS origin matching the separately supplied allowlist policy, explicitly selected
single provider route, no fallback models or provider fallback, and a
configured price ceiling. No secret, network, Vault data, index, UI activation,
standing grant, or real provider request in this slice. No new dependencies.

The candidate wire uses an OpenAI-style embedding request plus a provider
routing object. Provider-specific reference material and deployment settings
are held outside the public repository. Float embedding shape and usage are
a strict candidate contract, not verified remote behavior. Synthetic fixture validation neither attests
the provider route/weights nor establishes revision, tokenization, billing or
space compatibility. The configured revision remains a declaration, not
provider proof. Do not produce a cloud embeddingSpaceId or return reusable
vectors from the synthetic check.

## Acceptance and later gates

- One local wire implementation, local model@revision and strict vector
  checks unchanged; existing loopback rejects cloud.
- Candidate wire uses a configurable exact bare ID, one fixed synthetic query,
  explicit single route and no fallback; exact policy-approved HTTPS origin only. Reject
  malformed config, route, dimension, price or response-token ceiling.
- Exact response model, count, ordinal, float dimension, finite unit norm,
  complete nonnegative integer usage, and bounded observed token count;
  reject unknown/malformed response or model, no raw response diagnostics.
  Return only synthetic dimension and observed usage, never space admission.
- Focused negative/positive tests, exact-base quality, typecheck, Node/Python,
  licenses, build/package, applicable CI and independent exact-HEAD review.
- Before a later network adapter (the pure codec does not authenticate its policy caller): independently verify actual route identifier,
  model revision/attestation or drift/probe policy, no fallback/routing escape,
  actual response schema/tokenizer/limits, retention/jurisdiction, dedicated
  credentials and approved cost. Use the existing bounded JSON transport owner
  with independently reviewed HTTPS/TLS/redirect/DNS/admission changes and
  mock HTTPS tests; no arbitrary endpoint or parallel gateway. Hard local
  request/token/cost reservation (including uncertain outcomes) must precede
  a live call; provider price hint and post-response usage are not a budget.
  Real synthetic checks and runtime/host/corpus admission are separate gates.
  No document embedding, cache activation or B-Dense claim here.
