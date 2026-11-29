//! A reduced copy of a picture from ImageIO, the picture decoder of macOS,
//! without decoding the picture whole (SPEC_THUMBNAILS.md, П11).
//!
//! `CGImageSourceCreateThumbnailAtIndex` builds the reduced copy from the
//! file: a JPEG is decoded at a fraction of its size, a PNG row by row. A
//! picture of 18086 × 14324 takes 32–265 MB here, against 2 GB decoded whole
//! (measured 29.11.2026, П11). The copy is drawn into an sRGB bitmap that
//! Mine owns and leaves as straight RGBA, so the caller encodes it by the
//! same rule as every other preview (П6).

use std::ffi::c_void;
use std::os::unix::ffi::OsStrExt as _;
use std::path::Path;

use anyhow::{bail, Result};

pub(crate) type CFTypeRef = *const c_void;

#[repr(C)]
#[derive(Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

/// `CFDictionaryKeyCallBacks` and `CFDictionaryValueCallBacks`: a version and
/// five or four function pointers. Only their address is passed.
#[repr(C)]
struct DictionaryKeyCallBacks([usize; 6]);
#[repr(C)]
struct DictionaryValueCallBacks([usize; 5]);

/// `kCFNumberSInt64Type`.
const CF_NUMBER_SINT64: isize = 4;
/// `kCGImageAlphaPremultipliedLast` with the default byte order: R, G, B, A
/// bytes, the only 8-bit RGBA layout a bitmap context draws into.
const RGBA_PREMULTIPLIED_LAST: u32 = 1;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFTypeDictionaryKeyCallBacks: DictionaryKeyCallBacks;
    static kCFTypeDictionaryValueCallBacks: DictionaryValueCallBacks;
    static kCFBooleanTrue: CFTypeRef;
    static kCFBooleanFalse: CFTypeRef;
    fn CFRelease(object: CFTypeRef);
    fn CFURLCreateFromFileSystemRepresentation(
        allocator: CFTypeRef,
        buffer: *const u8,
        length: isize,
        is_directory: u8,
    ) -> CFTypeRef;
    fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const DictionaryKeyCallBacks,
        value_callbacks: *const DictionaryValueCallBacks,
    ) -> CFTypeRef;
    fn CFNumberCreate(allocator: CFTypeRef, number_type: isize, value: *const c_void) -> CFTypeRef;
}

#[link(name = "ImageIO", kind = "framework")]
unsafe extern "C" {
    static kCGImageSourceShouldCache: CFTypeRef;
    static kCGImageSourceShouldCacheImmediately: CFTypeRef;
    static kCGImageSourceCreateThumbnailFromImageAlways: CFTypeRef;
    static kCGImageSourceThumbnailMaxPixelSize: CFTypeRef;
    fn CGImageSourceCreateWithURL(url: CFTypeRef, options: CFTypeRef) -> CFTypeRef;
    fn CGImageSourceCreateThumbnailAtIndex(
        source: CFTypeRef,
        index: usize,
        options: CFTypeRef,
    ) -> CFTypeRef;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    static kCGColorSpaceSRGB: CFTypeRef;
    fn CGImageGetWidth(image: CFTypeRef) -> usize;
    fn CGImageGetHeight(image: CFTypeRef) -> usize;
    fn CGColorSpaceCreateWithName(name: CFTypeRef) -> CFTypeRef;
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: CFTypeRef,
        bitmap_info: u32,
    ) -> CFTypeRef;
    fn CGContextDrawImage(context: CFTypeRef, rect: CGRect, image: CFTypeRef);
}

/// A Core Foundation object this module created, released once.
struct Owned(CFTypeRef);

impl Owned {
    fn new(object: CFTypeRef) -> Option<Self> {
        // Lazily: a null `Self` built and dropped would release null.
        (!object.is_null()).then(|| Self(object))
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: `Owned` holds only a non-null object returned by a Create
        // call, which the caller owns and releases exactly here.
        unsafe { CFRelease(self.0) }
    }
}

