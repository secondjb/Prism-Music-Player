use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const SETTINGS_FILENAME: &str = "gpui_lyrics_settings.json";
pub const MIN_BLUR_AMOUNT: f32 = 0.0;
pub const MAX_BLUR_AMOUNT: f32 = 40.0;
pub const MIN_DIM_OPACITY: f32 = 0.0;
pub const MAX_DIM_OPACITY: f32 = 0.9;
pub const MIN_FONT_SIZE: f32 = 16.0;
pub const MAX_FONT_SIZE: f32 = 72.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum BackgroundType {
    #[default]
    AlbumArtBlur,
    DynamicGlow,
    AlbumArtColor,
    SolidColor,
    AmoledBlack,
}

impl BackgroundType {
    pub const ALL: &'static [BackgroundType] = &[
        BackgroundType::AlbumArtBlur,
        BackgroundType::DynamicGlow,
        BackgroundType::AlbumArtColor,
        BackgroundType::SolidColor,
        BackgroundType::AmoledBlack,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            BackgroundType::AlbumArtBlur => "Art Blur",
            BackgroundType::DynamicGlow => "Dynamic Glow",
            BackgroundType::AlbumArtColor => "Album Color",
            BackgroundType::SolidColor => "Solid",
            BackgroundType::AmoledBlack => "AMOLED",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum LyricsLayoutMode {
    #[default]
    Split,
    Centered,
}

impl LyricsLayoutMode {
    pub const ALL: &'static [LyricsLayoutMode] =
        &[LyricsLayoutMode::Split, LyricsLayoutMode::Centered];

