import type { ChatBrainMode } from '../../types/player';

export interface BrainOption {
  id: ChatBrainMode;
  label: string;
  badge: string;
  description: string;
}

export const SMART_MATCH_DOCS_URL =
  'https://github.com/secondjb/Prism-Music-Player/blob/master/docs/SMART_MATCH_SETUP.md';

export const BRAIN_OPTIONS: BrainOption[] = [
  {
    id: 'auto',
    label: 'Auto',
    badge: 'Recommended',
    description: 'Rules first, then Local AI or Smart Match for complex prompts.',
  },
  {
    id: 'rules',
    label: 'Rules',
    badge: '0 MB · Offline',
    description: 'Instant local matching by genre, mood, BPM, key, and loudness.',
  },
  {
    id: 'smart_match',
    label: 'Smart Match (ONNX)',
    badge: '33 MB · Local',
    description: 'Semantic similarity over vibe summaries plus hard filters.',
  },
  {
    id: 'local_ai',
    label: 'Local AI',
    badge: 'Loopback',
    description: 'Ollama, LM Studio, llama.cpp, or Jan on localhost.',
  },
];

export interface CurationStats {
  total_tracks: number;
  curated_tracks: number;
  uncurated_tracks: number;
  user_edited_tracks: number;
  last_backup_at: number | null;
  backup_exists: boolean;
}

export interface CuratedTrackTagInput {
  track_key: string;
  genres?: string[];
  moods?: string[];
  activities?: string[];
  language?: string;
  vocal_type?: string;
  track_version?: string;
  aliases?: string[];
  energy?: number;
  corrected_bpm?: number;
  corrected_key?: string;
  vibe_summary?: string;
  confidence?: string;
  source?: string;
}

export interface LocalAiServerInfo {
  name: string;
  base_url: string;
  models: string[];
  reachable: boolean;
}

export interface SmartMatchStatus {
  available?: boolean;
  model_installed?: boolean;
  installed?: boolean;
  model_id?: string | null;
  models_dir?: string;
  model_present?: boolean;
  tokenizer_present?: boolean;
  ort_runtime_present?: boolean;
  indexed_track_count?: number;
  indexed_tracks?: number;
  total_tracks?: number;
  checksum_verified?: boolean;
  download_size_mb?: number | null;
  cold_start_note?: string | null;
  status_message?: string | null;
}

export interface SmartMatchDownloadProgress {
  step: number;
  total_steps: number;
  file: string;
  message: string;
}

export interface FormattedCurationStats {
  summary: string;
  percentage: number;
  lastBackupLabel: string;
  userEditedLabel: string;
}

export function formatCurationStats(stats: CurationStats | null): FormattedCurationStats {
  if (!stats) {
    return {
      summary: 'Unavailable',
      percentage: 0,
      lastBackupLabel: 'Never',
      userEditedLabel: '0 user-edited',
    };
  }

  const total = Math.max(0, stats.total_tracks);
  const curated = Math.max(0, Math.min(stats.curated_tracks, total || stats.curated_tracks));
  const percentage = total > 0 ? Math.round((curated / total) * 100) : 0;

  let lastBackupLabel = 'Never';
  if (stats.last_backup_at != null && Number.isFinite(stats.last_backup_at) && stats.last_backup_at > 0) {
    // Support both Unix seconds and Unix milliseconds cleanly
    const ms = stats.last_backup_at < 1_000_000_000_000 ? stats.last_backup_at * 1000 : stats.last_backup_at;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) {
      lastBackupLabel = date.toLocaleString();
    }
  } else if (stats.backup_exists) {
    lastBackupLabel = 'Backup file present';
  }

  return {
    summary: `${curated.toLocaleString()} / ${total.toLocaleString()} curated (${percentage}%)`,
    percentage,
    lastBackupLabel,
    userEditedLabel: `${Math.max(0, stats.user_edited_tracks).toLocaleString()} user-edited`,
  };
}

