use crate::dj_engine::DjTrackMatch;
use crate::library_db::{
    compute_track_key, load_all_curated_tags, lookup_curated_tags_in_map, with_connection,
    CuratedTrackTags,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const MODELS_DIR_NAME: &str = "models";
pub const MODEL_FILE_NAME: &str = "all-MiniLM-L6-v2.onnx";
pub const TOKENIZER_FILE_NAME: &str = "tokenizer.json";
#[cfg(target_os = "windows")]
pub const ORT_DLL_FILE_NAME: &str = "onnxruntime.dll";
#[cfg(target_os = "macos")]
pub const ORT_DLL_FILE_NAME: &str = "libonnxruntime.dylib";
#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
pub const ORT_DLL_FILE_NAME: &str = "libonnxruntime.so";
pub const DEFAULT_MODEL_ID: &str = "sentence-transformers/all-MiniLM-L6-v2";
pub const MODEL_DOWNLOAD_URL: &str =
    "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx";
pub const TOKENIZER_DOWNLOAD_URL: &str =
    "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/main/tokenizer.json";
pub const ORT_ZIP_DOWNLOAD_URL: &str =
    "https://github.com/microsoft/onnxruntime/releases/download/v1.20.1/onnxruntime-win-x64-1.20.1.zip";
const PENDING_CLEANUP_FILE: &str = "pending_cleanup.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartMatchDownloadProgress {
    pub step: usize,
    pub total_steps: usize,
    pub file: String,
    pub message: String,
}

/// Hardcoded manifest and SHA-256 checksums verified before loading any downloaded
/// ONNX weights, tokenizer, or runtime library.
#[derive(Debug, Clone, Copy)]
pub struct ModelManifest {
    pub model_id: &'static str,
    pub model_file: &'static str,
    pub model_sha256: &'static str,
    pub tokenizer_file: &'static str,
    pub tokenizer_sha256: &'static str,
    pub ort_dylib_file: &'static str,
    pub ort_dylib_sha256: &'static str,
    pub embedding_dim: usize,
    pub max_seq_len: usize,
}

/// Pinned manifest for opt-in Smart Match (all-MiniLM-L6-v2 INT8 quantized ONNX, Apache-2.0)
/// paired with Microsoft ONNX Runtime v1.20.1 (win-x64 CPU, MIT).
pub const DEFAULT_MANIFEST: ModelManifest = ModelManifest {
    model_id: DEFAULT_MODEL_ID,
    model_file: MODEL_FILE_NAME,
    model_sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
    tokenizer_file: TOKENIZER_FILE_NAME,
    tokenizer_sha256: "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
    ort_dylib_file: ORT_DLL_FILE_NAME,
    ort_dylib_sha256: "4cb41e89b8bf30578e1dd95e9c40292d61974a4bfcd666409302c4f0c5aa8ce0",
    embedding_dim: 384,
    max_seq_len: 128,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartMatchStatus {
    pub available: bool,
    pub model_id: String,
    pub models_dir: String,
    pub model_present: bool,
    pub tokenizer_present: bool,
    pub ort_runtime_present: bool,
    pub checksum_verified: bool,
    pub indexed_track_count: usize,
    pub cold_start_note: Option<String>,
    pub status_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeleteModelResult {
    pub removed_files: Vec<String>,
    pub missing_files: Vec<String>,
    pub deferred_files: Vec<String>,
    pub deferred_cleanup: bool,
    pub cleared_embeddings: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenizedInput {
    pub input_ids: Vec<i64>,
    pub attention_mask: Vec<i64>,
    pub token_type_ids: Vec<i64>,
}

pub fn models_dir(app_data_path: &Path) -> PathBuf {
    app_data_path.join(MODELS_DIR_NAME)
}

/// Computes the lowercase hex SHA-256 digest of a file using streaming 64 KiB reads.
pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path)
        .map_err(|e| format!("Failed to open '{}' for SHA-256 check: {}", path.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read '{}': {}", path.display(), e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    Ok(hex)
}

/// Verifies a file's SHA-256 digest against a 64-character hex string.
pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> Result<(), String> {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid expected SHA-256 hex digest for '{}'",
            path.display()
        ));
    }
    let actual = compute_file_sha256(path)?;
    if actual != expected {
        return Err(format!(
            "SHA-256 mismatch for '{}': expected {}, got {}",
            path.display(),
            expected,
            actual
        ));
    }
    Ok(())
}

/// Verifies all files required by `manifest` before loading the ONNX runtime or model.
pub fn verify_manifest_files(models_dir: &Path, manifest: &ModelManifest) -> Result<(), String> {
    let model_path = models_dir.join(manifest.model_file);
    let tokenizer_path = models_dir.join(manifest.tokenizer_file);
    let dylib_path = models_dir.join(manifest.ort_dylib_file);

    verify_file_sha256(&dylib_path, manifest.ort_dylib_sha256)?;
    verify_file_sha256(&tokenizer_path, manifest.tokenizer_sha256)?;
    verify_file_sha256(&model_path, manifest.model_sha256)?;
    Ok(())
}

