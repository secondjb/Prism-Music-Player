use crate::settings::{BackgroundType, LyricsSettings, MAX_BLUR_AMOUNT, MAX_DIM_OPACITY, MIN_BLUR_AMOUNT, MIN_DIM_OPACITY};
use crate::theme::{parse_css_color, with_alpha, AlbumThemePalette};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use gpui::{RenderImage, Rgba};
use image::imageops::{fast_blur, FilterType};
use image::{DynamicImage, Frame, RgbaImage};
use smallvec::smallvec;
use std::sync::Arc;

const BLUR_DOWNSCALE_DIM: u32 = 128;
const BLUR_SIGMA: f32 = 18.0;

/// Full-resolution foreground artwork and downscaled blurred backdrop, ready for GPUI rendering.
#[derive(Clone)]
pub struct ProcessedCoverArt {
    pub foreground: Arc<RenderImage>,
    pub blurred_bg: Arc<RenderImage>,
}

/// Convert an `RgbaImage` buffer in-place from RGBA8 to BGRA8 for GPUI's `RenderImage`.
pub fn rgba_to_bgra_in_place(img: &mut RgbaImage) {
    for pixel in img.pixels_mut() {
        pixel.0.swap(0, 2);
    }
}

/// Wrap an `RgbaImage` (converted to BGRA8) into an `Arc<RenderImage>`.
pub fn build_render_image(mut rgba: RgbaImage) -> Arc<RenderImage> {
    rgba_to_bgra_in_place(&mut rgba);
    Arc::new(RenderImage::new(smallvec![Frame::new(rgba)]))
}

/// Convert sRGB [0, 1] channel to linear light.
fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// Convert linear light [0, 1] channel to sRGB.
fn linear_to_srgb(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// Convert sRGB `Rgba` to Oklab `(L, a, b, alpha)`.
fn rgba_to_oklab(c: Rgba) -> [f32; 4] {
    let r = srgb_to_linear(c.r);
    let g = srgb_to_linear(c.g);
    let b = srgb_to_linear(c.b);

    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();

    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
        c.a,
    ]
}

/// Convert Oklab `(L, a, b, alpha)` back to sRGB `[r, g, b, a]` in `[0.0, 1.0]`.
fn oklab_to_rgba(lab: [f32; 4]) -> [f32; 4] {
    let l_ = lab[0] + 0.3963377774 * lab[1] + 0.2158037573 * lab[2];
    let m_ = lab[0] - 0.1055613458 * lab[1] - 0.0638541728 * lab[2];
    let s_ = lab[0] - 0.0894841775 * lab[1] - 1.2914855480 * lab[2];

    let l = l_ * l_ * l_;
    let m = m_ * m_ * m_;
    let s = s_ * s_ * s_;

    let r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    let g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    let b = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

    [
        linear_to_srgb(r),
        linear_to_srgb(g),
        linear_to_srgb(b),
        lab[3].clamp(0.0, 1.0),
    ]
}

fn lerp_oklab(a: [f32; 4], b: [f32; 4], t: f32) -> [f32; 4] {
    let t = t.clamp(0.0, 1.0);
    oklab_to_rgba([
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        a[3] + (b[3] - a[3]) * t,
    ])
}

fn alpha_over(dst: [f32; 3], src: [f32; 4]) -> [f32; 3] {
    let a = src[3];
    let inv = 1.0 - a;
    [
        src[0] * a + dst[0] * inv,
        src[1] * a + dst[1] * inv,
        src[2] * a + dst[2] * inv,
    ]
}

/// Pre-bake the two 6-stop Oklab ambient gradients (`135°` and `315°`) and dark legibility scrim
/// directly into a `128x128` `RgbaImage` on the CPU once per track change, eliminating per-frame
/// full-screen 4K Oklab shader quads.
pub fn composite_oklab_scrim_in_place(img: &mut RgbaImage, palette: &AlbumThemePalette) {
    composite_oklab_scrim_with_dim(img, palette, 0.56, 1.0);
}

