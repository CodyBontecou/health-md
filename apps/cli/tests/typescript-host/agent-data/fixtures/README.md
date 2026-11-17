# Frozen Agent Data catalog oracle

These health-free fixtures came from the unchanged Rust CLI at
`7c7570f7715ee8d640db544eb9dd2768c0c540f6`, built offline with Rust 1.88.0 and its
independent locked CLI/core workspaces. The executable SHA-256 was
`c203eeb221043b14a74f5ac977ac28c3332568300d9a9cd30cd76ececde21381`.

Production `data import` created five synthetic artifacts and eight records. Setup completed
before the closed rollback-journal database was frozen. Each configured grant then drove the
actual `--json mcp serve-data --database … --grant …` process twice, keeping stdin open until
each response. Both complete transcripts matched, with empty stderr and exit zero. Store files,
bytes and non-access-time metadata remained unchanged during reads.

- `catalog-rust-v1.json`: original grant/request/response bytes for steps-only, empty and full
  grants; SHA-256 `3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac`.
- `catalog-store-v1.sqlite`: original imported database;
  SHA-256 `4648ddab8ade75d7ae157651133220ec08430b9b011453c4c86db531af8e096f`.
- `catalog-raw-snapshot-v1.json`: original underlying metadata, independent of granted results;
  SHA-256 `1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13`.

The corpus's `raw_unfiltered_snapshot_ref` and `frozen_inventory_ref` retain original capture
names. Capture scripts, source manifest, setup provenance, inventories and per-run receipts stay
under ignored `.pi/rn-migration/agent-data-catalog/oracle/`; the published raw snapshot is renamed
above without changing bytes. The source-manifest SHA-256 is recorded in the corpus. Do not
regenerate expected results from TypeScript or edit them to make a comparison pass.

The TypeScript fixture `agent-data-catalog-derived-rust-v1.json` separately characterizes nine
deliberately modified metadata stores using the actual Rust reader. Those copies retain the old
revision deliberately; they are parser/reader controls, not production importer or transactional
revision proofs. The 252 date/time cases in `agent-data-time-rust-v1.json` came from a Rust 1.88.0
source-matched harness for production grant types and Chrono 0.4.45 parsing/formatting.

Qualification is limited to fixed synthetic closed stores. These fixtures do not qualify WAL,
sidecars, concurrent writers, arbitrary path admission, other backings or real health data.

`open-failures-rust-v1.json` records six startup failures captured twice from the same retained
Rust executable, with stdin held open and no request bytes. Its SHA-256 is
`5c3513678f850398af28bc3c09b96280dbaaf62cbcae3c3443af46243e6c1015`.
The three `open-*.sqlite` inputs preserve the original setup-corrupted databases exactly;
their hashes are pinned in that corpus. All mutations happened before read qualification.
Original successful fixtures remain unchanged. The corpus retains exact setup, argv and
non-access-time inventory provenance; ignored capture evidence lives in
`.pi/rn-migration/agent-data-open-failures/`. Never regenerate the expected diagnostics from TS.

The first records capture uses the same successful database/grants. `records-rust-v1.json`
contains three grant cases plus the 532/531/1-byte page cases, all captured twice from the actual
Rust executable. Its SHA-256 is
`12ad67d6b81df5dc4273058fd6a799bf8f87c92ca087d077fefefe21085f02c8`.
`records-raw-inputs-v1.json` preserves underlying rows/descriptors independently of results;
`records-selected-artifact-v1.json` is the original 163-byte SQLite payload, whose SHA-256 equals
its artifact ID `308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9`.

`records-failures-rust-v1.json` freezes three further actual Rust error transcripts, SHA-256
`f0231d83e5577f7db967dc81bcc9bf3ac7fb42f2755a3f6cd6358a975f48f3f8`.
The corresponding `records-*.sqlite` fault inputs preserve the original setup bytes and hashes
recorded there. Payload flip, indexed-count mismatch and missing pointer are distinct cases.
The original successful store and payload stay immutable. Capture/source/input inventories and
repeat receipts remain under ignored `.pi/rn-migration/agent-data-records/`.