/// Builds semantic prose for embedding.
/// Hard invariant: embeds only semantic prose (vibe_summary + tag descriptions), never raw numbers
/// like `bpm: 132`. Cold-start fallback embeds `"{genre} - {title} by {artist}"`.
pub fn build_embedding_text(
    title: &str,
    artist: &str,
    genre: Option<&str>,
    curated: Option<&CuratedTrackTags>,
) -> String {
    if let Some(tags) = curated {
        let mut parts: Vec<String> = Vec::new();
        let summary = tags.vibe_summary.trim();
        if !summary.is_empty() {
            parts.push(summary.to_string());
        }
        if !tags.genres.is_empty() {
            parts.push(format!("genres: {}", tags.genres.join(", ")));
        }
        if !tags.moods.is_empty() {
            parts.push(format!("moods: {}", tags.moods.join(", ")));
        }
        if !tags.activities.is_empty() {
            parts.push(format!("activities: {}", tags.activities.join(", ")));
        }
        if let Some(ref vocal) = tags.vocal_type {
            let v = vocal.trim();
            if !v.is_empty() {
                parts.push(format!("vocals: {}", v));
            }
        }
        if let Some(ref lang) = tags.language {
            let l = lang.trim();
            if !l.is_empty() {
                parts.push(format!("language: {}", l));
            }
        }
        if !parts.is_empty() {
            return parts.join(". ");
        }
    }

    let clean_title = title.trim();
    let clean_artist = artist.trim();
    match genre.map(str::trim).filter(|g| !g.is_empty()) {
        Some(g) => format!("{} - {} by {}", g, clean_title, clean_artist),
        None => format!("{} by {}", clean_title, clean_artist),
    }
}

/// Pure-Rust WordPiece tokenizer reading standard HuggingFace `tokenizer.json` vocabularies.
/// Avoids C++ `tokenizers` native build dependencies on Windows.
pub struct WordPieceTokenizer {
    vocab: HashMap<String, i64>,
    unk_id: i64,
    cls_id: i64,
    sep_id: i64,
    pad_id: i64,
    max_seq_len: usize,
}

impl WordPieceTokenizer {
    pub fn from_vocab(vocab: HashMap<String, i64>, max_seq_len: usize) -> Self {
        let unk_id = *vocab.get("[UNK]").unwrap_or(&100);
        let cls_id = *vocab.get("[CLS]").unwrap_or(&101);
        let sep_id = *vocab.get("[SEP]").unwrap_or(&102);
        let pad_id = *vocab.get("[PAD]").unwrap_or(&0);
        Self {
            vocab,
            unk_id,
            cls_id,
            sep_id,
            pad_id,
            max_seq_len: max_seq_len.max(4),
        }
    }

    pub fn from_tokenizer_json(path: &Path, max_seq_len: usize) -> Result<Self, String> {
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed to read tokenizer '{}': {}", path.display(), e))?;
        let parsed: serde_json::Value = serde_json::from_str(&content)
            .map_err(|e| format!("Invalid tokenizer.json '{}': {}", path.display(), e))?;
        let vocab_obj = parsed
            .get("model")
            .and_then(|m| m.get("vocab"))
            .and_then(|v| v.as_object())
            .ok_or_else(|| "tokenizer.json missing model.vocab object".to_string())?;

        let mut vocab = HashMap::with_capacity(vocab_obj.len());
        for (tok, id_val) in vocab_obj {
            if let Some(id) = id_val.as_i64() {
                vocab.insert(tok.clone(), id);
            }
        }
        Ok(Self::from_vocab(vocab, max_seq_len))
    }

    pub fn encode(&self, text: &str) -> TokenizedInput {
        let mut ids = Vec::with_capacity(self.max_seq_len);
        ids.push(self.cls_id);

        let max_word_tokens = self.max_seq_len.saturating_sub(2);
        'outer: for word in basic_tokenize(text) {
            let mut sub_tokens = self.wordpiece_split(&word);
            for tok_id in sub_tokens.drain(..) {
                if ids.len() - 1 >= max_word_tokens {
                    break 'outer;
                }
                ids.push(tok_id);
            }
        }

        ids.push(self.sep_id);
        let len = ids.len();
        let attention_mask = vec![1i64; len];
        let token_type_ids = vec![0i64; len];