    pub const fn label(self) -> &'static str {
        match self {
            LyricsLayoutMode::Split => "Split",
            LyricsLayoutMode::Centered => "Centered",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum LyricsAnimationStyle {
    #[default]
    LosslessGlow,
    AppleMusic,
    Minimal,
    Static,
}

impl LyricsAnimationStyle {
    pub const ALL: &'static [LyricsAnimationStyle] = &[
        LyricsAnimationStyle::LosslessGlow,
        LyricsAnimationStyle::AppleMusic,
        LyricsAnimationStyle::Minimal,
        LyricsAnimationStyle::Static,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            LyricsAnimationStyle::LosslessGlow => "Lossless Glow",
            LyricsAnimationStyle::AppleMusic => "Apple Music",
            LyricsAnimationStyle::Minimal => "Minimal",
            LyricsAnimationStyle::Static => "Static",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum FontSizePreset {
    #[default]
    Balanced,
    Small,
    Large,
    Custom,
}

impl FontSizePreset {
    pub const ALL: &'static [FontSizePreset] = &[
        FontSizePreset::Balanced,
        FontSizePreset::Small,
        FontSizePreset::Large,
        FontSizePreset::Custom,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            FontSizePreset::Balanced => "Balanced",
            FontSizePreset::Small => "Small",
            FontSizePreset::Large => "Large",
            FontSizePreset::Custom => "Custom",
        }
    }

    pub fn effective_size(self, custom_font_size: f32) -> f32 {
        match self {
            FontSizePreset::Small => 26.0,
            FontSizePreset::Balanced => 34.0,
            FontSizePreset::Large => 44.0,
            FontSizePreset::Custom => custom_font_size.clamp(MIN_FONT_SIZE, MAX_FONT_SIZE),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum SubLineMode {
    Off,
    #[default]
    Below,
    Replace,
}

impl SubLineMode {
    pub const ALL: &'static [SubLineMode] =
        &[SubLineMode::Off, SubLineMode::Below, SubLineMode::Replace];

    pub const fn label(self) -> &'static str {
        match self {
            SubLineMode::Off => "Off",
            SubLineMode::Below => "Below",
            SubLineMode::Replace => "Replace",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LyricsSettings {
    pub background_type: BackgroundType,
    pub bg_blur_amount: f32,
    pub bg_dim_opacity: f32,
    pub custom_bg_color: String,
    pub layout_mode: LyricsLayoutMode,
    pub animation_style: LyricsAnimationStyle,
    pub font_size_preset: FontSizePreset,
    pub custom_font_size: f32,
    pub wavy_seekbar_enabled: bool,
    pub show_audio_specs: bool,
    pub auto_hide_controls: bool,
    pub romanization_mode: SubLineMode,
    pub translation_mode: SubLineMode,
}

impl Default for LyricsSettings {
    fn default() -> Self {
        Self {
            background_type: BackgroundType::AlbumArtBlur,
            bg_blur_amount: 18.0,
            bg_dim_opacity: 0.56,
            custom_bg_color: "#09090b".to_string(),
            layout_mode: LyricsLayoutMode::Split,
            animation_style: LyricsAnimationStyle::LosslessGlow,
            font_size_preset: FontSizePreset::Balanced,
            custom_font_size: 34.0,
            wavy_seekbar_enabled: true,
            show_audio_specs: true,
            auto_hide_controls: false,
            romanization_mode: SubLineMode::Below,
            translation_mode: SubLineMode::Below,
        }
    }
}

impl LyricsSettings {
    pub fn settings_path(app_data_dir: &Path) -> PathBuf {
        app_data_dir.join(SETTINGS_FILENAME)
    }

    pub fn sanitized(mut self) -> Self {
        self.bg_blur_amount = self.bg_blur_amount.clamp(MIN_BLUR_AMOUNT, MAX_BLUR_AMOUNT);
        self.bg_dim_opacity = self.bg_dim_opacity.clamp(MIN_DIM_OPACITY, MAX_DIM_OPACITY);
        self.custom_font_size = self.custom_font_size.clamp(MIN_FONT_SIZE, MAX_FONT_SIZE);
        if self.custom_bg_color.trim().is_empty() {
            self.custom_bg_color = "#09090b".to_string();
        }
        self
    }

    pub fn active_font_size(&self) -> f32 {
        self.font_size_preset.effective_size(self.custom_font_size)
    }

    pub fn load(app_data_dir: &Path) -> Self {
        let path = Self::settings_path(app_data_dir);
        let Ok(contents) = fs::read_to_string(&path) else {
            return Self::default();
        };
        serde_json::from_str::<Self>(&contents)
            .map(Self::sanitized)
            .unwrap_or_default()
    }

    pub fn save(&self, app_data_dir: &Path) -> std::io::Result<()> {
        fs::create_dir_all(app_data_dir)?;
        let path = Self::settings_path(app_data_dir);
        let sanitized = self.clone().sanitized();
        let json = serde_json::to_string_pretty(&sanitized)
            .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
        fs::write(path, json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("prism_gpui_{}_{}_{}", label, std::process::id(), nanos))
    }

    #[test]
    fn test_default_settings_values() {
        let s = LyricsSettings::default();
        assert_eq!(s.background_type, BackgroundType::AlbumArtBlur);
        assert!((s.bg_blur_amount - 18.0).abs() < 1e-6);
        assert!((s.bg_dim_opacity - 0.56).abs() < 1e-6);
        assert_eq!(s.custom_bg_color, "#09090b");
        assert_eq!(s.layout_mode, LyricsLayoutMode::Split);
        assert_eq!(s.animation_style, LyricsAnimationStyle::LosslessGlow);
        assert_eq!(s.font_size_preset, FontSizePreset::Balanced);
        assert!((s.custom_font_size - 34.0).abs() < 1e-6);
        assert!(s.wavy_seekbar_enabled);
        assert!(s.show_audio_specs);
        assert!(!s.auto_hide_controls);
        assert_eq!(s.romanization_mode, SubLineMode::Below);
        assert_eq!(s.translation_mode, SubLineMode::Below);
    }

    #[test]
    fn test_settings_json_round_trip_in_temp_dir() {
        let dir = unique_temp_dir("settings_roundtrip");
        let original = LyricsSettings {
            background_type: BackgroundType::DynamicGlow,
            bg_blur_amount: 28.0,
            bg_dim_opacity: 0.72,
            custom_bg_color: "#1a1b26".to_string(),
            layout_mode: LyricsLayoutMode::Centered,
            animation_style: LyricsAnimationStyle::AppleMusic,
            font_size_preset: FontSizePreset::Custom,
            custom_font_size: 40.0,
            wavy_seekbar_enabled: false,
            show_audio_specs: false,
            auto_hide_controls: true,
            romanization_mode: SubLineMode::Replace,
            translation_mode: SubLineMode::Off,
        };

        original.save(&dir).expect("save settings");
        assert!(dir.join(SETTINGS_FILENAME).exists());

        let loaded = LyricsSettings::load(&dir);
        assert_eq!(loaded, original);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_settings_missing_and_corrupt_file_fallback() {
        let missing_dir = unique_temp_dir("settings_missing");
        assert_eq!(LyricsSettings::load(&missing_dir), LyricsSettings::default());

        fs::create_dir_all(&missing_dir).expect("create temp dir");
        fs::write(LyricsSettings::settings_path(&missing_dir), "{ invalid json")
            .expect("write corrupt json");
        assert_eq!(LyricsSettings::load(&missing_dir), LyricsSettings::default());

        let _ = fs::remove_dir_all(&missing_dir);
    }

    #[test]
    fn test_settings_clamps_out_of_range_values() {
        let dir = unique_temp_dir("settings_clamp");
        let dirty = LyricsSettings {
            bg_blur_amount: 999.0,
            bg_dim_opacity: -0.5,
            custom_font_size: 200.0,
            custom_bg_color: "   ".to_string(),
            ..Default::default()
        };
        dirty.save(&dir).expect("save dirty settings");
        let loaded = LyricsSettings::load(&dir);
        assert!((loaded.bg_blur_amount - MAX_BLUR_AMOUNT).abs() < 1e-6);
        assert!((loaded.bg_dim_opacity - MIN_DIM_OPACITY).abs() < 1e-6);
        assert!((loaded.custom_font_size - MAX_FONT_SIZE).abs() < 1e-6);
        assert_eq!(loaded.custom_bg_color, "#09090b");

        let _ = fs::remove_dir_all(&dir);
    }
}