fn composite_oklab_scrim_with_dim(
    img: &mut RgbaImage,
    palette: &AlbumThemePalette,
    dim_opacity: f32,
    gradient_strength: f32,
) {
    let w = img.width().max(1) as f32;
    let h = img.height().max(1) as f32;
    let dim = dim_opacity.clamp(MIN_DIM_OPACITY, MAX_DIM_OPACITY);
    let gs = gradient_strength.clamp(0.0, 2.0);

    let stop_0 = rgba_to_oklab(with_alpha(palette.stops[0], (0.28 * gs).clamp(0.0, 1.0)));
    let stop_2 = rgba_to_oklab(with_alpha(palette.stops[2], (0.18 * gs).clamp(0.0, 1.0)));
    let stop_3 = rgba_to_oklab(with_alpha(palette.stops[3], (0.14 * gs).clamp(0.0, 1.0)));
    let stop_5 = rgba_to_oklab(with_alpha(palette.stops[5], (0.10 * gs).clamp(0.0, 1.0)));
    let scrim = [9.0 / 255.0, 9.0 / 255.0, 11.0 / 255.0, dim];

    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let u = (x as f32 + 0.5) / w;
        let v = (y as f32 + 0.5) / h;

        // 135° diagonal gradient (top-left to bottom-right)
        let t1 = (u + v) * 0.5;
        // 315° diagonal gradient (bottom-right to top-left)
        let t2 = 1.0 - t1;

        let grad1 = lerp_oklab(stop_0, stop_2, t1);
        let grad2 = lerp_oklab(stop_3, stop_5, t2);

        let base = [
            pixel.0[0] as f32 / 255.0,
            pixel.0[1] as f32 / 255.0,
            pixel.0[2] as f32 / 255.0,
        ];
        let c1 = alpha_over(base, grad1);
        let c2 = alpha_over(c1, grad2);
        let c3 = alpha_over(c2, scrim);

        pixel.0 = [
            (c3[0].clamp(0.0, 1.0) * 255.0).round() as u8,
            (c3[1].clamp(0.0, 1.0) * 255.0).round() as u8,
            (c3[2].clamp(0.0, 1.0) * 255.0).round() as u8,
            255,
        ];
    }
}

fn apply_dim_scrim_in_place(img: &mut RgbaImage, dim_opacity: f32) {
    let dim = dim_opacity.clamp(MIN_DIM_OPACITY, MAX_DIM_OPACITY);
    if dim <= 0.0 {
        return;
    }
    let scrim = [9.0 / 255.0, 9.0 / 255.0, 11.0 / 255.0, dim];
    for pixel in img.pixels_mut() {
        let base = [
            pixel.0[0] as f32 / 255.0,
            pixel.0[1] as f32 / 255.0,
            pixel.0[2] as f32 / 255.0,
        ];
        let out = alpha_over(base, scrim);
        pixel.0 = [
            (out[0].clamp(0.0, 1.0) * 255.0).round() as u8,
            (out[1].clamp(0.0, 1.0) * 255.0).round() as u8,
            (out[2].clamp(0.0, 1.0) * 255.0).round() as u8,
            255,
        ];
    }
}

fn bake_backdrop_image(
    dynamic_art: Option<&DynamicImage>,
    palette: &AlbumThemePalette,
    background_type: BackgroundType,
    blur_amount: f32,
    dim_opacity: f32,
    custom_bg_color: &str,
) -> RgbaImage {
    let blur_sigma = blur_amount.clamp(MIN_BLUR_AMOUNT, MAX_BLUR_AMOUNT);
    let dim = dim_opacity.clamp(MIN_DIM_OPACITY, MAX_DIM_OPACITY);

    match background_type {
        BackgroundType::AlbumArtBlur => {
            if let Some(dynamic) = dynamic_art {
                let downscaled = dynamic.resize_to_fill(
                    BLUR_DOWNSCALE_DIM,
                    BLUR_DOWNSCALE_DIM,
                    FilterType::Triangle,
                );
                let rgba = downscaled.to_rgba8();
                let mut blurred = if blur_sigma > 0.05 {
                    fast_blur(&rgba, blur_sigma)
                } else {
                    rgba
                };
                composite_oklab_scrim_with_dim(&mut blurred, palette, dim, 1.0);
                blurred
            } else {
                let mut img = RgbaImage::from_pixel(
                    BLUR_DOWNSCALE_DIM,
                    BLUR_DOWNSCALE_DIM,
                    image::Rgba([11, 13, 20, 255]),
                );
                composite_oklab_scrim_with_dim(&mut img, palette, dim, 1.25);
                img
            }
        }
        BackgroundType::DynamicGlow => {
            let mut img = RgbaImage::from_pixel(
                BLUR_DOWNSCALE_DIM,
                BLUR_DOWNSCALE_DIM,
                image::Rgba([11, 13, 20, 255]),
            );
            composite_oklab_scrim_with_dim(&mut img, palette, dim, 1.75);
            img
        }
        BackgroundType::AlbumArtColor => {
            let base = palette.backdrop_base();
            let mut img = RgbaImage::from_pixel(
                BLUR_DOWNSCALE_DIM,
                BLUR_DOWNSCALE_DIM,
                image::Rgba([
                    (base.r.clamp(0.0, 1.0) * 255.0).round() as u8,
                    (base.g.clamp(0.0, 1.0) * 255.0).round() as u8,
                    (base.b.clamp(0.0, 1.0) * 255.0).round() as u8,
                    255,
                ]),
            );
            composite_oklab_scrim_with_dim(&mut img, palette, dim, 0.85);
            img
        }
        BackgroundType::SolidColor => {
            let color = parse_css_color(custom_bg_color).unwrap_or_else(|| gpui::rgb(0x09090b));
            let mut img = RgbaImage::from_pixel(
                BLUR_DOWNSCALE_DIM,
                BLUR_DOWNSCALE_DIM,
                image::Rgba([
                    (color.r.clamp(0.0, 1.0) * 255.0).round() as u8,
                    (color.g.clamp(0.0, 1.0) * 255.0).round() as u8,
                    (color.b.clamp(0.0, 1.0) * 255.0).round() as u8,
                    255,
                ]),
            );
            apply_dim_scrim_in_place(&mut img, dim);
            img
        }
        BackgroundType::AmoledBlack => RgbaImage::from_pixel(
            BLUR_DOWNSCALE_DIM,
            BLUR_DOWNSCALE_DIM,
            image::Rgba([0, 0, 0, 255]),
        ),
    }
}

