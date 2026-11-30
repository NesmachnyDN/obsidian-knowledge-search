# OKS-06G.1b.1 — Frozen text and diagram experiment subset

See [06G.1a](../../docs/prompts/OKS-06G1A.md) and [fixture contract](../../docs/prompts/OKS-06G1B1.md). This is a generated synthetic corpus, not evidence that an extractor or plugin supports a format. The oracle is authored independently of any candidate parser output. The committed manifest freezes SHA-256 and length of every regenerated file and binds the exact oracle bytes.

Run from repository root with Python 3 (standard library only):

```sh
python3 -B benchmarks/multiformat/generate_text_diagram.py --output /path/to/new-disposable-directory
python3 -B -m unittest discover -s tests -p test_multiformat_fixture_freeze.py
```

The output path must not exist; no source is overwritten. The generator is deterministic and does not execute or render any document. The test only checks known authored fixture integrity, not parser safety. Do not use the deliberately invalid files as production documents. The oracle includes 20 positive and nine negative examples, plus four related ownership/duplicate files. Ownership entries are scenario expectations, not admitted owner evidence. No external URL is contacted. Raw-deflate stored blocks avoid compression-version drift. Binary document/image families remain unfrozen and candidate comparisons unrun. No acceptance or dependency selection follows from these checks.

## P1 initial document subset (candidate freeze)

See [P1 execution contract](../../docs/prompts/OKS-06-P1-UNIFIED-DOCUMENT-SEARCH.md). The new thirteen-file corpus contains two separately authored positive examples of each of Markdown, text PDF, image-only scan PDF and structured DOCX. The frozen 02B corpus is retained only for unchanged regression. One common content-only identifier spans MD/PDF/DOCX, with additional independent RU/EN and structural judgments. Negative fixtures deliberately include an encrypted PDF, mismatched extension, truncated DOCX, inert external relationship and blank PDF. The mismatched extension is a negative case, never a positive-format claim.

The authored oracle precedes generation; the manifest binds exact bytes, oracle, historical manifest, font SHA-256 and generator versions. Regenerate in an existing isolated, reviewed fixture environment with reportlab 5.1.0 and Pillow 13.0.0, using the same DejaVu Sans font as the 02B corpus (see the exact [font provenance and license notice](P1-FONT-NOTICE.md)). The DOCX packages are authored from minimal OOXML, with no inherited template, media or document metadata. These are fixture-generation tools, not newly admitted runtime dependencies. The frozen binaries permit standard-library-only CI integrity checks.

```sh
python -I -B benchmarks/multiformat/generate_p1_documents.py --output /path/to/new-disposable-directory
python3 -I -B -m unittest discover -s tests -p test_p1_document_fixture_freeze.py
python -I -B benchmarks/multiformat/verify_p1_documents.py
```

The explicit PDF integrity verifier uses the existing pinned pypdf 7.1.1 and Pillow environment to check actual native PDF page text against authored page expectations, exact embedded JPEG bytes derived from independently authored scan lines, and the empty and encrypted negative cases. Two local materializations matched all thirteen frozen files byte-for-byte; four P1 freeze tests and four unchanged historical multiformat freeze tests passed (eight total). These are author-side fixture integrity checks, not candidate extractor comparison or OCR quality evidence. Independent review of the oracle/fixture freeze remains required before running the new candidate comparison under 06G.1a. No parser selection, Gate C claim, or closure of #108 follows from this checkpoint.

## P1.1a model-free comparison protocol (pre-results)

The independently accepted P1 fixture freeze precedes this candidate experiment. The model-free matrix is generated from that committed oracle, not parser results: two Markdown baseline cases, two native text PDF cases, two DOCX cases, two scanned PDFs each tested with native PDF and explicit Tesseract OCR, two DOCX negatives, and three PDF negatives with both PDF routes. Eighteen case/profile pairs; five independently supervised cold processes per pair. Preserve every raw trial and median/maximum. No post-results adjustment of the oracle or thresholds. Structured layout/table models remain historical alternatives; this pilot does not execute heavyweight inference, admit a new dependency or establish full structure equivalence.

Reuse the exact existing CPU environment and historical dependency lock/inventory and OCR data; verify the installed version closure, recorded file hashes and exact eng/rus artifact identities before execution. The model-free experiment is not a new packaging, dependency vulnerability or release approval. A current dependency/security disposition and independent profile selection review remain required before production admission. No real Vault, downloads, tokenizer, model weights, provider, or source writes.

Run the model-free matrix from the authorized Linux test host using an explicit existing reviewed interpreter, exact local Tesseract assets and a new private evidence file:

```sh
python3 -I -B scripts/run_p1_bounded.py --python /path/to/verified/python --tessdata /path/to/verified/tessdata --output /path/to/new-evidence.ndjson
```

The supervisor admits one job at a time, verifies CPU/memory/PID/swap limits, requires an isolated network namespace, monitors reserve, and terminates the named cgroup on failure. The child checks committed fixture bytes and explicit offline policy before extraction. No PASS is inferred from incomplete or failed invocations.

## Separate OCR language-precedence experiment

The model-free pilot completed 90 cold trials: 70 pass, 20 fail (the two scanned PDF positives in both native and original OCR profiles); all 40 negative trials pass. The independent profile reviewer admitted Markdown, native text PDF with explicit incomplete layout/table-order coverage, and the tested DOCX structural route for bounded implementation only. This is not a full Gate C or scan claim. The current OSV comparison of the public 75-package Python closure had no matching advisories; the native OCR chain had two medium Leptonica advisories with no established fix. Native OCR remains unavailable for new real-source ingestion. The separate reviewer allowed only an exact frozen synthetic OCR experiment with existing isolation and resource policy.

Experiment-only candidate: reverse Tesseract language precedence to rus+eng; change no geometry, assets, PSM, oracle, thresholds or other options. Preserve the original eng+rus profile and all pilot results. Five cold trials per existing scan positive and PDF negative, 25 trials total. No automatic fallback or production wire admission. Independently reviewed held-out quality and dependency remediation are required before any real-source OCR claim.

Use the same bounded supervisor with `--matrix ocr-rus-first` and a new private evidence file. Verify exact existing runtime closure and OCR assets with `verify_p1_runtime.py` before and after the batch.