        TokenizedInput {
            input_ids: ids,
            attention_mask,
            token_type_ids,
        }
    }

    pub fn pad_id(&self) -> i64 {
        self.pad_id
    }

    fn wordpiece_split(&self, word: &str) -> Vec<i64> {
        if word.is_empty() {
            return Vec::new();
        }
        if let Some(&id) = self.vocab.get(word) {
            return vec![id];
        }

        let chars: Vec<(usize, char)> = word.char_indices().collect();
        let mut start_idx = 0usize;
        let mut output = Vec::new();

        while start_idx < chars.len() {
            let mut end_idx = chars.len();
            let mut found: Option<i64> = None;

            while start_idx < end_idx {
                let byte_start = chars[start_idx].0;
                let byte_end = if end_idx == chars.len() {
                    word.len()
                } else {
                    chars[end_idx].0
                };
                let slice = &word[byte_start..byte_end];
                let candidate = if start_idx == 0 {
                    slice.to_string()
                } else {
                    format!("##{}", slice)
                };
                if let Some(&id) = self.vocab.get(&candidate) {
                    found = Some(id);
                    break;
                }
                end_idx -= 1;
            }

            if let Some(id) = found {
                output.push(id);
                start_idx = end_idx;
            } else {
                return vec![self.unk_id];
            }
        }
        output
    }
}

fn basic_tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in text.to_lowercase().chars() {
        if ch.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else if ch.is_ascii_punctuation() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            tokens.push(ch.to_string());
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub fn ensure_embeddings_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS track_embeddings (
             track_key TEXT PRIMARY KEY,
             model_id TEXT NOT NULL,
             vector_blob BLOB NOT NULL
         );",
    )
    .map_err(|e| format!("Failed to initialize track_embeddings table: {}", e))
}

pub fn encode_f32_le(vector: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(vector.len() * 4);
    for &v in vector {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    bytes
}

pub fn decode_f32_le(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() % 4 != 0 {
        return Err(format!(
            "Invalid f32 vector blob length: {} (not divisible by 4)",
            bytes.len()
        ));
    }
    let mut vec = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        vec.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(vec)
}

pub fn l2_normalize(vector: &mut [f32]) {
    let norm = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 1e-12 {
        for v in vector.iter_mut() {
            *v /= norm;
        }
    }
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || b.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut norm_a = 0.0f32;
    let mut norm_b = 0.0f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        dot / denom
    }
}

pub fn upsert_track_embedding(
    app_data_path: &Path,
    track_key: &str,
    model_id: &str,
    vector: &[f32],
) -> Result<(), String> {
    let blob = encode_f32_le(vector);
    with_connection(app_data_path, |conn| {
        ensure_embeddings_table(conn)?;
        conn.execute(
            "INSERT INTO track_embeddings (track_key, model_id, vector_blob)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(track_key) DO UPDATE SET
                 model_id = excluded.model_id,
                 vector_blob = excluded.vector_blob",
            params![track_key, model_id, blob],
        )
        .map_err(|e| format!("Failed to upsert track embedding: {}", e))?;
        Ok(())
    })
}

pub fn upsert_track_embeddings_batch(
    app_data_path: &Path,
    model_id: &str,
    items: &[(String, Vec<f32>)],
) -> Result<usize, String> {
    with_connection(app_data_path, |conn| {
        ensure_embeddings_table(conn)?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to begin embedding transaction: {}", e))?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO track_embeddings (track_key, model_id, vector_blob)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(track_key) DO UPDATE SET
                         model_id = excluded.model_id,
                         vector_blob = excluded.vector_blob",
                )
                .map_err(|e| format!("Failed to prepare embedding upsert: {}", e))?;
            for (track_key, vector) in items {
                let blob = encode_f32_le(vector);
                stmt.execute(params![track_key, model_id, blob])
                    .map_err(|e| format!("Failed to insert embedding for {}: {}", track_key, e))?;
                count += 1;
            }
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit embedding transaction: {}", e))?;
        Ok(count)
    })
}

pub fn load_track_embeddings(
    app_data_path: &Path,
    model_id: Option<&str>,
) -> Result<HashMap<String, Vec<f32>>, String> {
    with_connection(app_data_path, |conn| {
        ensure_embeddings_table(conn)?;
        let mut out = HashMap::new();
        if let Some(mid) = model_id {
            let mut stmt = conn
                .prepare("SELECT track_key, vector_blob FROM track_embeddings WHERE model_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![mid], |row| {
                    let key: String = row.get(0)?;
                    let blob: Vec<u8> = row.get(1)?;
                    Ok((key, blob))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (key, blob) = row.map_err(|e| e.to_string())?;
                if let Ok(vec) = decode_f32_le(&blob) {
                    out.insert(key, vec);
                }
            }
        } else {
            let mut stmt = conn
                .prepare("SELECT track_key, vector_blob FROM track_embeddings")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| {
                    let key: String = row.get(0)?;
                    let blob: Vec<u8> = row.get(1)?;
                    Ok((key, blob))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (key, blob) = row.map_err(|e| e.to_string())?;
                if let Ok(vec) = decode_f32_le(&blob) {
                    out.insert(key, vec);
                }
            }
        }
        Ok(out)
    })
}

pub fn count_track_embeddings(app_data_path: &Path) -> Result<usize, String> {
    with_connection(app_data_path, |conn| {
        ensure_embeddings_table(conn)?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM track_embeddings", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(count.max(0) as usize)
    })
}

