import { describe, expect, it } from 'vitest';
import type { ChatBrainMode } from '../../types/player';
import {
  BRAIN_OPTIONS,
  buildExternalAiTaggingPrompt,
  formatCurationStats,
  isLoopbackHttpUrl,
  parseCuratedTagsImportJson,
} from './chatSettingsHelpers';

describe('BRAIN_OPTIONS', () => {
  it('covers every ChatBrainMode exactly once', () => {
    const expected: ChatBrainMode[] = ['auto', 'rules', 'smart_match', 'local_ai'];
    expect(BRAIN_OPTIONS.map((o) => o.id)).toEqual(expected);
  });
});

describe('buildExternalAiTaggingPrompt', () => {
  it('includes all required MCP-only safety and workflow rules', () => {
    const prompt = buildExternalAiTaggingPrompt();

    expect(prompt).toContain('prism_get_library_taxonomy');
    expect(prompt).toMatch(/once up front/i);
    expect(prompt).toContain('prism_get_uncurated_tracks');
    expect(prompt).toContain('after_track_key');
    expect(prompt).toContain('prism_upsert_track_tags');
    expect(prompt).toContain('force: false');
    expect(prompt).toContain('25–40');
    expect(prompt).toContain('track_key');
    expect(prompt).toMatch(/VERBATIM/i);
    expect(prompt).toContain('English');
    expect(prompt).toContain('vibe_summary');
    expect(prompt).toContain('audio files');
    expect(prompt).toContain('shell');
    expect(prompt).toContain('Python');
    expect(prompt).toContain('sqlite3');
    expect(prompt).toContain('%APPDATA%\\com.prism.musicplayer\\');
    expect(prompt).toContain('prism_mcp --mode curate');
  });

  it('clamps batchSize to the 25–40 range', () => {
    expect(buildExternalAiTaggingPrompt({ batchSize: 10 })).toContain('limit: 25');
    expect(buildExternalAiTaggingPrompt({ batchSize: 100 })).toContain('limit: 40');
    expect(buildExternalAiTaggingPrompt({ batchSize: 32 })).toContain('limit: 32');
  });
});

describe('formatCurationStats', () => {
  it('formats zero-track and populated stats cleanly', () => {
    expect(formatCurationStats(null)).toEqual({
      summary: 'Unavailable',
      percentage: 0,
      lastBackupLabel: 'Never',
      userEditedLabel: '0 user-edited',
    });

    const empty = formatCurationStats({
      total_tracks: 0,
      curated_tracks: 0,
      uncurated_tracks: 0,
      user_edited_tracks: 0,
      last_backup_at: null,
      backup_exists: false,
    });
    expect(empty.percentage).toBe(0);
    expect(empty.summary).toBe('0 / 0 curated (0%)');
    expect(empty.lastBackupLabel).toBe('Never');

    const populated = formatCurationStats({
      total_tracks: 1000,
      curated_tracks: 250,
      uncurated_tracks: 750,
      user_edited_tracks: 12,
      last_backup_at: 1735000000,
      backup_exists: true,
    });
    expect(populated.percentage).toBe(25);
    expect(populated.summary).toBe('250 / 1,000 curated (25%)');
    expect(populated.userEditedLabel).toBe('12 user-edited');
    expect(populated.lastBackupLabel).not.toBe('Never');
  });
});

describe('isLoopbackHttpUrl', () => {
  it('accepts strictly plain http loopback hosts and rejects external or https URLs', () => {
    expect(isLoopbackHttpUrl('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLoopbackHttpUrl('http://localhost:1234/v1')).toBe(true);
    expect(isLoopbackHttpUrl('http://[::1]:8080/v1')).toBe(true);
    expect(isLoopbackHttpUrl('https://127.0.0.1:11434/v1')).toBe(false);
    expect(isLoopbackHttpUrl('http://example.com:11434/v1')).toBe(false);
    expect(isLoopbackHttpUrl('http://user:pass@127.0.0.1:11434/v1')).toBe(false);
    expect(isLoopbackHttpUrl('')).toBe(false);
  });
});

describe('parseCuratedTagsImportJson', () => {
  it('parses an array and a { tags: [...] } wrapper', () => {
    const arrRes = parseCuratedTagsImportJson(
      JSON.stringify([
        {
          track_key: 'iu|lilac|214',
          genres: ['k-pop'],
          moods: ['upbeat'],
          energy: 8,
          vibe_summary: 'Bright retro disco-pop groove with airy vocals.',
        },
      ])
    );
    expect(arrRes.ok).toBe(true);
    if (arrRes.ok) {
      expect(arrRes.tags).toHaveLength(1);
      expect(arrRes.tags[0].track_key).toBe('iu|lilac|214');
      expect(arrRes.tags[0].energy).toBe(8);
    }

    const wrappedRes = parseCuratedTagsImportJson(
      JSON.stringify({
        tags: [{ track_key: 'artist|song|180', language: 'en' }],
      })
    );
    expect(wrappedRes.ok).toBe(true);
    if (wrappedRes.ok) {
      expect(wrappedRes.tags[0].language).toBe('en');
    }
  });

  it('rejects invalid JSON, empty arrays, missing track_key, and bad energy', () => {
    expect(parseCuratedTagsImportJson('{bad').ok).toBe(false);
    expect(parseCuratedTagsImportJson('[]').ok).toBe(false);
    expect(parseCuratedTagsImportJson(JSON.stringify([{ genres: ['pop'] }])).ok).toBe(false);
    expect(
      parseCuratedTagsImportJson(JSON.stringify([{ track_key: 'a|b|10', energy: 11 }])).ok
    ).toBe(false);
  });
});
