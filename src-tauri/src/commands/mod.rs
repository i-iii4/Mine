/// Tauri commands: thin IPC layer between frontend and backend.
/// Contains no business logic. Delegates to domain/ and storage/.
/// Article audio is behind the `article-audio` feature and off by default. The
/// modules stay in the tree; see SPEC_ARTICLE_AUDIO.md.
#[cfg(feature = "article-audio")]
pub mod article_audio;
#[cfg(feature = "article-audio")]
mod article_audio_desktop;
pub mod elements;
pub mod element_copy;
pub mod element_folder;
pub mod app_open;
pub mod element_associations;
pub mod channels;
pub mod clipboard;
pub mod display_options;
pub mod clipper_setup;
pub mod collection_order;
pub mod cloud_recommendation;
pub mod conflicts;
pub mod edit_menu;
pub mod edit_recovery;
pub mod edit_sessions;
pub mod effects;
pub mod feed_read_log;
// The frame cost run is the debug copy's alone: the release build has
// neither the module nor its command (SPEC_GLASS_ROW.md, СР19).
#[cfg(debug_assertions)]
pub mod frame_cost;
pub mod freshness;
pub mod graph;
pub mod icloud_progress;
pub mod import;
pub mod menu_panel;
pub mod merge_timing;
pub mod native_shell_smoke;
pub mod outside_window;
pub mod note_edit;
pub mod note_format;
mod preview_reconcile;
pub mod search;
pub mod settings;
pub mod shortcuts;
pub mod source_video_download;
pub mod space_events;
pub mod spaces;
pub mod startup;
pub mod state;
pub mod tabs;
pub mod tags;
mod thumbnail_sweeps;
pub mod thumbnails;
pub mod updates;
pub mod vault;
pub mod window_chrome;
pub mod youtube_player;