pub fn clear_track_embeddings(app_data_path: &Path) -> Result<usize, String> {
    with_connection(app_data_path, |conn| {
        ensure_embeddings_table(conn)?;
        let deleted = conn
            .execute("DELETE FROM track_embeddings", [])
            .map_err(|e| e.to_string())?;
        Ok(deleted)
    })
}

/// Reranks candidate tracks using cosine similarity against `query_vec`.
/// Blends the existing rule score with semantic similarity and returns how many tracks matched.
pub fn rerank_tracks_by_similarity(
    tracks: &mut [DjTrackMatch],
    query_vec: &[f32],
    embeddings: &HashMap<String, Vec<f32>>,
    semantic_weight: f32,
) -> usize {
    if tracks.is_empty() || query_vec.is_empty() || embeddings.is_empty() {
        return 0;
    }
    let w = semantic_weight.clamp(0.0, 1.0);
    let mut matched = 0usize;
    for track in tracks.iter_mut() {
        if let Some(vec) = embeddings.get(&track.track_key) {
            let sim = cosine_similarity(query_vec, vec);
            track.score = (1.0 - w) * track.score + w * sim.max(0.0);
            if sim > 0.25 && !track.match_reasons.iter().any(|r| r == "semantic match") {
                track.match_reasons.push("semantic match".to_string());
            }
            matched += 1;
        }
    }
    if matched > 0 {
        tracks.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.title.cmp(&b.title))
        });
    }
    matched
}

static ORT_INIT_RESULT: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();

fn ensure_ort_initialized(dylib_path: &Path) -> Result<&'static ort::environment::Environment, String> {
    let result = ORT_INIT_RESULT.get_or_init(|| {
        ort::init_from(dylib_path)
            .map_err(|e| format!("Failed to load ONNX Runtime from '{}': {}", dylib_path.display(), e))?
            .build()
            .map_err(|e| format!("Failed to build ONNX Runtime environment: {}", e))
    });
    result.as_ref().map_err(Clone::clone)
}

pub struct SmartMatchSession {
    session: Mutex<ort::session::Session>,
    tokenizer: WordPieceTokenizer,
    model_id: String,
}

impl SmartMatchSession {
    pub fn load(app_data_path: &Path, manifest: &ModelManifest) -> Result<Self, String> {
        let dir = models_dir(app_data_path);
        verify_manifest_files(&dir, manifest)?;

        let dylib_path = dir.join(manifest.ort_dylib_file);
        let tokenizer_path = dir.join(manifest.tokenizer_file);
        let model_path = dir.join(manifest.model_file);

        let env = ensure_ort_initialized(&dylib_path)?;
        let tokenizer = WordPieceTokenizer::from_tokenizer_json(&tokenizer_path, manifest.max_seq_len)?;
        let session = ort::session::Session::builder(env)
            .map_err(|e| format!("Failed to create ORT session builder: {}", e))?
            .commit_from_file(&model_path)
            .map_err(|e| format!("Failed to load ONNX model '{}': {}", model_path.display(), e))?;

        Ok(Self {
            session: Mutex::new(session),
            tokenizer,
            model_id: manifest.model_id.to_string(),
        })
    }

    pub fn model_id(&self) -> &str {
        &self.model_id
    }

