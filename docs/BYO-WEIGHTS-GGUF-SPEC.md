# Recolo BYO-Weights GGUF v3 Offline Conversion Specification

> **Status**: Normative offline conversion specification for `recolo.srs_rwkv7` (`spec_version = 1`).
> **Source of truth**: [`pkg/sched/rwkv_tensors.blood`](../pkg/sched/rwkv_tensors.blood), [`pkg/sched/rwkv_gguf.blood`](../pkg/sched/rwkv_gguf.blood), [`pkg/sched/rwkv_engine.blood`](../pkg/sched/rwkv_engine.blood), [`pkg/domain/rwkv_features.blood`](../pkg/domain/rwkv_features.blood), and Recolo Architecture RFC v2 §4.5.

---

## 1. Open-Source Compliance & Licensing Redline

- Recolo **does not** bundle, download, mirror, or distribute any SrsRWKV model weights trained on `anki-revlogs-10k` or any other license-restricted dataset.
- Recolo's RWKV-7 scheduler is strictly **BYO-Weights (Bring Your Own Weights)**: users convert their own locally owned or legitimately trained checkpoints offline into GGUF v3 format conforming to this specification, then import the resulting `.gguf` file locally into Recolo.
- All weight validation happens locally at import time through Recolo's three-layer hard gate (`load_rwkv_gguf_strict`). Any file failing Gate 1, Gate 2, or Gate 3 is rejected before entering the vault's `models/` directory.

---

## 2. Container & Size Rules (Gate 1)

| Requirement | Exact Value / Rule | Loader Error on Failure |
| --- | --- | --- |
| Format version | GGUF **v3** (`version == 3`, little-endian) | `UnsupportedVersion { version }` |
| Maximum file size | `<= 67,108,864` bytes (**64 MiB**) | `FileTooLarge { size, limit }` |
| Strict container check | Must pass Blood `gguf.inspect_strict(buf, file_size)` | `ContainerInvalid { status }` |
| Buffer/file length | `buf.len() == file_size` | `SizeMismatch { buf_len, file_size }` |

`gguf.inspect_strict` enforces fail-closed container hygiene:
- No truncated headers, KV payloads, or tensor data spans.
- No overlapping or out-of-bounds tensor data offsets.
- No duplicate KV keys.
- No nested arrays in KV metadata.
- Tensor names must be `<= 63` bytes (`STRICT_MAX_TENSOR_NAME_LEN`); all 504 canonical `recolo.srs_rwkv7` names are `<= 24` bytes.

The loader computes the full-file SHA-256 (`model_sha256`), which binds the model identity tuple `(model_sha256, feature_schema_sha256, state_format_version = 1)`.

---

## 3. Metadata KV Schema (Gate 2)

### 3.1 All 14 Required KV Keys

Recolo performs **exact GGUF value type checks** with zero silent integer-width coercions (e.g. `INT32` or `UINT64` is rejected where `UINT32` is required).

| # | KV Key | Exact GGUF Type | Required Value / Constraint |
| ---: | --- | --- | --- |
| 1 | `general.architecture` | `STRING` | `"recolo.srs_rwkv7"` |
| 2 | `recolo.spec_version` | `UINT32` | `1` |
| 3 | `recolo.converter_version` | `STRING` | Non-empty UTF-8 converter identifier (e.g. `"my-rwkv-conv/1.0.0"`), stored in import diagnostics |
| 4 | `recolo.feature_schema_sha256` | `STRING` | 64-char hex equal to `2f9d0cdf3b583f8e583fb769a8142d736bdd0940a2862961a251bd6a80bfbbf2` |
| 5 | `recolo.d_model` | `UINT32` | `128` |
| 6 | `recolo.n_heads` | `UINT32` | `4` |
| 7 | `recolo.ln_eps` | `FLOAT32` | `1e-5` (`0.00001f`, finite, `|v - 1e-5| <= 1e-10`) |
| 8 | `recolo.gn_eps` | `FLOAT32` | `64e-5` (`0.00064f`, finite, `|v - 64e-5| <= 1e-9`) |
| 9 | `recolo.feature_id_order` | `ARRAY<STRING>` (len 4) | `["card", "note", "deck", "preset"]` |
| 10 | `recolo.exec_module_order` | `ARRAY<STRING>` (len 5) | `["card", "deck", "note", "preset", "user"]` |
| 11 | `recolo.module_layers` | `ARRAY<UINT32>` (len 5) | `[3, 4, 2, 3, 4]` |
| 12 | `recolo.module_k_dims` | `ARRAY<UINT32>` (len 5) | `[192, 256, 192, 256, 256]` |
| 13 | `recolo.l0_v_lora_bypass` | `BOOL` | `true` |
| 14 | `recolo.manifest_sha256` | `STRING` | 64-char hex digest computed by §3.3 |