fn dictionary(entries: &[(CFTypeRef, CFTypeRef)]) -> Option<Owned> {
    let keys: Vec<CFTypeRef> = entries.iter().map(|entry| entry.0).collect();
    let values: Vec<CFTypeRef> = entries.iter().map(|entry| entry.1).collect();
    // SAFETY: keys and values are live CF objects for the length given; the
    // standard type callbacks retain them in the dictionary.
    Owned::new(unsafe {
        CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            entries.len().cast_signed(),
            &raw const kCFTypeDictionaryKeyCallBacks,
            &raw const kCFTypeDictionaryValueCallBacks,
        )
    })
}

/// The picture at `source` reduced so that its longer side is at most
/// `max_side`, as straight (not premultiplied) sRGB RGBA. Orientation in the
/// picture's metadata is not applied, as `image` does not apply it either:
/// a preview has the size its header gives, whoever builds it.
///
/// # Errors
///
/// When ImageIO cannot read the file as a picture or cannot reduce it.
pub fn reduced_picture(source: &Path, max_side: u32) -> Result<image::RgbaImage> {
    let path = source.as_os_str().as_bytes();
    // SAFETY: the buffer is the path's bytes for the length given.
    let Some(url) = Owned::new(unsafe {
        CFURLCreateFromFileSystemRepresentation(std::ptr::null(), path.as_ptr(), path.len().cast_signed(), 0)
    }) else {
        bail!("ImageIO: no file URL for {}", source.display());
    };
    // SAFETY: the keys and booleans are constants of the frameworks.
    let (source_options, max_side_number) = unsafe {
        let max = i64::from(max_side);
        (
            dictionary(&[(kCGImageSourceShouldCache, kCFBooleanFalse)]),
            Owned::new(CFNumberCreate(std::ptr::null(), CF_NUMBER_SINT64, (&raw const max).cast())),
        )
    };
    let (Some(source_options), Some(max_side_number)) = (source_options, max_side_number) else {
        bail!("ImageIO: no options for {}", source.display());
    };
    // SAFETY: `url` and `source_options` are live objects.
    let Some(image_source) =
        Owned::new(unsafe { CGImageSourceCreateWithURL(url.0, source_options.0) })
    else {
        bail!("ImageIO cannot open the picture: {}", source.display());
    };
    // SAFETY: the keys and booleans are constants of the frameworks.
    let thumbnail_options = unsafe {
        dictionary(&[
            (kCGImageSourceCreateThumbnailFromImageAlways, kCFBooleanTrue),
            (kCGImageSourceThumbnailMaxPixelSize, max_side_number.0),
            (kCGImageSourceShouldCacheImmediately, kCFBooleanTrue),
        ])
    };
    let Some(thumbnail_options) = thumbnail_options else {
        bail!("ImageIO: no options for {}", source.display());
    };
    // SAFETY: `image_source` and `thumbnail_options` are live objects.
    let Some(reduced) = Owned::new(unsafe {
        CGImageSourceCreateThumbnailAtIndex(image_source.0, 0, thumbnail_options.0)
    }) else {
        bail!("ImageIO cannot decode the picture: {}", source.display());
    };
    // SAFETY: `reduced` is a live CGImage.
    let (width, height) = unsafe { (CGImageGetWidth(reduced.0), CGImageGetHeight(reduced.0)) };
    let (Ok(out_width), Ok(out_height)) = (u32::try_from(width), u32::try_from(height)) else {
        bail!("ImageIO gave a reduced picture of {width}×{height}: {}", source.display());
    };
    if width == 0 || height == 0 || out_width > max_side.max(1) || out_height > max_side.max(1) {
        bail!("ImageIO gave a reduced picture of {width}×{height}: {}", source.display());
    }

    // SAFETY: `reduced` is a live CGImage of `width` × `height`.
    unsafe { straight_rgba(reduced.0, out_width, out_height) }
        .ok_or_else(|| anyhow::anyhow!("CoreGraphics could not draw the reduced picture: {}", source.display()))
}