    pub fn embed_text(&self, text: &str) -> Result<Vec<f32>, String> {
        let tok = self.tokenizer.encode(text);
        let seq_len = tok.input_ids.len();

        let input_ids = ort::value::Tensor::from_array(([1usize, seq_len], tok.input_ids.clone()))
            .map_err(|e| format!("Failed to build input_ids tensor: {}", e))?;
        let attention_mask =
            ort::value::Tensor::from_array(([1usize, seq_len], tok.attention_mask.clone()))
                .map_err(|e| format!("Failed to build attention_mask tensor: {}", e))?;
        let token_type_ids =
            ort::value::Tensor::from_array(([1usize, seq_len], tok.token_type_ids.clone()))
                .map_err(|e| format!("Failed to build token_type_ids tensor: {}", e))?;

        let mut session = self
            .session
            .lock()
            .map_err(|_| "Failed to lock ONNX session".to_string())?;
        let outputs = session
            .run(ort::inputs![
                "input_ids" => input_ids,
                "attention_mask" => attention_mask,
                "token_type_ids" => token_type_ids,
            ])
            .map_err(|e| format!("ONNX inference failed: {}", e))?;

        let (shape, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract f32 output tensor: {}", e))?;

        let mut pooled = if shape.len() == 3 {
            let hidden = shape[2] as usize;
            let tokens = (shape[1] as usize).min(seq_len);
            let mut acc = vec![0.0f32; hidden];
            let mut count = 0.0f32;
            for t in 0..tokens {
                if tok.attention_mask[t] == 0 {
                    continue;
                }
                let offset = t * hidden;
                for h in 0..hidden {
                    acc[h] += data[offset + h];
                }
                count += 1.0;
            }
            if count > 0.0 {
                for v in &mut acc {
                    *v /= count;
                }
            }
            acc
        } else if shape.len() == 2 {
            let hidden = shape[1] as usize;
            data.iter().take(hidden).copied().collect()
        } else {
            return Err(format!("Unexpected ONNX output tensor rank: {}", shape.len()));
        };

        l2_normalize(&mut pooled);
        Ok(pooled)
    }
}

/// Inspects Smart Match model files, checksums, and index state without loading ONNX into memory.
pub fn get_smart_match_status(app_data_path: &Path) -> SmartMatchStatus {
    let dir = models_dir(app_data_path);
    let model_present = dir.join(DEFAULT_MANIFEST.model_file).exists();
    let tokenizer_present = dir.join(DEFAULT_MANIFEST.tokenizer_file).exists();
    let ort_runtime_present = dir.join(DEFAULT_MANIFEST.ort_dylib_file).exists();

    let (checksum_verified, status_message) =
        if model_present && tokenizer_present && ort_runtime_present {
            match verify_manifest_files(&dir, &DEFAULT_MANIFEST) {
                Ok(()) => (true, None),
                Err(err) => (false, Some(err)),
            }
        } else {
            (
                false,
                Some("Smart Match model pack is not installed.".to_string()),
            )
        };

    let indexed_track_count = count_track_embeddings(app_data_path).unwrap_or(0);
    let curated_count = load_all_curated_tags(app_data_path)
        .map(|v| v.len())
        .unwrap_or(0);
    let cold_start_note = if curated_count == 0 {
        Some("Works best once tracks are curated; currently using title/artist/genre fallback.".to_string())
    } else {
        None
    };

    SmartMatchStatus {
        available: checksum_verified,
        model_id: DEFAULT_MANIFEST.model_id.to_string(),
        models_dir: dir.display().to_string(),
        model_present,
        tokenizer_present,
        ort_runtime_present,
        checksum_verified,
        indexed_track_count,
        cold_start_note,
        status_message,
    }
}

fn is_windows_sharing_violation(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(32) | Some(33) | Some(5))
        || err.kind() == std::io::ErrorKind::PermissionDenied
}

/// Downloads the official Smart Match model files directly from Hugging Face and Microsoft GitHub Releases,
/// verifies every file's pinned SHA-256 digest before moving it into place, and rebuilds the local index.
pub fn download_smart_match_model<F>(
    app_data_path: &Path,
    mut on_progress: F,
) -> Result<usize, String>
where
    F: FnMut(SmartMatchDownloadProgress),
{
    let dir = models_dir(app_data_path);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create models dir '{}': {}", dir.display(), e))?;

    let tmp_dir = dir.join(".download_tmp");
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| format!("Failed to create temp dir '{}': {}", tmp_dir.display(), e))?;

    let result = (|| -> Result<usize, String> {
        let model_part = tmp_dir.join(DEFAULT_MANIFEST.model_file);
        let tok_part = tmp_dir.join(DEFAULT_MANIFEST.tokenizer_file);
        let zip_part = tmp_dir.join("onnxruntime.zip");
        let dll_extract_dir = tmp_dir.join("ort_extract");

        on_progress(SmartMatchDownloadProgress {
            step: 1,
            total_steps: 4,
            file: DEFAULT_MANIFEST.model_file.to_string(),
            message: "Downloading model from Hugging Face (21.9 MB)...".to_string(),
        });
        download_https_file(MODEL_DOWNLOAD_URL, &model_part)?;
        verify_file_sha256(&model_part, DEFAULT_MANIFEST.model_sha256)?;
        std::fs::rename(&model_part, dir.join(DEFAULT_MANIFEST.model_file))
            .map_err(|e| format!("Failed to install model file: {}", e))?;

        on_progress(SmartMatchDownloadProgress {
            step: 2,
            total_steps: 4,
            file: DEFAULT_MANIFEST.tokenizer_file.to_string(),
            message: "Downloading tokenizer from Hugging Face (0.4 MB)...".to_string(),
        });
        download_https_file(TOKENIZER_DOWNLOAD_URL, &tok_part)?;
        verify_file_sha256(&tok_part, DEFAULT_MANIFEST.tokenizer_sha256)?;
        std::fs::rename(&tok_part, dir.join(DEFAULT_MANIFEST.tokenizer_file))
            .map_err(|e| format!("Failed to install tokenizer file: {}", e))?;

        on_progress(SmartMatchDownloadProgress {
            step: 3,
            total_steps: 4,
            file: DEFAULT_MANIFEST.ort_dylib_file.to_string(),
            message: "Downloading ONNX Runtime from Microsoft GitHub (11.0 MB)...".to_string(),
        });
        download_https_file(ORT_ZIP_DOWNLOAD_URL, &zip_part)?;
        std::fs::create_dir_all(&dll_extract_dir)
            .map_err(|e| format!("Failed to create extract dir: {}", e))?;
        extract_onnxruntime_dll(&zip_part, &dll_extract_dir, &dir.join(DEFAULT_MANIFEST.ort_dylib_file))?;

        on_progress(SmartMatchDownloadProgress {
            step: 4,
            total_steps: 4,
            file: "track_embeddings".to_string(),
            message: "Building local track embedding index...".to_string(),
        });
        rebuild_smart_match_index(app_data_path)
    })();

    let _ = std::fs::remove_dir_all(&tmp_dir);
    result
}