### 3.2 Exact `recolo.feature_schema_sha256` Definition

`recolo.feature_schema_sha256` is the SHA-256 of the exact UTF-8 string `RWKV_FEATURE_SCHEMA_CANONICAL` (with `\n` line endings and trailing `\n`):

```text
recolo.srs_rwkv7.feature_schema.v1
dim=92
base=scaled_elapsed_days,scaled_elapsed_days_cumulative,scaled_elapsed_seconds,elapsed_seconds_sin,elapsed_seconds_cos,scaled_elapsed_seconds_cumulative,elapsed_seconds_cumulative_sin,elapsed_seconds_cumulative_cos,scaled_duration,rating_1,rating_2,rating_3,rating_4,note_id_is_nan,deck_id_is_nan,preset_id_is_nan,day_offset_diff,day_of_week,diff_new_cards,diff_reviews,cum_new_cards_today,cum_reviews_today,scaled_state,is_query
stats=1.51,1.62,2.14,2.25,9.96,5.21,10.86,5.8,8.9,1.07,2.945,2.011,4.64,2.59,2.55,1.41,4.59,1.30
max_duration_ms=60000
feature_id_order=card:12,note:12,deck:8,preset:8
id_hash=sha256(scope_tag||uid):2bit_le->{-1.5,-0.5,0.5,1.5}
exec_module_order=card:3:192,deck:4:256,note:2:192,preset:3:256,user:4:256
day_periods=3,7,30,100,365,3650,36500
first_review_day=absolute_no_double_sub
```

Its locked lowercase hexadecimal SHA-256 digest is:

```text
2f9d0cdf3b583f8e583fb769a8142d736bdd0940a2862961a251bd6a80bfbbf2
```

### 3.3 Exact `recolo.manifest_sha256` Calculation

`recolo.manifest_sha256` is computed by feeding the following exact byte sequence into SHA-256 (matching `compute_expected_manifest_sha256` in `pkg/sched/rwkv_gguf.blood`):

1. Prefix bytes: `b"recolo.manifest.v1\n"`
2. Normalized KV header lines (UTF-8, `\n`-terminated):
   ```text
   general.architecture=recolo.srs_rwkv7\n
   recolo.spec_version=1\n
   recolo.converter_version=<exact value of recolo.converter_version>\n
   recolo.feature_schema_sha256=2f9d0cdf3b583f8e583fb769a8142d736bdd0940a2862961a251bd6a80bfbbf2\n
   recolo.d_model=128\n
   recolo.n_heads=4\n
   ```
3. Exact IEEE-754 `f32` bit patterns (little-endian `u32`, 4 bytes each):
   - `RWKV_LN_EPS = 1e-5f32` → `struct.pack("<f", 1e-5)` (`ac c5 27 37`)
   - `RWKV_GN_EPS = 64e-5f32` → `struct.pack("<f", 64e-5)` (`ac c5 27 3a`)
4. Remaining normalized KV lines (UTF-8, `\n`-terminated):
   ```text
   recolo.feature_id_order=card,note,deck,preset\n
   recolo.exec_module_order=card,deck,note,preset,user\n
   recolo.module_layers=3,4,2,3,4\n
   recolo.module_k_dims=192,256,192,256,256\n
   recolo.l0_v_lora_bypass=true\n
   ```
