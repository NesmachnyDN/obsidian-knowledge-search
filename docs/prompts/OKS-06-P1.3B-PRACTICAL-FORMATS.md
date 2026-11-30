# P1.3b — practical local formats

Bounded implementation contract: add XLSX, PPTX, ArchiMate `.archimate`, CSV and TXT to the existing verified attachment extraction cache, canonical evidence projection, standalone lexical generation and navigation path. Authority: ADR-0027, ADR-0017, ADR-0023, CAP-01/02/03/06/07/08/09/10/13/17.

Adapters are local and read-only. They must preserve exact source identity and native item locators, enforce finite input/archive/XML/row/field bounds, reject unsafe ZIP entries, external relationships and XML entities, and never execute formulas, macros, active content or remote references. XLSX formula text and cached values remain distinct; CSV formula-looking values remain text. Unsupported, malformed, ambiguous or incomplete inputs return typed failed/partial/empty outcomes and cannot leave stale evidence.

Out of scope: OCR, rendering, legacy Office, VSDX, drawio, embedded media/image extraction, graph inference, new dependencies, external services and a second index/ranking path. Existing Markdown/PDF/DOCX behavior and Basic search remain regression requirements.
