use gpui::{rgb, Rgba};

/// Six-stop tonal color palette extracted from album artwork (or fallback indigo).
#[derive(Clone, Debug, PartialEq)]
pub struct AlbumThemePalette {
    pub stops: [Rgba; 6],
}

impl Default for AlbumThemePalette {
    fn default() -> Self {
        Self::fallback()
    }
}

impl AlbumThemePalette {
    /// Default Prism indigo tonal palette (`#6366f1` / `#818cf8`).
    pub fn fallback() -> Self {
        Self {
            stops: [
                rgb(0x1e1b4b),
                rgb(0x312e81),
                rgb(0x4f46e5),
                rgb(0x6366f1),
                rgb(0x818cf8),
                rgb(0xa5b4fc),
            ],
        }
    }

    /// Parse up to 6 CSS color strings (`#rrggbb`, `#rgb`, `#rrggbbaa`, `rgb(...)`, `rgba(...)`)
    /// from `album_palette_cache`. Pads with the last parsed color if fewer than 6 are valid,
    /// or returns [`Self::fallback`] if none can be parsed.
    pub fn from_hex_stops(stops: &[String]) -> Self {
        let parsed: Vec<Rgba> = stops.iter().filter_map(|s| parse_css_color(s)).collect();
        if parsed.is_empty() {
            return Self::fallback();
        }

        let mut out = [parsed[0]; 6];
        for (idx, slot) in out.iter_mut().enumerate() {
            *slot = parsed.get(idx).copied().unwrap_or_else(|| *parsed.last().unwrap());
        }
        Self { stops: out }
    }

    /// Primary accent stop (`#6366f1` equivalent in fallback).
    pub fn primary(&self) -> Rgba {
        self.stops[3]
    }

    /// Secondary highlight stop (`#818cf8` equivalent in fallback).
    pub fn secondary(&self) -> Rgba {
        self.stops[4]
    }

    /// Deepest backdrop stop.
    pub fn backdrop_base(&self) -> Rgba {
        self.stops[0]
    }

    /// High-contrast foreground text color (`#09090b` or `#ffffff`) for [`Self::primary`].
    pub fn primary_text(&self) -> Rgba {
        contrast_text_for(self.primary())
    }
}

/// Return `#09090b` for bright backgrounds (relative luminance > 0.55) or `#ffffff` otherwise.
pub fn contrast_text_for(color: Rgba) -> Rgba {
    let luminance = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
    if luminance > 0.55 {
        rgb(0x09090b)
    } else {
        rgb(0xffffff)
    }
}

/// Return a copy of `color` with alpha clamped to `[0.0, 1.0]`.
pub fn with_alpha(mut color: Rgba, alpha: f32) -> Rgba {
    color.a = alpha.clamp(0.0, 1.0);
    color
}

/// Parse `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(r, g, b)`, or `rgba(r, g, b, a)`.
pub fn parse_css_color(input: &str) -> Option<Rgba> {
    let trimmed = input.trim();
    if let Some(hex) = trimmed.strip_prefix('#') {
        return parse_hex_color(hex);
    }

    let lower = trimmed.to_ascii_lowercase();
    if let Some(inner) = lower.strip_prefix("rgb(").and_then(|s| s.strip_suffix(')')) {
        let parts: Vec<&str> = inner.split(',').map(|p| p.trim()).collect();
        if parts.len() != 3 {
            return None;
        }
        let r = parts[0].parse::<f32>().ok()?.clamp(0.0, 255.0) / 255.0;
        let g = parts[1].parse::<f32>().ok()?.clamp(0.0, 255.0) / 255.0;
        let b = parts[2].parse::<f32>().ok()?.clamp(0.0, 255.0) / 255.0;
        return Some(Rgba { r, g, b, a: 1.0 });
    }

    if let Some(inner) = lower.strip_prefix("rgba(").and_then(|s| s.strip_suffix(')')) {
        let parts: Vec<&str> = inner.split(',').map(|p| p.trim()).collect();
        if parts.len() != 4 {
            return None;
        }
        let r = parts[0].parse::<f32>().ok()?.clamp(0.0, 255.0) / 255.0;
        let g = parts[1].parse::<f32>().ok()?.clamp(0.0, 255.0) / 255.0;
        let b = parts[2].parse::<f32>().ok()?.clamp(0.0, 255.0) / 255.0;
        let a = parts[3].parse::<f32>().ok()?.clamp(0.0, 1.0);
        return Some(Rgba { r, g, b, a });
    }

    None
}