5. All **504** canonical tensor descriptors sorted **lexicographically by UTF-8/ASCII byte order of `name`**:
   For each tensor `(name, n_dims, ne0, ne1)`:
   ```text
   name.encode("utf-8")
   + b"\x00"
   + struct.pack("<IIQQQQ", 0, n_dims, ne0, ne1, 1, 1)
   ```
   where `0` is `GGML_TYPE_F32`, `n_dims` is `1` or `2`, `ne0` is the inner dimension, `ne1` is `1` for 1D tensors or `out` for 2D tensors, and `ne2 = ne3 = 1`.

Encode the resulting 32-byte digest as a 64-character lowercase hex string and store it in `recolo.manifest_sha256`.

### 3.4 Optional KV Key: `recolo.sentinel_digest` (Gate 3 S4)

| KV Key | Exact GGUF Type | Contents |
| --- | --- | --- |
| `recolo.sentinel_digest` | `ARRAY<FLOAT32>` (len `260`) | Reference output from running the source model on public sentinel S1 (§5.1): `[out_w[0..128], out_ahead_logits[0..128], out_p[0..4]]` |

- `out_w[0..128]` is the post-softmax 128-bin decay weight distribution (`sum == 1.0`).
- `out_ahead_logits[0..128]` is the raw 128-anchor logit residual vector.
- `out_p[0..4]` is the post-softmax 4-class rating probability distribution (`sum == 1.0`, with `p_imm = 1 - out_p[0]`).
- When present, Recolo compares its Blood engine output on S1 elementwise against `recolo.sentinel_digest` and rejects the file if `max_i |actual[i] - expected[i]| > 1e-4` (`SentinelS4Mismatch`) or if any entry is non-finite (`SentinelS4DigestInvalid`).
- Including `recolo.sentinel_digest` is **strongly recommended**: it immediately catches dimension transposes, swapped module orders, or weight mapping bugs offline at import time.

---

## 4. Complete 504-Tensor Namespace (`recolo.srs_rwkv7`)

### 4.1 Totals & Memory/Dimension Conventions

- **Total tensors**: **504** (exact set equality: zero missing, zero extra, zero duplicates, zero aliases).
- **Element type**: every tensor MUST be `GGML_TYPE_F32` (`type = 0`).
- **Total parameters**: **2,762,884** `f32` values (**11,051,536** bytes of pure tensor payload).
- **Finite scan**: all 2,762,884 `f32` values MUST be finite (`!is_nan && !is_inf`).
- **Tensor name length**: every name is `<= 24` bytes.
- **GGUF dimension convention (`ne[0] = in, ne[1] = out`)**:
  - For a 2D weight matrix with PyTorch row-major shape `(out, in)` (contiguous C-order where `in` is the fastest-varying axis), store the raw little-endian `f32` bytes **without transposing** and declare `n_dims = 2`, `ne = [in, out]` (with implicit `ne[2] = 1, ne[3] = 1`).
  - For a 1D vector of length `N`, declare `n_dims = 1`, `ne = [N]` (`ne[1] = ne[2] = ne[3] = 1`).

### 4.2 Module Indexing & Layer Layout

The 5 modules are indexed `m = 0..4` in **execution order** (`recolo.exec_module_order`):

| `m` | Module Name | Layers (`L_m`) | Layer Indices `l` | ChannelMixer `k_dim` |
| ---: | --- | ---: | --- | ---: |
| `0` | `card` | 3 | `0, 1, 2` | `192` |
| `1` | `deck` | 4 | `0, 1, 2, 3` | `256` |
| `2` | `note` | 2 | `0, 1` | `192` |
| `3` | `preset` | 3 | `0, 1, 2` | `256` |
| `4` | `user` | 4 | `0, 1, 2, 3` | `256` |

> **Important**: `feature_id_order` (`["card", "note", "deck", "preset"]`) and `exec_module_order` (`["card", "deck", "note", "preset", "user"]`) intentionally swap `deck` and `note`. Never conflate them.