The separately published TS JSON-pointer corpus contains 37 actual locked-serde_json-1.0.151
controls. Pointer and Chrono adaptation notices must remain present in emitted/packaged JS;
placing a notice on an erased TypeScript type-only import can erase it during compilation.

`records-expansion-rust-v1.json` adds six actual multi-record/NDJSON queries, each captured twice,
SHA-256 `ec30587537376dbe4d31c06170c704796feeaf6b287193659acf7b3d1b36ef85`.
`records-expansion-raw-v1.json` and the five `records-expansion-payloads/` files retain the original
underlying metadata and bytes frozen before results. Payload filenames are their SHA-256 IDs.

`records-ndjson-edges-rust-v1.json` contains twelve actual Rust boundary/error controls,
SHA-256 `8a552b7743e3a4e3f1b6d5b09496360a2eec717687023bb42a9c7512d8a9527d`.
The corresponding `records-ndjson-edges/<case>/` gzip inputs preserve each original setup database
and full payload byte for byte. The corpus pins compressed/decompressed hashes and lengths.
Compression keeps repeated synthetic padding small; expected public responses remain original
Rust bytes. All rehashing/reference updates happened in explicit isolated setup before capture.
These are reader controls, not importer or transactional revision proofs. Original successful
fixtures stay untouched. Provenance and repeat receipts live in ignored
`.pi/rn-migration/agent-data-records/next-expansion/`.

`record-read-rust-v1.json` freezes the first three actual complete-chunk queries, SHA-256
`3ba3e414dc8726ec7e2cbd9bdb45082eda318a1cbec440704c3bd1485e758cd8`.
`record-read-boundaries-rust-v1.json` separately records the 2056/2048-byte page controls and a
valid absent record ID, SHA-256 `906d44e996c30ea0fb5a8201382f314eca43d83fa99589bf38e6e8608d52c788`.
Both were captured twice from the retained Rust executable, without changing original inputs.
`record-read-raw-v1.json` and `record-read-selected-artifact-v1.json` preserve the underlying
metadata and 163-byte payload independently of expected output. The public chunk hashes the
canonical five-byte value `12345`, SHA-256
`5994471abb01112afcc18159f6cc74b4f511b99806da59b3caf5a9c173cacfc5`.
Provenance and original repeated captures remain in ignored `.pi/rn-migration/agent-data-record-read/`.

`artifacts-rust-v1.json` freezes the original three listing cases, SHA-256
`ce0d55b08a9a9ba37fb9269519164e79386d994380dc981e1e8524c0f5e95ef9`.
`artifacts-bulk-read-rust-v1.json` adds five actual bulk/read controls, SHA-256
`701768a79a24ec7c064d256c1c0f7f8f8759ff3478836b4fa674771ac4a6d328`.
`artifacts-raw-v1.json` and `artifacts-selected-payload-v1.json` preserve inputs independently
of expected output. Original full grant already has `bulk_download:true`; the separate false
clone changes only that field, with setup provenance retained.

`artifact-boundaries-rust-v1.json` contains six actual page/denial/corruption cases, SHA-256
`40bb26e3d463238918c52445584ab378d035877b836729984d056a5686bd926c`.
Its corrupt input is byte-identical to the existing immutable `records-payload-byte-flip.sqlite`.
The new `artifact-metadata-rust-v1.json` contains four derived reader controls, SHA-256
`353842108e1acb39ef4519a62364e3c95e16e9ad19ba8c56fcbab20efe2da87f`.
`artifact-metadata-inputs/<case>/store.sqlite.gz` preserves exact setup databases, with both
compressed/decompressed hashes and lengths in the corpus. All cases were captured twice from
actual Rust after freezing setup, and all original inputs remained unchanged. These derived
stores are not production importer or revision/coherence proofs. Receipts and raw captures
remain in ignored `.pi/rn-migration/agent-data-artifacts/`.
