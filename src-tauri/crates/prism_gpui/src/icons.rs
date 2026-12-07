use gpui::{px, svg, AssetSource, Hsla, Result, SharedString, Styled, Svg};
use std::borrow::Cow;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum PrismIcon {
    Mic2,
    Languages,
    Globe,
    Settings2,
    PictureInPicture2,
    Maximize2,
    Minimize2,
    X,
    Shuffle,
    SkipBack,
    Play,
    Pause,
    SkipForward,
    Repeat,
    Repeat1,
    Volume2,
    Volume1,
    VolumeX,
    Target,
    Columns2,
    ChevronLeft,
    ChevronRight,
    RefreshCw,
    Search,
    Check,
}

impl PrismIcon {
    pub const ALL: &'static [PrismIcon] = &[
        PrismIcon::Mic2,
        PrismIcon::Languages,
        PrismIcon::Globe,
        PrismIcon::Settings2,
        PrismIcon::PictureInPicture2,
        PrismIcon::Maximize2,
        PrismIcon::Minimize2,
        PrismIcon::X,
        PrismIcon::Shuffle,
        PrismIcon::SkipBack,
        PrismIcon::Play,
        PrismIcon::Pause,
        PrismIcon::SkipForward,
        PrismIcon::Repeat,
        PrismIcon::Repeat1,
        PrismIcon::Volume2,
        PrismIcon::Volume1,
        PrismIcon::VolumeX,
        PrismIcon::Target,
        PrismIcon::Columns2,
        PrismIcon::ChevronLeft,
        PrismIcon::ChevronRight,
        PrismIcon::RefreshCw,
        PrismIcon::Search,
        PrismIcon::Check,
    ];

    pub const fn path(self) -> &'static str {
        match self {
            PrismIcon::Mic2 => "icons/mic-2.svg",
            PrismIcon::Languages => "icons/languages.svg",
            PrismIcon::Globe => "icons/globe.svg",
            PrismIcon::Settings2 => "icons/settings-2.svg",
            PrismIcon::PictureInPicture2 => "icons/picture-in-picture-2.svg",
            PrismIcon::Maximize2 => "icons/maximize-2.svg",
            PrismIcon::Minimize2 => "icons/minimize-2.svg",
            PrismIcon::X => "icons/x.svg",
            PrismIcon::Shuffle => "icons/shuffle.svg",
            PrismIcon::SkipBack => "icons/skip-back.svg",
            PrismIcon::Play => "icons/play.svg",
            PrismIcon::Pause => "icons/pause.svg",
            PrismIcon::SkipForward => "icons/skip-forward.svg",
            PrismIcon::Repeat => "icons/repeat.svg",
            PrismIcon::Repeat1 => "icons/repeat-1.svg",
            PrismIcon::Volume2 => "icons/volume-2.svg",
            PrismIcon::Volume1 => "icons/volume-1.svg",
            PrismIcon::VolumeX => "icons/volume-x.svg",
            PrismIcon::Target => "icons/target.svg",
            PrismIcon::Columns2 => "icons/columns-2.svg",
            PrismIcon::ChevronLeft => "icons/chevron-left.svg",
            PrismIcon::ChevronRight => "icons/chevron-right.svg",
            PrismIcon::RefreshCw => "icons/refresh-cw.svg",
            PrismIcon::Search => "icons/search.svg",
            PrismIcon::Check => "icons/check.svg",
        }
    }

    pub const fn svg_markup(self) -> &'static str {
        match self {
            PrismIcon::Mic2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 8-9.04 9.06a2.82 2.82 0 1 0 3.98 3.98L16 12"/><circle cx="17" cy="7" r="5"/></svg>"#
            }
            PrismIcon::Languages => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>"#
            }
            PrismIcon::Globe => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>"#
            }
            PrismIcon::Settings2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>"#
            }
            PrismIcon::PictureInPicture2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4"/><rect width="10" height="7" x="12" y="13" rx="2"/></svg>"#
            }
            PrismIcon::Maximize2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg>"#
            }
            PrismIcon::Minimize2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/></svg>"#
            }
            PrismIcon::X => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>"#
            }
            PrismIcon::Shuffle => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>"#
            }
            PrismIcon::SkipBack => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/></svg>"#
            }
            PrismIcon::Play => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>"#
            }
            PrismIcon::Pause => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/></svg>"#
            }
            PrismIcon::SkipForward => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>"#
            }
            PrismIcon::Repeat => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>"#
            }
            PrismIcon::Repeat1 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>"#
            }
            PrismIcon::Volume2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/></svg>"#
            }
            PrismIcon::Volume1 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/></svg>"#
            }
            PrismIcon::VolumeX => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/></svg>"#
            }
            PrismIcon::Target => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>"#
            }
            PrismIcon::Columns2 => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/></svg>"#
            }
            PrismIcon::ChevronLeft => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>"#
            }
            PrismIcon::ChevronRight => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>"#
            }
            PrismIcon::RefreshCw => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>"#
            }
            PrismIcon::Search => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>"#
            }
            PrismIcon::Check => {
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>"#
            }
        }
    }
}

pub struct PrismAssets;

impl AssetSource for PrismAssets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        let found = PrismIcon::ALL
            .iter()
            .find(|icon| icon.path() == path)
            .map(|icon| Cow::Borrowed(icon.svg_markup().as_bytes()));
        Ok(found)
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        if path.is_empty() || path == "icons" || path == "icons/" {
            Ok(PrismIcon::ALL
                .iter()
                .map(|icon| SharedString::from(icon.path()))
                .collect())
        } else {
            Ok(Vec::new())
        }
    }
}

pub fn icon_svg(icon: PrismIcon, size_px: f32, color: impl Into<Hsla>) -> Svg {
    svg()
        .path(icon.path())
        .w(px(size_px))
        .h(px(size_px))
        .text_color(color.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_icons_resolve_via_asset_source() {
        let assets = PrismAssets;
        assert_eq!(PrismIcon::ALL.len(), 25);

        for &icon in PrismIcon::ALL {
            let loaded = assets
                .load(icon.path())
                .expect("asset load should not error")
                .unwrap_or_else(|| panic!("missing asset for {:?}", icon));
            let text = std::str::from_utf8(loaded.as_ref()).expect("svg must be valid utf-8");
            assert!(
                text.starts_with("<svg"),
                "SVG for {:?} must start with <svg",
                icon
            );
            assert!(
                text.contains(r#"stroke="white""#),
                "SVG for {:?} must use stroke=\"white\" for gpui alpha-mask tinting",
                icon
            );
        }

        assert!(assets.load("icons/does-not-exist.svg").unwrap().is_none());
        assert_eq!(assets.list("icons").unwrap().len(), 25);
    }
}