/// Pre-bake a `128x128` backdrop according to the active [`LyricsSettings`].
pub fn bake_backdrop_for_settings(
    art_bytes: Option<&[u8]>,
    palette: &AlbumThemePalette,
    settings: &LyricsSettings,
) -> Arc<RenderImage> {
    let dynamic_art = if settings.background_type == BackgroundType::AlbumArtBlur {
        art_bytes.and_then(|bytes| image::load_from_memory(bytes).ok())
    } else {
        None
    };
    let img = bake_backdrop_image(
        dynamic_art.as_ref(),
        palette,
        settings.background_type,
        settings.bg_blur_amount,
        settings.bg_dim_opacity,
        &settings.custom_bg_color,
    );
    build_render_image(img)
}

/// Decode raw image bytes into foreground artwork and a settings-parameterized `128x128` backdrop.
pub fn decode_cover_art_with_settings(
    bytes: &[u8],
    palette: &AlbumThemePalette,
    settings: &LyricsSettings,
) -> Option<ProcessedCoverArt> {
    let dynamic = image::load_from_memory(bytes).ok()?;
    let foreground_rgba = dynamic.to_rgba8();
    let backdrop_rgba = bake_backdrop_image(
        Some(&dynamic),
        palette,
        settings.background_type,
        settings.bg_blur_amount,
        settings.bg_dim_opacity,
        &settings.custom_bg_color,
    );
    Some(ProcessedCoverArt {
        foreground: build_render_image(foreground_rgba),
        blurred_bg: build_render_image(backdrop_rgba),
    })
}

/// Decode a `data:image/...;base64,...` URI into raw image bytes.
pub fn decode_data_url_bytes(data_url: &str) -> Option<Vec<u8>> {
    let (_, b64) = data_url.split_once(";base64,")?;
    STANDARD.decode(b64.trim()).ok()
}

/// Pre-bake a `128x128` Oklab-graded backdrop even when a track has no embedded cover art.
pub fn bake_palette_backdrop(palette: &AlbumThemePalette) -> Arc<RenderImage> {
    let mut img = RgbaImage::from_pixel(
        BLUR_DOWNSCALE_DIM,
        BLUR_DOWNSCALE_DIM,
        image::Rgba([11, 13, 20, 255]),
    );
    composite_oklab_scrim_in_place(&mut img, palette);
    build_render_image(img)
}

/// Decode raw image bytes (JPEG/PNG/WEBP/BMP/GIF) into:
/// - full-res foreground `Arc<RenderImage>`
/// - `128x128` downscaled + `fast_blur` + pre-baked Oklab gradient backdrop `Arc<RenderImage>`
pub fn decode_cover_art_bytes(bytes: &[u8]) -> Option<ProcessedCoverArt> {
    decode_cover_art_bytes_with_palette(bytes, &AlbumThemePalette::fallback())
}

