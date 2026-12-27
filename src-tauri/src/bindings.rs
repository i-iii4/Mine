//! Generated TypeScript contract for Rust-owned IPC DTOs.

use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use specta::TypeCollection;
use specta_typescript::{BigIntExportBehavior, Typescript};

use crate::commands::elements::{
    CreateElementParams, CreateMediaAssetElementParams, DeleteElementMedia, DeleteElementOutcome,
    DeleteElementsOutcome, DeleteElementsPlan,
    DeleteElementPlan, DeleteMediaAssetKind, DeleteMediaAssetPlan, DeleteTextSelectionParams,
    ExtractTextSelectionParams,
    MediaAssetActionError, MediaAssetMutationResult, MediaAssetReferenceElement,
    MediaAssetReferenceKind, MergeElementsError, MergeElementsResult, RemoveMediaAssetFromElementParams,
    RenameElementError, RenameElementResult, RenameMediaAssetParams, TextSelectionExtractError,
    TextSourceRange,
};
use crate::commands::clipboard::ClipboardPayload;
use crate::commands::shortcuts::ShortcutBinding;
use crate::commands::channels::{
    ElementCollection, ChannelDto, ChannelPreviewsSnapshot, CollectionDeleted, PreviewItem,
    TaxonomySnapshot,
};
use crate::commands::import::{ArenaChannelInfo, ImportChannelRequest};
use crate::commands::native_shell_smoke::NativeShellSmokeReport;
use crate::commands::settings::{
    DeleteOrphanResult, OrphanMedia, OrphanMediaBatchRequest, OrphanMediaList, PromoteOrphanResult,
    SpaceStats,
};
use crate::commands::effects::{Changed, RenamedKind, SpaceRename, VaultChangedPayload};
use crate::commands::spaces::SelectionStamp;
use crate::commands::state::CommandError;
use crate::commands::vault::SpaceMovedPayload;
use crate::domain::windows::{
    MainViewMode, OpenElement, ScrollAnchor, SidebarIntent, SidebarLayout, SidebarOverlay, TabId,
    TabLocation, TabSide, TabSpace, TabView, WindowId,
};
use crate::tabs::drag::{
    DropHover, DropItem, ElementDragBegin, ElementDragDrawer, ElementDragDrop, ElementDragOver, ElementDragPlace, ElementDragUpdate,
    ElementTabsConfirm,
};
use crate::tabs::{
    SpaceLead, TabBarState, TabBarTab, TabBootstrap, TabFileDrag, TabHistory, TabHistoryStep, TabVisibility,
};
use crate::updater::{UpdateError, UpdateStage, UpdateStatus};
use crate::commands::cloud_recommendation::CloudRecommendationState;
use crate::commands::conflicts::VaultConflictsChanged;
use crate::commands::freshness::VaultFreshnessChanged;
use crate::storage::reconcile::{ReconcileFileError, ReconcileFileErrorKind};
use crate::commands::icloud_progress::{
    IcloudDownloadProgress, IcloudDownloadStatus, NoteDownloadProgress,
};
use crate::storage::icloud_conflicts::{ConflictChoice, ConflictVersion, VaultConflict, VaultConflictError};
use crate::commands::vault::{SpaceEntry, UnavailableVault, UnavailableVaultReason, VaultOpenResult, VaultWriteLayoutDto};
use crate::import::importer::{ImportChannelResult, ImportProgress};
use crate::storage::article_audio::{ArticleAudioState, ArticleAudioStatus};
use crate::storage::graph::{
    GraphLink, GraphLinkKind, GraphNode, GraphNodeKind, GraphOptions, GraphScope, GraphScopeKind,
    GraphSnapshot, GraphTruncationReason,
};
use crate::storage::index::{
    FeedPlaybackContainer, FeedPlaybackDescriptor, FeedPlaybackKind, FeedPlaybackProfile,
    FeedPreviewKind, FeedPreviewManifest, FeedPreviewTile, IndexedElement, LightElement, SearchMatch,
    SearchMatchField, SearchMatchKind, SearchTextRange, TagCount, ThumbFormat,
};
use crate::storage::projection::{FeedPatch, GridSnapshot, ProjectionRevision};
use crate::storage::element_queries::{FeedPageToken, FeedPatchRow};
use crate::commands::feed_read_log::FeedReadReason;
use crate::storage::search_projection::{SearchPageToken, SearchRevision, SearchSnapshot};
use crate::storage::task_toggle::{TaskToggleError, ToggleTaskItemParams};
use crate::storage::note_edit::{
    NoteBodyState, NoteEditError, NoteSaveError, SaveNoteBodyParams, SavedNoteBody,
};
use crate::storage::note_links::{LabelMatch, NoteLinkQuery, NoteLinkSuggestion};
use crate::commands::edit_sessions::{FlushEditsPayload, NoteChangedPayload};
use crate::commands::edit_recovery::KeepUnsavedEditsParams;
use crate::storage::edit_recovery::{KeptEdits, UnsavedReason};
use crate::commands::element_folder::ElementFolderMovedPayload;
use crate::domain::edit_menu::{EditMenuCommand, FocusedEditor};
use crate::watcher::handler::ScanResult;
use crate::menu_panel::geometry::{
    MenuAlign, MenuOpener, MenuPanelLayout, MenuPanelSize, MenuSide, ScreenPoint, ScreenRect, SubmenuSize,
};
use crate::menu_panel::spec::{
    MenuAction, MenuAnswer, MenuCollection, MenuEntry, MenuIcon, MenuItemVariant, MenuNoteTone, MenuOption, MenuSpace,
    MenuSpec, MenuWidget, MenuWidgetAction, MenuWidthRole,
};
use crate::domain::drag_action::DragAction;
use crate::outside_window::geometry::{CaptionPlace, CaptionRow, DragViewSize, PageArea, PreviewSide};
use crate::outside_window::{
    ElementStack, OutsideCloseReason, OutsideCollection, OutsideLook, OutsidePageMessage, OutsidePageReport, OutsideRefusal,
    OutsideSourceMessage, OutsideTile, OutsideWindowStatus, PreviewContent, PreviewDropReason, PreviewEvent,
    PreviewOpenRequest, PreviewPhase, PreviewReport, PreviewStep, PreviewStepRequest,
};
use crate::menu_panel::{
    MenuPanelCloseOutcome, MenuPanelCloseReason, MenuPanelOpenRequest, MenuPanelPageMessage, MenuPanelPageRequest,
    MenuPanelGlass, MenuPanelGlassMotion, MenuPanelGlassPose, MenuPanelGlassShape, MenuPanelPaint, MenuPanelProgress, MenuPanelRefusal, MenuPanelSourceMessage, MenuPanelStatus, MenuPanelStep,
    MenuPanelToPage, MenuPanelToSource,
};