### 4.3 Exact Tensor Inventory (504 Tensors)

#### A. Input Projection (`in.*` — 6 tensors, 114,304 params)

| Tensor Name | `n_dims` | GGUF `ne[0]` (`in`) | GGUF `ne[1]` (`out`) | Elements | Semantic Role |
| --- | ---: | ---: | ---: | ---: | --- |
| `in.fc0.w` | 2 | `92` | `512` | `47,104` | `Linear(92 -> 512)` weight |
| `in.fc0.b` | 1 | `512` | `1` | `512` | `Linear(92 -> 512)` bias |
| `in.ln.w` | 1 | `512` | `1` | `512` | `LayerNorm(512, eps=1e-5)` weight |
| `in.ln.b` | 1 | `512` | `1` | `512` | `LayerNorm(512, eps=1e-5)` bias |
| `in.fc1.w` | 2 | `512` | `128` | `65,536` | `Linear(512 -> 128)` weight |
| `in.fc1.b` | 1 | `128` | `1` | `128` | `Linear(512 -> 128)` bias |

#### B. Per-Layer TimeMixer (`m{m}.l{l}.tm.*` — 25 tensors × 16 layers = 400 tensors)

Instantiated for every `(m, l)` with `m in 0..4` and `l in 0..L_m-1`:

| Suffix | `n_dims` | GGUF `ne[0]` | GGUF `ne[1]` | Elements | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| `m{m}.l{l}.tm.ln.w` | 1 | `128` | `1` | `128` | Pre-TimeMixer `LayerNorm(128, eps=1e-5)` weight |
| `m{m}.l{l}.tm.ln.b` | 1 | `128` | `1` | `128` | Pre-TimeMixer `LayerNorm(128, eps=1e-5)` bias |
| `m{m}.l{l}.tm.lerp` | 2 | `128` | `8` | `1,024` | Token-shift lerp weights `[8, 128]` |
| `m{m}.l{l}.tm.bonus` | 2 | `32` | `4` | `128` | RWKV-7 `r_k` / bonus `[4, 32]` |
| `m{m}.l{l}.tm.wr` | 2 | `128` | `128` | `16,384` | Receptance projection `W_r` |
| `m{m}.l{l}.tm.wk` | 2 | `128` | `128` | `16,384` | Key projection `W_k` |
| `m{m}.l{l}.tm.wv` | 2 | `128` | `128` | `16,384` | Value projection `W_v` |
| `m{m}.l{l}.tm.wo` | 2 | `128` | `128` | `16,384` | Output projection `W_o` |
| `m{m}.l{l}.tm.ks.w` | 2 | `128` | `4` | `512` | Key-scale projection weight |
| `m{m}.l{l}.tm.ks.b` | 1 | `4` | `1` | `4` | Key-scale projection bias |
| `m{m}.l{l}.tm.vs.w` | 2 | `128` | `4` | `512` | Value-scale projection weight |
| `m{m}.l{l}.tm.vs.b` | 1 | `4` | `1` | `4` | Value-scale projection bias |
| `m{m}.l{l}.tm.v.a` | 2 | `128` | `8` | `1,024` | Value-LoRA `A` (`unused_at_l0 = true` when `l == 0`) |
| `m{m}.l{l}.tm.v.b` | 2 | `8` | `128` | `1,024` | Value-LoRA `B` (`unused_at_l0 = true` when `l == 0`) |
| `m{m}.l{l}.tm.v.bias` | 1 | `128` | `1` | `128` | Value-LoRA bias (`unused_at_l0 = true` when `l == 0`) |
| `m{m}.l{l}.tm.a.a` | 2 | `128` | `16` | `2,048` | In-context learning rate LoRA `A` |
| `m{m}.l{l}.tm.a.b` | 2 | `16` | `128` | `2,048` | In-context learning rate LoRA `B` |
| `m{m}.l{l}.tm.a.bias` | 1 | `128` | `1` | `128` | In-context learning rate bias |
| `m{m}.l{l}.tm.d.a` | 2 | `128` | `16` | `2,048` | Decay LoRA `A` |
| `m{m}.l{l}.tm.d.b` | 2 | `16` | `128` | `2,048` | Decay LoRA `B` |
| `m{m}.l{l}.tm.d.bias` | 1 | `128` | `1` | `128` | Decay bias |
| `m{m}.l{l}.tm.g.a` | 2 | `128` | `16` | `2,048` | Gate LoRA `A` |
| `m{m}.l{l}.tm.g.b` | 2 | `16` | `128` | `2,048` | Gate LoRA `B` |
| `m{m}.l{l}.tm.gn.w` | 1 | `128` | `1` | `128` | Output `GroupNorm(4, 128, eps=64e-5)` weight |
| `m{m}.l{l}.tm.gn.b` | 1 | `128` | `1` | `128` | Output `GroupNorm(4, 128, eps=64e-5)` bias |