export function isLoopbackHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:') return false;
    if (url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

export interface ExternalAiPromptOptions {
  batchSize?: number;
}

/**
 * Builds the copyable MCP-only external AI tagging prompt.
 * Designed for Antigravity, Claude Code, Codex, or any stdio MCP client
 * connected to `prism_mcp` (optionally `prism_mcp --mode curate`).
 */
export function buildExternalAiTaggingPrompt(options?: ExternalAiPromptOptions): string {
  const rawBatch = options?.batchSize ?? 30;
  const batchSize = Math.min(40, Math.max(25, Math.round(rawBatch)));

  return `You are curating music library tags for Prism Desktop via MCP tools ONLY.

Server setup (optional minimal mode):
- You can run \`prism_mcp --mode curate\` to expose only the 3 curation tools.

Required MCP-only workflow:
1. Call \`prism_get_library_taxonomy\` ONCE up front to see existing genres, moods, activities, and counts. Reuse existing canonical lowercase tags wherever they fit.
2. Fetch uncurated tracks using \`prism_get_uncurated_tracks\` with keyset pagination (\`after_track_key\`) and \`limit: ${batchSize}\`. Always process in batches of 25–40 tracks per batch (never fetch the whole library at once, never use offset pagination).
3. For each track in the batch, build a curated tag entry using:
   - \`track_key\`: copy VERBATIM from the tool response. Never alter, re-hash, or invent a \`track_key\`.
   - \`genres\`: 1–3 canonical lowercase tags (reuse taxonomy terms).
   - \`moods\`: 1–3 tags from the controlled mood list.
   - \`activities\`: 0–3 tags from the controlled activity list.
   - \`language\`: anchor on \`script_hint\` (\`ko\`, \`ja\`, \`zh\`, \`en\`, \`es\`, \`fr\`, \`instrumental\`, \`mixed\`, \`other\`).
   - \`vocal_type\`: \`vocal\` | \`instrumental\` | \`minimal-vocals\` | \`spoken\`.
   - \`track_version\`: \`original\` | \`remix\` | \`live\` | \`acoustic\` | \`cover\` | \`ost\` | \`sped-up\` | \`slowed\`.
   - \`aliases\`: optional romanized/native artist or title names (e.g. \`IU\` / \`아이유\`).
   - \`energy\`: integer \`1\`–\`10\` (cross-check against \`bpm\` and \`integrated_lufs\`).
   - \`vibe_summary\`: 1 concise English sentence describing the feel and style (no raw numbers like BPM or LUFS).
   - \`confidence\`: \`high\` | \`medium\` | \`low\` (use \`low\` honestly when unsure).
   - Do NOT guess \`corrected_bpm\` or \`corrected_key\` from memory—omit them.
4. Save each batch with \`prism_upsert_track_tags\` using \`force: false\` so existing \`user_edited\` tags are never overwritten.
5. Check the returned summary (\`updated\`, \`skipped_user_edited\`, \`rejected_keys\`, \`remaining_uncurated\`) and advance \`after_track_key\` to \`next_after_track_key\` until \`remaining_uncurated\` is 0 (or stop after your assigned batch count).

Strict safety rules (NO exceptions):
- Use MCP tools ONLY (\`prism_get_library_taxonomy\`, \`prism_get_uncurated_tracks\`, \`prism_upsert_track_tags\`).
- NEVER touch, read, edit, rename, move, or delete audio files.
- NEVER run shell commands, Python scripts, or \`sqlite3\` against \`%APPDATA%\\com.prism.musicplayer\\\`.
- Always pass \`force: false\` to \`prism_upsert_track_tags\`.`;
}

export type ImportParseResult =
  | { ok: true; tags: CuratedTrackTagInput[] }
  | { ok: false; error: string };

const STRING_ARRAY_FIELDS = ['genres', 'moods', 'activities', 'aliases'] as const;
const OPTIONAL_STRING_FIELDS = [
  'language',
  'vocal_type',
  'track_version',
  'corrected_key',
  'vibe_summary',
  'confidence',
  'source',
] as const;

export function parseCuratedTagsImportJson(raw: string): ImportParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'could not parse file'}`,
    };
  }

  let items: unknown;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { tags?: unknown }).tags)) {
    items = (parsed as { tags: unknown[] }).tags;
  } else {
    return {
      ok: false,
      error: 'Expected a JSON array of tag objects or an object with a "tags" array.',
    };
  }

  const list = items as unknown[];
  if (list.length === 0) {
    return { ok: false, error: 'The JSON file contains no curated tag entries.' };
  }

  const normalized: CuratedTrackTagInput[] = [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `Entry #${i + 1} is not a valid object.` };
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.track_key !== 'string' || !obj.track_key.trim()) {
      return { ok: false, error: `Entry #${i + 1} is missing a non-empty string "track_key".` };
    }

    const tag: CuratedTrackTagInput = { track_key: obj.track_key.trim() };

    for (const field of STRING_ARRAY_FIELDS) {
      if (obj[field] !== undefined) {
        if (!Array.isArray(obj[field]) || !obj[field].every((v) => typeof v === 'string')) {
          return { ok: false, error: `Entry #${i + 1} has invalid "${field}" (expected string[]).` };
        }
        tag[field] = obj[field] as string[];
      }
    }

    for (const field of OPTIONAL_STRING_FIELDS) {
      if (typeof obj[field] === 'string' && obj[field].trim()) {
        tag[field] = obj[field].trim();
      }
    }

    if (obj.energy !== undefined && obj.energy !== null) {
      if (typeof obj.energy !== 'number' || !Number.isFinite(obj.energy) || obj.energy < 1 || obj.energy > 10) {
        return { ok: false, error: `Entry #${i + 1} has invalid "energy" (expected 1–10).` };
      }
      tag.energy = Math.round(obj.energy);
    }

    if (obj.corrected_bpm !== undefined && obj.corrected_bpm !== null) {
      if (typeof obj.corrected_bpm !== 'number' || !Number.isFinite(obj.corrected_bpm) || obj.corrected_bpm <= 0) {
        return { ok: false, error: `Entry #${i + 1} has invalid "corrected_bpm".` };
      }
      tag.corrected_bpm = Math.round(obj.corrected_bpm);
    }

    normalized.push(tag);
  }

  return { ok: true, tags: normalized };
}