fn parse_hex_color(hex: &str) -> Option<Rgba> {
    match hex.len() {
        3 => {
            let mut chars = hex.chars();
            let r = u8::from_str_radix(&chars.next()?.to_string().repeat(2), 16).ok()?;
            let g = u8::from_str_radix(&chars.next()?.to_string().repeat(2), 16).ok()?;
            let b = u8::from_str_radix(&chars.next()?.to_string().repeat(2), 16).ok()?;
            Some(Rgba {
                r: r as f32 / 255.0,
                g: g as f32 / 255.0,
                b: b as f32 / 255.0,
                a: 1.0,
            })
        }
        6 => {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
            Some(Rgba {
                r: r as f32 / 255.0,
                g: g as f32 / 255.0,
                b: b as f32 / 255.0,
                a: 1.0,
            })
        }
        8 => {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
            let a = u8::from_str_radix(&hex[6..8], 16).ok()?;
            Some(Rgba {
                r: r as f32 / 255.0,
                g: g as f32 / 255.0,
                b: b as f32 / 255.0,
                a: a as f32 / 255.0,
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fallback_uses_indigo_stops() {
        let palette = AlbumThemePalette::fallback();
        assert_eq!(palette.stops.len(), 6);
        assert_eq!(palette.primary(), rgb(0x6366f1));
        assert_eq!(palette.secondary(), rgb(0x818cf8));
    }

    #[test]
    fn test_from_hex_stops_parses_hex_and_rgb() {
        let stops = vec![
            "#112233".to_string(),
            "rgb(99, 102, 241)".to_string(),
            "#818cf8".to_string(),
            "rgba(255, 128, 0, 0.5)".to_string(),
            "#abc".to_string(),
            "#00ff00ff".to_string(),
        ];
        let palette = AlbumThemePalette::from_hex_stops(&stops);
        assert_eq!(palette.stops[0], rgb(0x112233));
        assert!((palette.stops[1].r - 99.0 / 255.0).abs() < 1e-5);
        assert!((palette.stops[1].g - 102.0 / 255.0).abs() < 1e-5);
        assert!((palette.stops[1].b - 241.0 / 255.0).abs() < 1e-5);
        assert_eq!(palette.stops[2], rgb(0x818cf8));
        assert!((palette.stops[3].a - 0.5).abs() < 1e-5);
        assert_eq!(palette.stops[4], rgb(0xaabbcc));
        assert_eq!(palette.stops[5], rgb(0x00ff00));
    }

    #[test]
    fn test_from_hex_stops_pads_short_lists_and_handles_empty() {
        let empty = AlbumThemePalette::from_hex_stops(&[]);
        assert_eq!(empty, AlbumThemePalette::fallback());

        let invalid = AlbumThemePalette::from_hex_stops(&["not-a-color".to_string()]);
        assert_eq!(invalid, AlbumThemePalette::fallback());

        let two = AlbumThemePalette::from_hex_stops(&[
            "#6366f1".to_string(),
            "rgb(129, 140, 248)".to_string(),
        ]);
        assert_eq!(two.stops[0], rgb(0x6366f1));
        assert_eq!(two.stops[1], rgb(0x818cf8));
        assert_eq!(two.stops[5], rgb(0x818cf8));
    }

    #[test]
    fn test_contrast_text_for_light_and_dark_backgrounds() {
        assert_eq!(contrast_text_for(rgb(0xffffff)), rgb(0x09090b));
        assert_eq!(contrast_text_for(rgb(0xe2e8f0)), rgb(0x09090b));
        assert_eq!(contrast_text_for(rgb(0x09090b)), rgb(0xffffff));
        assert_eq!(contrast_text_for(rgb(0x6366f1)), rgb(0xffffff));

        let dark_palette = AlbumThemePalette::fallback();
        assert_eq!(dark_palette.primary_text(), rgb(0xffffff));

        let bright_palette = AlbumThemePalette::from_hex_stops(&[
            "#f8fafc".to_string(),
            "#f1f5f9".to_string(),
            "#e2e8f0".to_string(),
            "#fef08a".to_string(),
            "#fef9c3".to_string(),
            "#ffffff".to_string(),
        ]);
        assert_eq!(bright_palette.primary_text(), rgb(0x09090b));
    }
}