#### C. Per-Layer ChannelMixer (`m{m}.l{l}.cm.*` — 5 tensors × 16 layers = 80 tensors)

Instantiated for every `(m, l)` with `m in 0..4` and `l in 0..L_m-1`, where `k_dim = 192` for `m in {0, 2}` and `k_dim = 256` for `m in {1, 3, 4}`:

| Suffix | `n_dims` | GGUF `ne[0]` | GGUF `ne[1]` | Elements (`k=192` / `k=256`) |
| --- | ---: | ---: | ---: | --- |
| `m{m}.l{l}.cm.ln.w` | 1 | `128` | `1` | `128` |
| `m{m}.l{l}.cm.ln.b` | 1 | `128` | `1` | `128` |
| `m{m}.l{l}.cm.lerp` | 1 | `128` | `1` | `128` |
| `m{m}.l{l}.cm.wk` | 2 | `128` | `k_dim` | `24,576` / `32,768` |
| `m{m}.l{l}.cm.wv` | 2 | `k_dim` | `128` | `24,576` / `32,768` |

#### D. Output Norm & Three Heads (`out.*` — 18 tensors, 348,548 params)

| Tensor Name | `n_dims` | GGUF `ne[0]` | GGUF `ne[1]` | Elements | Head / Role |
| --- | ---: | ---: | ---: | ---: | --- |
| `out.ln.w` | 1 | `128` | `1` | `128` | Pre-head `LayerNorm(128, eps=1e-5)` weight |
| `out.ln.b` | 1 | `128` | `1` | `128` | Pre-head `LayerNorm(128, eps=1e-5)` bias |
| `out.ahead.fc0.w` | 2 | `128` | `512` | `65,536` | Ahead-logits head `Linear(128 -> 512)` weight |
| `out.ahead.fc0.b` | 1 | `512` | `1` | `512` | Ahead-logits head `Linear(128 -> 512)` bias |
| `out.ahead.fc1.w` | 2 | `512` | `128` | `65,536` | Ahead-logits head `Linear(512 -> 128)` weight |
| `out.ahead.fc1.b` | 1 | `128` | `1` | `128` | Ahead-logits head `Linear(512 -> 128)` bias |
| `out.w.fc0.w` | 2 | `128` | `128` | `16,384` | Decay-weights head `Linear(128 -> 128)` weight |
| `out.w.fc0.b` | 1 | `128` | `1` | `128` | Decay-weights head `Linear(128 -> 128)` bias |
| `out.w.ln.w` | 1 | `128` | `1` | `128` | Decay-weights head `LayerNorm(128, eps=1e-5)` weight |
| `out.w.ln.b` | 1 | `128` | `1` | `128` | Decay-weights head `LayerNorm(128, eps=1e-5)` bias |
| `out.w.fc1.w` | 2 | `128` | `512` | `65,536` | Decay-weights head `Linear(128 -> 512)` weight |
| `out.w.fc1.b` | 1 | `512` | `1` | `512` | Decay-weights head `Linear(512 -> 512)` bias |
| `out.w.fc2.w` | 2 | `512` | `128` | `65,536` | Decay-weights head `Linear(512 -> 128)` weight |
| `out.w.fc2.b` | 1 | `128` | `1` | `128` | Decay-weights head `Linear(512 -> 128)` bias |
| `out.p.fc0.w` | 2 | `128` | `512` | `65,536` | Instant-prob head `Linear(128 -> 512)` weight |
| `out.p.fc0.b` | 1 | `512` | `1` | `512` | Instant-prob head `Linear(512 -> 512)` bias |
| `out.p.fc1.w` | 2 | `512` | `4` | `2,048` | Instant-prob head `Linear(512 -> 4)` weight |
| `out.p.fc1.b` | 1 | `4` | `1` | `4` | Instant-prob head `Linear(512 -> 4)` bias |