fn download_https_file(url: &str, dest: &Path) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err(format!("Refusing non-HTTPS download URL: {}", url));
    }
    let output = std::process::Command::new("curl.exe")
        .args([
            "-fSL",
            "--proto",
            "=https",
            "--tlsv1.2",
            "--connect-timeout",
            "15",
            "--max-time",
            "300",
            "-o",
        ])
        .arg(dest)
        .arg(url)
        .output()
        .map_err(|e| format!("Failed to launch curl.exe for download: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Download failed for {}: {}", url, stderr.trim()));
    }
    Ok(())
}

fn extract_onnxruntime_dll(zip_path: &Path, extract_dir: &Path, dest: &Path) -> Result<(), String> {
    let status = std::process::Command::new("tar.exe")
        .args(["-xf"])
        .arg(zip_path)
        .args(["-C"])
        .arg(extract_dir)
        .output()
        .map_err(|e| format!("Failed to launch tar.exe to extract archive: {}", e))?;

    if !status.status.success() {
        let stderr = String::from_utf8_lossy(&status.stderr);
        return Err(format!("Failed to extract ONNX Runtime archive: {}", stderr.trim()));
    }

    let found = find_file_recursive(extract_dir, DEFAULT_MANIFEST.ort_dylib_file)
        .ok_or_else(|| format!("{} not found inside downloaded archive.", DEFAULT_MANIFEST.ort_dylib_file))?;

    verify_file_sha256(&found, DEFAULT_MANIFEST.ort_dylib_sha256)?;
    std::fs::rename(&found, dest)
        .map_err(|e| format!("Failed to install {}: {}", DEFAULT_MANIFEST.ort_dylib_file, e))
}

fn find_file_recursive(dir: &Path, file_name: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, file_name) {
                return Some(found);
            }
        } else if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case(file_name))
        {
            return Some(path);
        }
    }
    None
}

/// Removes `.onnx` and `tokenizer.json` immediately and handles `onnxruntime.dll` Windows
/// sharing violations gracefully by recording deferred cleanup instead of failing.
pub fn delete_smart_match_model(app_data_path: &Path) -> Result<DeleteModelResult, String> {
    let dir = models_dir(app_data_path);
    let mut removed_files = Vec::new();
    let mut missing_files = Vec::new();
    let mut deferred_files = Vec::new();

    for file_name in [
        DEFAULT_MANIFEST.model_file,
        DEFAULT_MANIFEST.tokenizer_file,
        DEFAULT_MANIFEST.ort_dylib_file,
    ] {
        let path = dir.join(file_name);
        if !path.exists() {
            missing_files.push(file_name.to_string());
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => removed_files.push(file_name.to_string()),
            Err(err) => {
                if file_name == DEFAULT_MANIFEST.ort_dylib_file && is_windows_sharing_violation(&err)
                {
                    deferred_files.push(file_name.to_string());
                } else {
                    return Err(format!("Failed to delete '{}': {}", path.display(), err));
                }
            }
        }
    }

    let deferred_cleanup = !deferred_files.is_empty();
    let marker_path = dir.join(PENDING_CLEANUP_FILE);
    if deferred_cleanup {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let payload = serde_json::to_string_pretty(&deferred_files).map_err(|e| e.to_string())?;
        let _ = std::fs::write(&marker_path, payload);
    } else if marker_path.exists() {
        let _ = std::fs::remove_file(&marker_path);
    }

    let cleared_embeddings = if app_data_path.join("library.db").exists() {
        clear_track_embeddings(app_data_path).unwrap_or(0)
    } else {
        0
    };

    Ok(DeleteModelResult {
        removed_files,
        missing_files,
        deferred_files,
        deferred_cleanup,
        cleared_embeddings,
    })
}

/// Rebuilds `track_embeddings` for all active tracks using the verified ONNX Smart Match model.
pub fn rebuild_smart_match_index(app_data_path: &Path) -> Result<usize, String> {
    let session = SmartMatchSession::load(app_data_path, &DEFAULT_MANIFEST)?;
    let curated_list = load_all_curated_tags(app_data_path).unwrap_or_default();
    let curated_map: HashMap<String, CuratedTrackTags> = curated_list
        .into_iter()
        .map(|t| (t.track_key.clone(), t))
        .collect();

    let rows: Vec<(String, String, String, Option<String>)> = with_connection(app_data_path, |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT artist, title, duration_secs, genre
                 FROM tracks
                 WHERE missing_since IS NULL",
            )
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map([], |row| {
                let artist: String = row.get(0)?;
                let title: String = row.get(1)?;
                let duration_secs: f64 = row.get(2)?;
                let genre: Option<String> = row.get(3)?;
                Ok((artist, title, duration_secs, genre))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in mapped {
            let (artist, title, duration_secs, genre) = row.map_err(|e| e.to_string())?;
            let key = compute_track_key(&artist, &title, duration_secs);
            let curated = lookup_curated_tags_in_map(&curated_map, &key);
            let prose = build_embedding_text(&title, &artist, genre.as_deref(), curated);
            out.push((key, title, prose, genre));
        }
        Ok(out)
    })?;

    let mut batch = Vec::with_capacity(rows.len());
    for (key, _title, prose, _genre) in rows {
        let vec = session.embed_text(&prose)?;
        batch.push((key, vec));
    }

    clear_track_embeddings(app_data_path)?;
    upsert_track_embeddings_batch(app_data_path, session.model_id(), &batch)
}