pub fn export_types(check_only: bool) -> Result<()> {
    let mut types = TypeCollection::default();
    types
        .register::<mine_core::save::CaptureRequest>()
        .register::<mine_core::save::CoreCommand>()
        .register::<mine_core::page_files::PageFilePlan>()
        .register::<mine_core::page_files::InlineMedia>()
        .register::<mine_core::page_files::ElementPictureRole>()
        .register::<mine_core::page_files::AddressRefusal>()
        .register::<mine_core::save::SaveError>()
        .register::<mine_core::save::SaveAction>()
        .register::<mine_core::save::SaveOutcome>()
        .register::<mine_core::save::SaveExecutor>()
        .register::<IndexedElement>()
        .register::<TabId>()
        .register::<WindowId>()
        .register::<TabSpace>()
        .register::<TabView>()
        .register::<TabLocation>()
        .register::<MainViewMode>()
        .register::<OpenElement>()
        .register::<ScrollAnchor>()
        .register::<SidebarLayout>()
        .register::<SidebarOverlay>()
        .register::<SidebarIntent>()
        .register::<SelectionStamp>()
        .register::<TabBarState>()
        .register::<TabBarTab>()
        .register::<TabHistory>()
        .register::<TabHistoryStep>()
        .register::<TabBootstrap>()
        .register::<TabVisibility>()
        .register::<TabFileDrag>()
        .register::<SpaceLead>()
        .register::<VaultChangedPayload>()
        .register::<SpaceRename>()
        .register::<RenamedKind>()
        .register::<SpaceMovedPayload>()
        .register::<DropHover>()
        .register::<DropItem>()
        .register::<ElementDragBegin>()
        .register::<ElementDragUpdate>()
        .register::<ElementDragOver>()
        .register::<ElementDragDrop>()
        .register::<ElementTabsConfirm>()
        .register::<ElementDragPlace>()
        .register::<DragAction>()
        .register::<CaptionRow>()
        .register::<CaptionPlace>()
        .register::<DragViewSize>()
        .register::<crate::commands::element_copy::ElementsCopied>()
        .register::<crate::commands::element_copy::ElementCopyFailure>()
        .register::<TabSide>()
        .register::<ClipboardPayload>()
        .register::<ShortcutBinding>()
        .register::<LightElement>()
        .register::<FeedPreviewKind>()
        .register::<FeedPreviewTile>()
        .register::<FeedPreviewManifest>()
        .register::<FeedPlaybackContainer>()
        .register::<FeedPlaybackKind>()
        .register::<FeedPlaybackProfile>()
        .register::<FeedPlaybackDescriptor>()
        .register::<ArticleAudioStatus>()
        .register::<ArticleAudioState>()
        .register::<SearchMatchField>()
        .register::<SearchMatchKind>()
        .register::<SearchTextRange>()
        .register::<SearchMatch>()
        .register::<TagCount>()
        .register::<ThumbFormat>()
        .register::<GridSnapshot>()
        .register::<crate::storage::element_queries::FeedOrder>()
        .register::<FeedPatch>()
        .register::<FeedPatchRow>()
        .register::<FeedPageToken>()
        .register::<FeedReadReason>()
        .register::<Changed<()>>()
        .register::<crate::storage::element_associations::ElementAssociationKind>()
        .register::<crate::storage::element_associations::ElementAssociationGroup>()
        .register::<crate::storage::element_associations::ElementAssociations>()
        .register::<ProjectionRevision>()
        .register::<SearchPageToken>()
        .register::<SearchRevision>()
        .register::<SearchSnapshot>()
        .register::<GraphNodeKind>()
        .register::<GraphLinkKind>()
        .register::<GraphScopeKind>()
        .register::<GraphScope>()
        .register::<GraphOptions>()
        .register::<GraphTruncationReason>()
        .register::<GraphNode>()
        .register::<GraphLink>()
        .register::<GraphSnapshot>()
        .register::<ChannelDto>()
        .register::<CollectionDeleted>()
        .register::<TaxonomySnapshot>()
        .register::<ElementCollection>()
        .register::<PreviewItem>()
        .register::<ChannelPreviewsSnapshot>()
        .register::<RenameElementResult>()
        .register::<CreateElementParams>()
        .register::<CreateMediaAssetElementParams>()
        .register::<RenameMediaAssetParams>()
        .register::<MediaAssetReferenceKind>()
        .register::<RemoveMediaAssetFromElementParams>()
        .register::<ExtractTextSelectionParams>()
        .register::<TextSourceRange>()
        .register::<DeleteTextSelectionParams>()
        .register::<ToggleTaskItemParams>()
        .register::<DeleteMediaAssetKind>()
        .register::<DeleteElementMedia>()
        .register::<DeleteElementPlan>()
        .register::<DeleteElementOutcome>()
        .register::<DeleteElementsPlan>()
        .register::<DeleteElementsOutcome>()
        .register::<MergeElementsResult>()
        .register::<crate::commands::merge_timing::MergeTiming>()
        .register::<crate::commands::merge_timing::MergeStepTime>()
        .register::<crate::commands::merge_timing::MergeStep>()
        .register::<MediaAssetMutationResult>()
        .register::<MediaAssetReferenceElement>()
        .register::<DeleteMediaAssetPlan>()
        .register::<RenameElementError>()
        .register::<MediaAssetActionError>()
        .register::<TextSelectionExtractError>()
        .register::<TaskToggleError>()
        .register::<SaveNoteBodyParams>()
        .register::<SavedNoteBody>()
        .register::<NoteSaveError>()
        .register::<NoteEditError>()
        .register::<NoteBodyState>()
        .register::<NoteLinkQuery>()
        .register::<NoteLinkSuggestion>()
        .register::<LabelMatch>()
        .register::<NoteChangedPayload>()
        .register::<ElementFolderMovedPayload>()
        .register::<FlushEditsPayload>()
        .register::<KeepUnsavedEditsParams>()
        .register::<KeptEdits>()
        .register::<UnsavedReason>()
        .register::<EditMenuCommand>()
        .register::<FocusedEditor>()
        .register::<MergeElementsError>()
        .register::<ScanResult>()
        .register::<VaultOpenResult>()
        .register::<VaultWriteLayoutDto>()
        .register::<UnavailableVault>()
        .register::<SpaceEntry>()
        .register::<UnavailableVaultReason>()
        .register::<CloudRecommendationState>()
        .register::<IcloudDownloadProgress>()
        .register::<NoteDownloadProgress>()
        .register::<IcloudDownloadStatus>()
        .register::<ConflictVersion>()
        .register::<VaultConflict>()
        .register::<ConflictChoice>()
        .register::<VaultConflictError>()
        .register::<VaultConflictsChanged>()
        .register::<VaultFreshnessChanged>()
        .register::<ReconcileFileError>()
        .register::<ReconcileFileErrorKind>()
        .register::<ArenaChannelInfo>()
        .register::<ImportChannelRequest>()
        .register::<ImportChannelResult>()
        .register::<ImportProgress>()
        .register::<NativeShellSmokeReport>()
        .register::<CommandError>()
        .register::<UpdateError>()
        .register::<UpdateStage>()
        .register::<UpdateStatus>()
        .register::<SpaceStats>()
        .register::<OrphanMedia>()
        .register::<OrphanMediaList>()
        .register::<OrphanMediaBatchRequest>()
        .register::<PromoteOrphanResult>()
        .register::<DeleteOrphanResult>()
        .register::<ScreenRect>()
        .register::<ScreenPoint>()
        .register::<MenuPanelSize>()
        .register::<SubmenuSize>()
        .register::<MenuWidthRole>()
        .register::<MenuIcon>()
        .register::<MenuItemVariant>()
        .register::<MenuCollection>()
        .register::<MenuNoteTone>()
        .register::<MenuOption>()
        .register::<MenuSpace>()
        .register::<MenuWidget>()
        .register::<MenuEntry>()
        .register::<MenuSpec>()
        .register::<MenuWidgetAction>()
        .register::<MenuAction>()
        .register::<MenuAnswer>()
        .register::<MenuPanelStatus>()
        .register::<MenuPanelOpenRequest>()
        .register::<MenuPanelToSource>()
        .register::<MenuPanelSourceMessage>()
        .register::<MenuPanelToPage>()
        .register::<MenuPanelPageMessage>()
        .register::<MenuPanelPageRequest>()
        .register::<MenuPanelCloseOutcome>()
        .register::<MenuAlign>()
        .register::<MenuSide>()
        .register::<MenuOpener>()
        .register::<MenuPanelLayout>()
        .register::<MenuPanelCloseReason>()
        .register::<MenuPanelPaint>()
        .register::<MenuPanelProgress>()
        .register::<MenuPanelGlass>()
        .register::<MenuPanelGlassMotion>()
        .register::<MenuPanelGlassPose>()
        .register::<MenuPanelGlassShape>()
        .register::<MenuPanelStep>()
        .register::<MenuPanelRefusal>()
        .register::<PageArea>()
        .register::<PreviewSide>()
        .register::<OutsideWindowStatus>()
        .register::<OutsideLook>()
        .register::<OutsideTile>()
        .register::<OutsideCollection>()
        .register::<PreviewContent>()
        .register::<PreviewOpenRequest>()
        .register::<OutsideRefusal>()
        .register::<PreviewStep>()
        .register::<PreviewStepRequest>()
        .register::<PreviewPhase>()
        .register::<PreviewDropReason>()
        .register::<PreviewEvent>()
        .register::<PreviewReport>()
        .register::<OutsideCloseReason>()
        .register::<OutsidePageMessage>()
        .register::<OutsidePageReport>()
        .register::<OutsideSourceMessage>()
        .register::<ElementStack>()
        .register::<ElementDragDrawer>();

    let output = Typescript::default()
        .bigint(BigIntExportBehavior::Number)
        .export(&types)
        .context("failed to render TypeScript IPC bindings")?;
    let output = output
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n");
    let output = format!("{}\n", output.trim_end());
    let output_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/types/generated.ts");

    if check_only {
        let current = std::fs::read_to_string(&output_path)
            .with_context(|| format!("failed to read {}", output_path.display()))?;
        if current != output {
            bail!(
                "generated IPC bindings are stale; run `cargo run -p mine --bin export-bindings --features tooling`"
            );
        }
        return Ok(());
    }

    std::fs::write(&output_path, output)
        .with_context(|| format!("failed to write {}", output_path.display()))?;
    Ok(())
}