pub fn decode_cover_art_bytes_with_palette(
    bytes: &[u8],
    palette: &AlbumThemePalette,
) -> Option<ProcessedCoverArt> {
    let dynamic = image::load_from_memory(bytes).ok()?;
    let foreground_rgba = dynamic.to_rgba8();

    // Downscale BEFORE blurring so CPU blur stays sub-millisecond even for 3000x3000 covers.
    let downscaled = dynamic.resize_to_fill(BLUR_DOWNSCALE_DIM, BLUR_DOWNSCALE_DIM, FilterType::Triangle);
    let mut blurred_rgba = fast_blur(&downscaled.to_rgba8(), BLUR_SIGMA);
    composite_oklab_scrim_in_place(&mut blurred_rgba, palette);

    Some(ProcessedCoverArt {
        foreground: build_render_image(foreground_rgba),
        blurred_bg: build_render_image(blurred_rgba),
    })
}

/// Decode a `data:image/...;base64,...` URI (as returned by `prism_core::metadata::extract_track_art_with_dir`).
pub fn decode_cover_art_data_url(data_url: &str) -> Option<ProcessedCoverArt> {
    decode_cover_art_data_url_with_palette(data_url, &AlbumThemePalette::fallback())
}

pub fn decode_cover_art_data_url_with_palette(
    data_url: &str,
    palette: &AlbumThemePalette,
) -> Option<ProcessedCoverArt> {
    let (_, b64) = data_url.split_once(";base64,")?;
    let bytes = STANDARD.decode(b64.trim()).ok()?;
    decode_cover_art_bytes_with_palette(&bytes, palette)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::DevicePixels;
    use image::{DynamicImage, ImageFormat, Rgba};
    use std::io::Cursor;

    #[test]
    fn test_rgba_to_bgra_swaps_red_and_blue() {
        let mut img = RgbaImage::from_pixel(1, 1, Rgba([10, 20, 30, 255]));
        rgba_to_bgra_in_place(&mut img);
        assert_eq!(img.get_pixel(0, 0).0, [30, 20, 10, 255]);
    }

    #[test]
    fn test_decode_cover_art_bytes_downscales_blurred_bg() {
        let src = RgbaImage::from_pixel(512, 512, Rgba([99, 102, 241, 255]));
        let mut png_bytes = Vec::new();
        DynamicImage::ImageRgba8(src)
            .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .expect("encode test png");

        let processed = decode_cover_art_bytes(&png_bytes).expect("decode test png");
        let fg_size = processed.foreground.size(0);
        let bg_size = processed.blurred_bg.size(0);

        assert_eq!(fg_size.width, DevicePixels(512));
        assert_eq!(fg_size.height, DevicePixels(512));
        assert_eq!(bg_size.width, DevicePixels(BLUR_DOWNSCALE_DIM as i32));
        assert_eq!(bg_size.height, DevicePixels(BLUR_DOWNSCALE_DIM as i32));
    }

    #[test]
    fn test_bake_backdrop_for_settings_modes_and_dimensions() {
        let palette = AlbumThemePalette::fallback();
        let src = RgbaImage::from_pixel(64, 64, Rgba([120, 80, 200, 255]));
        let mut png_bytes = Vec::new();
        DynamicImage::ImageRgba8(src)
            .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .expect("encode test png");

        for mode in BackgroundType::ALL {
            let settings = LyricsSettings {
                background_type: *mode,
                bg_blur_amount: 0.0,
                bg_dim_opacity: 0.40,
                custom_bg_color: "#223344".to_string(),
                ..Default::default()
            };
            let bg = bake_backdrop_for_settings(Some(&png_bytes), &palette, &settings);
            let sz = bg.size(0);
            assert_eq!(sz.width, DevicePixels(BLUR_DOWNSCALE_DIM as i32));
            assert_eq!(sz.height, DevicePixels(BLUR_DOWNSCALE_DIM as i32));
        }

        let amoled_img = bake_backdrop_image(
            None,
            &palette,
            BackgroundType::AmoledBlack,
            18.0,
            0.56,
            "#09090b",
        );
        assert_eq!(amoled_img.get_pixel(0, 0).0, [0, 0, 0, 255]);

        let solid_img = bake_backdrop_image(
            None,
            &palette,
            BackgroundType::SolidColor,
            18.0,
            0.0,
            "#112233",
        );
        assert_eq!(solid_img.get_pixel(0, 0).0, [0x11, 0x22, 0x33, 255]);
    }
}
