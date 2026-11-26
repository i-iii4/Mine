//! Address of the local page that hosts an element's YouTube player.
use super::state::CommandError;
use crate::youtube_embed::YoutubeEmbedServer;

#[tauri::command]
pub fn youtube_player_url(
    source_url: String,
    server: tauri::State<'_, YoutubeEmbedServer>,
) -> Result<String, CommandError> {
    server
        .player_url(&source_url)
        .map_err(|error| CommandError::Internal(error.to_string()))
}

/// The pointer is over one of the calling tab page's source video frames now
/// (`over`), or not. A right click meanwhile opens Mine's menu
/// (SPEC_MEDIA_ASSET_ACTIONS.md, «Меню видео источника»). On the main thread,
/// so a page's reports keep their order and reach the shell before the menu
/// they decide.
#[tauri::command(rename_all = "snake_case")]
pub fn report_source_video_pointer(webview: tauri::Webview, over: bool) {
    crate::frame_context_menu::report_video_pointer(webview.label(), over);
}