### 4.4 Mandatory Rule for the 15 `l == 0` Value-LoRA Tensors

Upstream `RWKV7RNNTimeMixer.__init__` instantiates `v_lora_simple` on all 16 layers, including `layer_id == 0` of each of the 5 modules (`m0..m4`), while skipping it in `forward` when `layer_id == 0` (where `v0` is initialized from `W_v(v)` and reset at module boundaries).

Accordingly:
- All **15** tensors `m{0..4}.l0.tm.v.a`, `m{0..4}.l0.tm.v.b`, and `m{0..4}.l0.tm.v.bias` **MUST be present** in the GGUF file with finite `f32` values (totaling `15` tensors / `10,880` floats). Omitting them yields 489 tensors and fails Gate 2 with `WrongTensorCount { expected: 504, actual: 489 }`.
- At runtime, Recolo explicitly bypasses all 15 tensors during `l == 0` forward evaluation (`recolo.l0_v_lora_bypass == true`). Gate 3 S3 proves this live by perturbing all 15 tensors by `+37.25f32`, re-running S1, asserting bit-for-bit identical output and state, and restoring the weights.

---

## 5. Gate 3 Sentinel Self-Checks (S1–S4)

Before accepting a GGUF model, `load_rwkv_gguf_strict` runs 4 deterministic in-memory checks on the loaded weights (zero disk writes):

### 5.1 Public Sentinel Inputs

All three sentinel feature vectors use the same deterministic UUIDs:
- `card_uid = "01900000-0000-7000-8000-000000000001"`
- `note_uid = Some("01900000-0000-7000-8000-000000000002")`
- `deck_uid = Some("01900000-0000-7000-8000-000000000003")`
- `preset_uid = Some("01900000-0000-7000-8000-000000000004")`

| Field | S1 (First Committed Review) | S2 (`InstantQuery`, `skip=true`) | S3 (2nd Committed Review) |
| --- | --- | --- | --- |
| `is_first_review` | `true` | `false` | `false` |
| `elapsed_days` / `cum` | `0.0` / `0.0` | `3.0` / `3.0` | `3.0` / `3.0` |
| `elapsed_seconds` / `cum` | `0.0` / `0.0` | `259200.0` / `259200.0` | `259200.0` / `259200.0` |
| `duration_ms` | `4200` | `0` | `5100` |
| `rating` | `Some(Good)` (3) | `None` | `Some(Hard)` (2) |
| `state_before` | `New` (0) | `Review` (2) | `Review` (2) |
| `is_query` | `false` | `true` | `false` |
| `day_offset` / `day_offset_diff` | `10` / `0` | `13` / `3` | `13` / `3` |
| `first_review_day` | `None` (uses `10`) | `Some(10)` | `Some(10)` |
| `diff_new_cards` / `diff_reviews` | `0` / `0` | `5` / `42` | `5` / `42` |
| `cum_new_cards_today` / `cum_reviews_today` | `1` / `0` | `2` / `15` | `2` / `15` |

### 5.2 What Each Sentinel Verifies

