//! A frame of a video from AVFoundation, the video decoder of macOS
//! (SPEC_THUMBNAILS.md, «Кадр видео строит AVFoundation», 29.11.2026).
//!
//! `AVAssetImageGenerator` decodes the frame with the system decoder of the
//! codec (H.264 of any profile, HEVC, ProRes), turns it as the video's track
//! says (`appliesPreferredTrackTransform`) and reduces it inside the decoder
//! to the preview's side (`maximumSize`), so a 4K frame is never handed to
//! Mine whole. The frame is drawn by `system_picture::image_rgba`, the same
//! sRGB bitmap a picture from ImageIO leaves in.
//!
//! The frame is chosen by the rule the browser's decoder has followed since
//! the first video preview (`extractVideoFrame` in
//! `src/hooks/useThumbnailUpgrade.ts`): the first of the moments 0.1, 0.5, 1
//! and 2 seconds, each no later than nine tenths of the video, whose frame
//! is not near black; when every one of them is, the last of them. A dark
//! video is still a picture of itself: until 29.11.2026 the Rust decoder
//! refused every frame darker than the threshold and wrote the element's text
//! instead.

use std::ffi::c_void;
use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use block2::RcBlock;
use objc2::encode::{Encode, Encoding, RefEncode};
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::{NSSize, NSString};

use crate::storage::system_picture::{self, CFTypeRef};

/// Moments of the video, in seconds, whose frames are tried in order. The
/// browser tries the same (`SEEK_CANDIDATES`), so a frame Rust makes and one
/// the browser made before are taken at the same moment.
const CANDIDATE_SECONDS: [f64; 4] = [0.1, 0.5, 1.0, 2.0];

/// A candidate is no later than this share of the video, so a clip shorter
/// than a moment gives its frame near the end and not none (the browser:
/// `Math.min(t, video.duration * 0.9)`).
const LATEST_SHARE: f64 = 0.9;

/// Mean of the red, green and blue values below which a frame is near black
/// and the next candidate is tried (the browser: `BRIGHTNESS_THRESHOLD`).
pub const NEAR_BLACK_MEAN: u64 = 40;

/// How long all the frames of one video may take. The browser gives a video
/// the same 10 seconds once its metadata is read (`VIDEO_DECODE_TIMEOUT_MS`).
const DECODE_BUDGET: Duration = Duration::from_secs(10);

/// Time scale of the moments asked: 600 ticks a second, the scale QuickTime
/// uses, divides every common frame rate.
const TIMESCALE: i32 = 600;

/// `CMTime`, a moment of a media timeline.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

// SAFETY: the layout above is `CMTime` of CoreMedia, `{?=qiIq}`.
unsafe impl Encode for CMTime {
    const ENCODING: Encoding = Encoding::Struct(
        "?",
        &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING],
    );
}

// SAFETY: a pointer to `CMTime` is encoded as a pointer to its struct.
unsafe impl RefEncode for CMTime {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

/// `kCMTimeFlags_Valid`.
const CM_TIME_VALID: u32 = 1;

#[link(name = "CoreMedia", kind = "framework")]
unsafe extern "C" {
    static kCMTimeZero: CMTime;
    fn CMTimeMakeWithSeconds(seconds: f64, preferred_timescale: i32) -> CMTime;
    fn CMTimeGetSeconds(time: CMTime) -> f64;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRetain(object: CFTypeRef) -> CFTypeRef;
    fn CFRelease(object: CFTypeRef);
}

// Links AVFoundation, whose classes are looked up by name below.
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {}

/// A `CGImage` retained by the generator's handler and released here, on
/// whichever thread drops it.
struct Frame(CFTypeRef);

// SAFETY: a CGImage is immutable and its retain count is atomic: it may be
// released on another thread than the one that retained it.
unsafe impl Send for Frame {}

impl Drop for Frame {
    fn drop(&mut self) {
        // SAFETY: `Frame` holds only a non-null image it retained once.
        unsafe { CFRelease(self.0) }
    }
}

/// The frame of the video at `source` that stands for it, reduced so that its
/// longer side is at most `max_side` and turned as the video is shown.
///
/// # Errors
///
/// When AVFoundation cannot open the file as a video, cannot decode any of
/// the candidate frames, or takes longer than [`DECODE_BUDGET`].
pub fn poster_frame(source: &Path, max_side: u32) -> Result<image::RgbImage> {
    autoreleasepool(|_| poster_frame_in_pool(source, max_side))
}

fn poster_frame_in_pool(source: &Path, max_side: u32) -> Result<image::RgbImage> {
    let Some(path) = source.to_str() else {
        bail!("AVFoundation: the path is not UTF-8: {}", source.display());
    };
    let path = NSString::from_str(path);
    // SAFETY: `fileURLWithPath:` takes a live string and answers a URL.
    let url: Option<Retained<AnyObject>> = unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] };
    let Some(url) = url else {
        bail!("AVFoundation: no file URL for {}", source.display());
    };
    // SAFETY: `URLAssetWithURL:options:` takes a live URL and nil options.
    let asset: Option<Retained<AnyObject>> = unsafe {
        msg_send![class!(AVURLAsset), URLAssetWithURL: &*url, options: std::ptr::null::<AnyObject>()]
    };
    let Some(asset) = asset else {
        bail!("AVFoundation cannot open the video: {}", source.display());
    };
    // SAFETY: `assetImageGeneratorWithAsset:` takes a live asset.
    let generator: Option<Retained<AnyObject>> =
        unsafe { msg_send![class!(AVAssetImageGenerator), assetImageGeneratorWithAsset: &*asset] };
    let Some(generator) = generator else {
        bail!("AVFoundation: no frame generator for {}", source.display());
    };
    let side = f64::from(max_side.max(1));
    // SAFETY: the setters take a BOOL, a CGSize and CMTime values; the
    // zero time is a constant of CoreMedia.
    unsafe {
        let _: () = msg_send![&*generator, setAppliesPreferredTrackTransform: Bool::YES];
        let _: () = msg_send![&*generator, setMaximumSize: NSSize::new(side, side)];
        // An exact moment, as the browser's seek takes it, so a frame is
        // the same whoever decodes it.
        let _: () = msg_send![&*generator, setRequestedTimeToleranceBefore: kCMTimeZero];
        let _: () = msg_send![&*generator, setRequestedTimeToleranceAfter: kCMTimeZero];
    }
    // SAFETY: `duration` of a file asset loads its header and answers a time.
    let duration: CMTime = unsafe { msg_send![&*asset, duration] };
    let seconds = (duration.flags & CM_TIME_VALID != 0)
        // SAFETY: `duration` is a valid CMTime.
        .then(|| unsafe { CMTimeGetSeconds(duration) })
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0);

    let deadline = Instant::now() + DECODE_BUDGET;
    let mut last = None;
    let mut last_error = None;
    for moment in candidate_moments(seconds) {
        match frame_at(&generator, moment, deadline) {
            Ok(frame) => {
                let near_black = mean_value(&frame) < NEAR_BLACK_MEAN;
                last = Some(frame);
                if !near_black {
                    break;
                }
            }
            Err(error) if Instant::now() >= deadline => {
                last_error = Some(error);
                break;
            }
            Err(error) => last_error = Some(error),
        }
    }
    match (last, last_error) {
        (Some(frame), _) => Ok(frame),
        (None, Some(error)) => Err(error.context(format!("AVFoundation cannot decode a frame of {}", source.display()))),
        (None, None) => bail!("AVFoundation cannot decode a frame of {}", source.display()),
    }
}