/// The `CGImage` at `image`, of `width` × `height`, drawn into an sRGB
/// bitmap Mine owns, as straight (not premultiplied) RGBA. `None` when
/// CoreGraphics gives no colour space or no bitmap context. The video frame
/// of `system_video` is drawn here too, so a frame and a picture leave the
/// system decoders in the same form.
///
/// # Safety
///
/// `image` is a live `CGImage` whose size is `width` × `height`.
pub(crate) unsafe fn straight_rgba(image: CFTypeRef, width: u32, height: u32) -> Option<image::RgbaImage> {
    let (columns, rows) = (width as usize, height as usize);
    let bytes_per_row = columns * 4;
    let mut pixels = vec![0u8; bytes_per_row * rows];
    // SAFETY: `kCGColorSpaceSRGB` is a constant name of the framework.
    let space = Owned::new(unsafe { CGColorSpaceCreateWithName(kCGColorSpaceSRGB) })?;
    // SAFETY: `pixels` holds `bytes_per_row × rows` bytes and outlives the
    // context, which is released before `pixels` is read; `image` is live
    // by the contract of this function.
    unsafe {
        let context = Owned::new(CGBitmapContextCreate(
            pixels.as_mut_ptr().cast(),
            columns,
            rows,
            8,
            bytes_per_row,
            space.0,
            RGBA_PREMULTIPLIED_LAST,
        ))?;
        let rect = CGRect {
            origin: CGPoint { x: 0.0, y: 0.0 },
            size: CGSize {
                width: f64::from(width),
                height: f64::from(height),
            },
        };
        CGContextDrawImage(context.0, rect, image);
    }
    unpremultiply(&mut pixels);
    image::RgbaImage::from_raw(width, height, pixels)
}

/// The `CGImage` at `image` at its own size, drawn as [`straight_rgba`]
/// draws it. `None` for an image without pixels.
///
/// # Safety
///
/// `image` is a live `CGImage`.
pub(crate) unsafe fn image_rgba(image: CFTypeRef) -> Option<image::RgbaImage> {
    // SAFETY: `image` is live by the contract of this function.
    let (width, height) = unsafe { (CGImageGetWidth(image), CGImageGetHeight(image)) };
    let (width, height) = (u32::try_from(width).ok()?, u32::try_from(height).ok()?);
    if width == 0 || height == 0 {
        return None;
    }
    // SAFETY: the size was read from `image` itself.
    unsafe { straight_rgba(image, width, height) }
}

/// Straight alpha from premultiplied: a bitmap context stores colour times
/// alpha, and every encoder Mine uses expects colour alone.
fn unpremultiply(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u16::from(pixel[3]);
        if alpha == 0 || alpha == 255 {
            continue;
        }
        for channel in &mut pixel[..3] {
            let straight = (u16::from(*channel) * 255 + alpha / 2) / alpha;
            *channel = straight.min(255) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_transparent_picture_keeps_its_alpha_and_its_colour() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("glass.png");
        image::RgbaImage::from_pixel(1000, 500, image::Rgba([200, 100, 50, 128]))
            .save(&source)
            .unwrap();

        let reduced = reduced_picture(&source, 100).unwrap();

        assert_eq!(reduced.dimensions(), (100, 50));
        let pixel = reduced.get_pixel(50, 25).0;
        assert_eq!(pixel[3], 128, "the alpha survives");
        for (got, want) in pixel[..3].iter().zip([200u8, 100, 50]) {
            assert!(got.abs_diff(want) <= 2, "colour {pixel:?} is not premultiplied");
        }
    }

    #[test]
    fn a_file_that_is_no_picture_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("noise.jpg");
        std::fs::write(&source, b"not a picture at all").unwrap();

        assert!(reduced_picture(&source, 640).is_err());
    }
}