/// Reranks candidate tracks for `prompt` using the installed ONNX Smart Match model.
/// Returns the number of tracks that had stored embeddings matched.
pub fn rerank_query_with_smart_match(
    app_data_path: &Path,
    prompt: &str,
    tracks: &mut [DjTrackMatch],
) -> Result<usize, String> {
    if tracks.is_empty() {
        return Ok(0);
    }
    let session = SmartMatchSession::load(app_data_path, &DEFAULT_MANIFEST)?;
    let embeddings = load_track_embeddings(app_data_path, Some(session.model_id()))?;
    if embeddings.is_empty() {
        return Err("Smart Match index is empty; rebuild it first.".to_string());
    }
    let query_vec = session.embed_text(prompt)?;
    Ok(rerank_tracks_by_similarity(tracks, &query_vec, &embeddings, 0.55))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{}_{}_{}", prefix, std::process::id(), nanos));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn dummy_track(key: &str, title: &str, score: f32) -> DjTrackMatch {
        DjTrackMatch {
            track_key: key.to_string(),
            id: key.to_string(),
            title: title.to_string(),
            artist: "Artist".to_string(),
            album: "Album".to_string(),
            duration_secs: 180.0,
            bpm: Some(120),
            key_sig: Some("8A".to_string()),
            integrated_lufs: Some(-12.0),
            score,
            match_reasons: Vec::new(),
        }
    }

    #[test]
    fn verify_file_sha256_accepts_match_and_rejects_mismatch() {
        let dir = unique_temp_dir("prism_sha256");
        let path = dir.join("sample.bin");
        std::fs::write(&path, b"hello prism").unwrap();

        let digest = compute_file_sha256(&path).unwrap();
        assert_eq!(digest.len(), 64);
        assert!(verify_file_sha256(&path, &digest).is_ok());
        assert!(verify_file_sha256(&path, &digest.to_ascii_uppercase()).is_ok());

        let wrong = "0".repeat(64);
        let err = verify_file_sha256(&path, &wrong).unwrap_err();
        assert!(err.contains("SHA-256 mismatch"), "unexpected error: {}", err);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn embedding_text_uses_prose_only_and_cold_start_fallback() {
        let curated = CuratedTrackTags {
            track_key: "a|b|180".to_string(),
            genres: vec!["k-pop".to_string(), "synthpop".to_string()],
            moods: vec!["upbeat".to_string(), "energetic".to_string()],
            activities: vec!["gaming".to_string()],
            language: Some("ko".to_string()),
            vocal_type: Some("vocal".to_string()),
            track_version: Some("original".to_string()),
            aliases: vec![],
            energy: Some(9),
            corrected_bpm: Some(132),
            corrected_key: Some("8A".to_string()),
            vibe_summary: "Bright neon synth drive for late night coding".to_string(),
            confidence: "high".to_string(),
            source: "ai_batch".to_string(),
            updated_at: 0,
        };

        let prose = build_embedding_text("Title", "Artist", Some("Pop"), Some(&curated));
        assert!(prose.contains("Bright neon synth drive"));
        assert!(prose.contains("genres: k-pop, synthpop"));
        assert!(prose.contains("moods: upbeat, energetic"));
        assert!(prose.contains("activities: gaming"));
        assert!(prose.contains("vocals: vocal"));
        assert!(prose.contains("language: ko"));
        assert!(!prose.contains("132"), "must not embed raw BPM numbers: {}", prose);
        assert!(!prose.contains("bpm"), "must not embed bpm label: {}", prose);
        assert!(!prose.contains("energy:"), "must not embed raw energy numbers: {}", prose);

        let cold = build_embedding_text("Starlight", "Muse", Some("Alt Rock"), None);
        assert_eq!(cold, "Alt Rock - Starlight by Muse");

        let cold_no_genre = build_embedding_text("Starlight", "Muse", None, None);
        assert_eq!(cold_no_genre, "Starlight by Muse");
    }

    #[test]
    fn track_embeddings_roundtrip_and_cosine_rerank() {
        let dir = unique_temp_dir("prism_embeddings");
        upsert_track_embedding(&dir, "k1", DEFAULT_MODEL_ID, &[1.0, 0.0, 0.0]).unwrap();
        upsert_track_embedding(&dir, "k2", DEFAULT_MODEL_ID, &[0.0, 1.0, 0.0]).unwrap();
        upsert_track_embedding(&dir, "k3", DEFAULT_MODEL_ID, &[0.8, 0.6, 0.0]).unwrap();

        let loaded = load_track_embeddings(&dir, Some(DEFAULT_MODEL_ID)).unwrap();
        assert_eq!(loaded.len(), 3);
        assert_eq!(count_track_embeddings(&dir).unwrap(), 3);

        let mut tracks = vec![
            dummy_track("k2", "Unrelated", 0.5),
            dummy_track("k3", "Somewhat Similar", 0.5),
            dummy_track("k1", "Exact Vibe", 0.5),
        ];
        let matched = rerank_tracks_by_similarity(&mut tracks, &[1.0, 0.0, 0.0], &loaded, 0.8);
        assert_eq!(matched, 3);
        assert_eq!(tracks[0].track_key, "k1");
        assert_eq!(tracks[1].track_key, "k3");
        assert_eq!(tracks[2].track_key, "k2");
        assert!(tracks[0].match_reasons.iter().any(|r| r == "semantic match"));

        let cleared = clear_track_embeddings(&dir).unwrap();
        assert_eq!(cleared, 3);
        assert_eq!(count_track_embeddings(&dir).unwrap(), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_model_removes_weights_and_handles_missing_files() {
        let dir = unique_temp_dir("prism_delete_model");
        let mdir = models_dir(&dir);
        std::fs::create_dir_all(&mdir).unwrap();
        std::fs::write(mdir.join(DEFAULT_MANIFEST.model_file), b"weights").unwrap();
        std::fs::write(mdir.join(DEFAULT_MANIFEST.tokenizer_file), b"{}").unwrap();
        // Deliberately omit onnxruntime.dll to test missing-file handling.

        let result = delete_smart_match_model(&dir).unwrap();
        assert!(result.removed_files.contains(&DEFAULT_MANIFEST.model_file.to_string()));
        assert!(result.removed_files.contains(&DEFAULT_MANIFEST.tokenizer_file.to_string()));
        assert!(result.missing_files.contains(&DEFAULT_MANIFEST.ort_dylib_file.to_string()));
        assert!(!result.deferred_cleanup);
        assert!(!mdir.join(DEFAULT_MANIFEST.model_file).exists());
        assert!(!mdir.join(DEFAULT_MANIFEST.tokenizer_file).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wordpiece_tokenizer_encodes_with_cls_sep_and_subwords() {
        let mut vocab = HashMap::new();
        vocab.insert("[PAD]".to_string(), 0);
        vocab.insert("[UNK]".to_string(), 100);
        vocab.insert("[CLS]".to_string(), 101);
        vocab.insert("[SEP]".to_string(), 102);
        vocab.insert("up".to_string(), 200);
        vocab.insert("##beat".to_string(), 201);
        vocab.insert("pop".to_string(), 202);

        let tok = WordPieceTokenizer::from_vocab(vocab, 16);
        let enc = tok.encode("Upbeat pop");
        assert_eq!(enc.input_ids, vec![101, 200, 201, 202, 102]);
        assert_eq!(enc.attention_mask, vec![1, 1, 1, 1, 1]);
        assert_eq!(enc.token_type_ids, vec![0, 0, 0, 0, 0]);
    }

    #[test]
    #[ignore = "Requires installed Smart Match model pack in %APPDATA%\\com.prism.musicplayer\\models"]
    fn live_onnx_model_loads_and_ranks_vibes_semantically() {
        let app_data = std::path::PathBuf::from(std::env::var("APPDATA").unwrap())
            .join("com.prism.musicplayer");
        let status = get_smart_match_status(&app_data);
        assert!(
            status.available && status.checksum_verified,
            "Smart Match not ready: {:?}",
            status
        );

        let session = SmartMatchSession::load(&app_data, &DEFAULT_MANIFEST).unwrap();
        let q = session.embed_text("upbeat energetic k-pop dance anthem").unwrap();
        let pop = session
            .embed_text("Fierce, high-voltage electropop anthem propelled by heavy synth stabs and pounding club percussion")
            .unwrap();
        let ballad = session
            .embed_text("Sparse, deeply expressive piano ballad centered on resonant chords and aching vocals")
            .unwrap();

        assert_eq!(q.len(), 384);
        let sim_pop = cosine_similarity(&q, &pop);
        let sim_ballad = cosine_similarity(&q, &ballad);
        println!("sim_pop={:.4} sim_ballad={:.4}", sim_pop, sim_ballad);
        assert!(sim_pop > sim_ballad, "expected pop ({}) > ballad ({})", sim_pop, sim_ballad);

        let indexed = rebuild_smart_match_index(&app_data).unwrap();
        println!("indexed_tracks={}", indexed);
        assert!(indexed > 0);
    }
}
