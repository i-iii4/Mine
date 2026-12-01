//! Portable content rules shared by native clients and browser WebAssembly.
//!
//! Filesystem observations, clocks, networking and persistence belong to the
//! executors; these modules only interpret supplied content and facts.

pub mod article_audio;
pub mod element;
pub mod element_association;
pub mod channel;
pub mod collection;
pub mod collection_order;
pub mod markdown;
pub mod markdown_images;
pub mod markdown_link;
pub mod media_type;
pub mod note_format;
pub mod search;
pub mod source_patch;
pub mod tag;
pub mod vault;
pub mod video_source;