/// The moments tried for a video of `seconds` (unknown: the moments as they
/// are), each one once.
fn candidate_moments(seconds: Option<f64>) -> Vec<f64> {
    let mut moments: Vec<f64> = Vec::with_capacity(CANDIDATE_SECONDS.len());
    for candidate in CANDIDATE_SECONDS {
        let moment = seconds.map_or(candidate, |seconds| candidate.min(seconds * LATEST_SHARE));
        if moments.last().is_none_or(|last| (last - moment).abs() > f64::EPSILON) {
            moments.push(moment);
        }
    }
    moments
}

/// The frame at `moment` seconds, waited for until `deadline`.
fn frame_at(generator: &AnyObject, moment: f64, deadline: Instant) -> Result<image::RgbImage> {
    let (sender, receiver) = mpsc::channel::<std::result::Result<Frame, String>>();
    let handler = RcBlock::new(move |image: *const c_void, _actual: CMTime, error: *mut AnyObject| {
        let answer = if image.is_null() {
            // SAFETY: AVFoundation hands nil or a live NSError.
            Err(unsafe { error.as_ref() }.map_or_else(
                || "no frame and no error".to_string(),
                |error| {
                    // SAFETY: `localizedDescription` of an NSError answers a string.
                    let description: Retained<NSString> = unsafe { msg_send![error, localizedDescription] };
                    description.to_string()
                },
            ))
        } else {
            // SAFETY: the image is live for the handler; retained, it
            // outlives it and is released by `Frame`.
            Ok(Frame(unsafe { CFRetain(image) }))
        };
        // The receiver is gone when the wait ran out: the frame is dropped.
        let _ = sender.send(answer);
    });
    // SAFETY: the time is made by CoreMedia and the handler matches
    // `void (^)(CGImageRef, CMTime, NSError *)`; the generator copies it.
    unsafe {
        let time = CMTimeMakeWithSeconds(moment, TIMESCALE);
        let _: () = msg_send![generator, generateCGImageAsynchronouslyForTime: time, completionHandler: &*handler];
    }
    let wait = deadline.saturating_duration_since(Instant::now());
    let answer = match receiver.recv_timeout(wait) {
        Ok(answer) => answer,
        Err(_) => {
            // SAFETY: cancelling answers every request with an error.
            let _: () = unsafe { msg_send![generator, cancelAllCGImageGeneration] };
            bail!("AVFoundation took longer than {} s", DECODE_BUDGET.as_secs());
        }
    };
    let frame = answer.map_err(|reason| anyhow!("no frame at {moment} s: {reason}"))?;
    // SAFETY: `frame` holds a live CGImage.
    let rgba = unsafe { system_picture::image_rgba(frame.0) }
        .ok_or_else(|| anyhow!("CoreGraphics could not draw the frame at {moment} s"))?;
    Ok(image::DynamicImage::ImageRgba8(rgba).to_rgb8())
}

/// The mean of the red, green and blue values of `frame`.
pub fn mean_value(frame: &image::RgbImage) -> u64 {
    let raw = frame.as_raw();
    raw.iter().map(|&value| u64::from(value)).sum::<u64>() / (raw.len().max(1) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_clip_is_tried_near_its_end_and_each_moment_once() {
        assert_eq!(candidate_moments(Some(60.0)), vec![0.1, 0.5, 1.0, 2.0]);
        assert_eq!(candidate_moments(None), vec![0.1, 0.5, 1.0, 2.0]);
        let short = candidate_moments(Some(0.2));
        assert_eq!(short.len(), 2, "{short:?}");
        assert!((short[0] - 0.1).abs() < 1e-9 && (short[1] - 0.18).abs() < 1e-9, "{short:?}");
    }

    #[test]
    fn a_file_that_is_no_video_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("noise.mp4");
        std::fs::write(&source, b"not a video at all").unwrap();

        assert!(poster_frame(&source, 640).is_err());
    }
}

