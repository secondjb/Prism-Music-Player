use base64::{engine::general_purpose::STANDARD, Engine as _};
use gpui::RenderImage;
use image::imageops::{fast_blur, FilterType};
use image::{Frame, RgbaImage};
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

/// Decode raw image bytes (JPEG/PNG/WEBP/BMP/GIF) into:
/// - full-res foreground `Arc<RenderImage>`
/// - `128x128` downscaled + `fast_blur` backdrop `Arc<RenderImage>`
pub fn decode_cover_art_bytes(bytes: &[u8]) -> Option<ProcessedCoverArt> {
    let dynamic = image::load_from_memory(bytes).ok()?;
    let foreground_rgba = dynamic.to_rgba8();

    // Downscale BEFORE blurring so CPU blur stays sub-millisecond even for 3000x3000 covers.
    let downscaled = dynamic.resize_to_fill(BLUR_DOWNSCALE_DIM, BLUR_DOWNSCALE_DIM, FilterType::Triangle);
    let blurred_rgba = fast_blur(&downscaled.to_rgba8(), BLUR_SIGMA);

    Some(ProcessedCoverArt {
        foreground: build_render_image(foreground_rgba),
        blurred_bg: build_render_image(blurred_rgba),
    })
}

/// Decode a `data:image/...;base64,...` URI (as returned by `prism_core::metadata::extract_track_art_with_dir`).
pub fn decode_cover_art_data_url(data_url: &str) -> Option<ProcessedCoverArt> {
    let (_, b64) = data_url.split_once(";base64,")?;
    let bytes = STANDARD.decode(b64.trim()).ok()?;
    decode_cover_art_bytes(&bytes)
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
}