1. **S1 (Zero-state first step)**: Starting from `RwkvFiveState.fresh()`, runs `S1` with `skip = false`. Asserts `|sum(out_w) - 1.0| < 1e-5`, `|sum(out_p) - 1.0| < 1e-5`, all 5 updated entity states are finite, and `R_curve(86400 s)` is finite and strictly inside `(0.0, 1.0)`.
2. **S2 (`skip = true` bit-invariance)**: Runs `S2` with `skip = true` on the S1 state and asserts all 5 entity states remain **bit-for-bit identical** to before S2.
3. **S3 (State evolution & `l0.v.*` bypass)**: Runs `S3` with `skip = false` and asserts finite, non-degenerate state evolution relative to S1. Then perturbs all 15 `m{0..4}.l0.tm.v.{a,b,bias}` tensors by `+37.25f32`, re-runs S1 from fresh state, verifies bit-for-bit identical output and state, and restores the weights.
4. **S4 (Optional reference parity)**: If `recolo.sentinel_digest` (`Float32[260]`) is present, asserts `max_abs_err(actual_s1_packed, expected) <= 1e-4` (`PassedWithDigest`); otherwise records `PassedBasic`.

---

## 6. Offline Verification & Troubleshooting Guide

| `RwkvLoadError` | Gate | Likely Root Cause | Fix |
| --- | --- | --- | --- |
| `FileTooLarge` | Gate 1 | File exceeds 64 MiB | Ensure only the 504 `f32` tensors (~11.05 MiB) and compact metadata are written. |
| `ContainerInvalid` / `UnsupportedVersion` | Gate 1 | GGUF v2, truncated file, duplicate KV, or overlapping offsets | Write strict GGUF v3 with aligned non-overlapping tensor data and unique KV keys. |
| `MissingKv` / `InvalidKvType` | Gate 2 | Missing one of the 14 required keys, or wrong scalar/array type (e.g. `INT32` instead of `UINT32`) | Match exact GGUF types in §3.1 (`UINT32`, `FLOAT32`, `BOOL`, `STRING`, `ARRAY<STRING>`, `ARRAY<UINT32>`). |
| `FeatureSchemaMismatch` | Gate 2 | `recolo.feature_schema_sha256` does not match locked v1 digest | Verify your model was trained against the 92-dim v1 schema and emit `2f9d0cdf3b583f8e583fb769a8142d736bdd0940a2862961a251bd6a80bfbbf2`. |
| `ManifestDigestMismatch` | Gate 2 | Wrong KV formatting, unsorted tensor list, or wrong float bit encoding in `recolo.manifest_sha256` | Follow §3.3 byte-for-byte (ASCII-sorted 504 tensor names, NUL terminator, `<IIQQQQ`, LE `f32` bits for `ln_eps`/`gn_eps`). |
| `WrongTensorCount` | Gate 2 | Omitted the 15 `m{0..4}.l0.tm.v.{a,b,bias}` tensors (489 instead of 504) or included extra buffers | Export all 504 tensors listed in §4.3, including all 15 `l0.tm.v.*` tensors. |
| `WrongTensorShape` | Gate 2 | Emitted PyTorch `[out, in]` instead of GGUF `[in, out]` (`ne[0]=in, ne[1]=out`) | Reverse shape tuples `(out, in) -> [in, out]` without transposing contiguous row-major `f32` data. |
| `WrongTensorDtype` / `NonFiniteWeight` | Gate 2 | Exported `fp16`/`bf16` weights or checkpoint contains NaN/Inf | Cast all tensors to IEEE-754 `f32` (`GGML_TYPE_F32 = 0`) and assert `torch.isfinite(t).all()` before writing. |
| `SentinelS1Failed` / `SentinelS3Failed` | Gate 3 | Corrupted weights, zeroed/exploded layers, or broken softmax/curve range | Inspect source checkpoint outputs on S1/S3 in Python first. |
| `SentinelS4Mismatch` | Gate 3 | Weight matrix was accidentally transposed, `deck`/`note` modules were swapped, or `first_review_day` was double-subtracted | Verify `ne[0]=in, ne[1]=out` (no raw transpose), check `m1=deck` vs `m2=note`, and verify S1 feature vector matches `pkg/domain/rwkv_features.blood`. |
