import Foundation
import Combine

extension FfiLightBlock: @retroactive Identifiable {}

struct Channel: Identifiable {
    let id: String          // tag (or "__all__")
    let label: String
    let count: Int
    let thumbSlugs: [String]
}

/// The space's order of collections, `.mine/collection-order.json`, which the
/// iOS app only reads (SPEC_COLLECTION_ORDER.md, КП3, КП15).
enum CollectionOrderFile {
    static let folder = ".mine"
    static let name = "collection-order.json"

    /// Whether the core may read the file: true when its content is on this
    /// device or there is no file. A file whose content is in iCloud is asked
    /// for, and until it arrives the list follows the order without the file
    /// (КП3); its arrival rescans through the metadata query.
    static func contentIsHere(inVault vaultPath: String) -> Bool {
        let folderURL = URL(fileURLWithPath: vaultPath).appendingPathComponent(folder)
        let url = folderURL.appendingPathComponent(name)
        let manager = FileManager.default
        // An evicted item is a hidden `.<name>.icloud` placeholder beside it.
        var inCloud = manager.fileExists(atPath: folderURL.appendingPathComponent(".\(name).icloud").path)
        if !inCloud, manager.fileExists(atPath: url.path),
           let values = try? url.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]),
           values.isUbiquitousItem == true {
            inCloud = values.ubiquitousItemDownloadingStatus == .notDownloaded
        }
        guard inCloud else { return true }
        do {
            try manager.startDownloadingUbiquitousItem(at: url)
        } catch {
            NSLog("[Mine] could not ask iCloud for the collection order: %@", error.localizedDescription)
        }
        return false
    }
}

/// Bridge between SwiftUI and Rust core via UniFFI.
@MainActor
class VaultViewModel: ObservableObject {
    @Published var blocks: [FfiLightBlock] = []
    /// The collection pages in the order of collections, with card counts
    /// (SPEC_COLLECTION_ORDER.md, КП16).
    @Published var collections: [FfiCollectionCount] = []
    @Published var isLoading = false
    @Published var error: String?
    @Published var blockCount: UInt32 = 0
    @Published var vaultPathString: String = ""

    private var vault: ArenaVault?
    private var metadataQuery: NSMetadataQuery?
    private var queryObservers: [Any] = []

    var channels: [Channel] {
        // "Everything" first
        let allThumbs = blocks.map { $0.slug }
        var result = [Channel(id: "__all__", label: "Everything", count: blocks.count, thumbSlugs: Array(allThumbs))]

        // The collections as the core lists them: pages only, in the order
        // of collections (SPEC_COLLECTION_ORDER.md, КП4).
        for collection in collections {
            result.append(Channel(
                id: collection.tag,
                label: titleFromTag(collection.tag),
                count: Int(collection.blockCount),
                thumbSlugs: blocksForChannel(collection.tag).map { $0.slug }
            ))
        }
        return result
    }

    func blocksForChannel(_ channelId: String?) -> [FfiLightBlock] {
        guard let tag = channelId, tag != "__all__" else { return blocks }
        return blocks.filter { $0.tags.contains(tag) }
    }

    var currentVault: ArenaVault? {
        vault
    }

    private func titleFromTag(_ tag: String) -> String {
        tag.split(separator: "-")
            .map { word in
                let s = String(word)
                return s.prefix(1).uppercased() + s.dropFirst()
            }
            .joined(separator: " ")
    }

    func switchVault(url: URL) {
        BookmarkManager.save(url)
        _ = url.startAccessingSecurityScopedResource()
        blocks = []
        collections = []
        openVault(path: url.path)
    }

    func openVault(path: String) {
        isLoading = true
        error = nil

        Task.detached {
            do {
                let vault = try ArenaVault.open(vaultPath: path)
                let indexed = try vault.scanVault()
                let blocks = try vault.listBlocks()
                let collections = try vault.listCollections(
                    readOrderFile: CollectionOrderFile.contentIsHere(inVault: path)
                )
                await MainActor.run { [self] in
                    self.vault = vault
                    self.blocks = blocks
                    self.collections = collections
                    self.blockCount = indexed
                    self.vaultPathString = path
                    self.isLoading = false
                    self.startMonitoring()
                }
            } catch {
                await MainActor.run { [self] in
                    self.error = error.localizedDescription
                    self.isLoading = false
                }
            }
        }
    }

    // MARK: - iCloud Drive monitoring

    private func startMonitoring() {
        stopMonitoring()
        guard !vaultPathString.isEmpty else { return }

        let query = NSMetadataQuery()
        query.searchScopes = [vaultPathString]
        // The notes, and the order file, whose arrival from iCloud changes
        // the order of collections (SPEC_COLLECTION_ORDER.md, КП3).
        query.predicate = NSPredicate(
            format: "%K LIKE '*.md' OR %K == %@",
            NSMetadataItemFSNameKey, NSMetadataItemFSNameKey, CollectionOrderFile.name
        )

        let didUpdate = NotificationCenter.default.addObserver(
            forName: .NSMetadataQueryDidUpdate,
            object: query,
            queue: .main
        ) { [weak self] _ in
            self?.rescanVault()
        }

        let didFinish = NotificationCenter.default.addObserver(
            forName: .NSMetadataQueryDidFinishGathering,
            object: query,
            queue: .main
        ) { [weak self] _ in
            self?.rescanVault()
        }

        queryObservers = [didUpdate, didFinish]
        metadataQuery = query
        query.start()
    }

    private func stopMonitoring() {
        metadataQuery?.stop()
        metadataQuery = nil
        for observer in queryObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        queryObservers = []
    }

    private func rescanVault() {
        guard let vault else { return }
        let path = vaultPathString

        Task.detached {
            let _ = try? vault.scanVault()
            let blocks = try? vault.listBlocks()
            let collections = try? vault.listCollections(
                readOrderFile: CollectionOrderFile.contentIsHere(inVault: path)
            )
            await MainActor.run { [self] in
                if let blocks {
                    self.blocks = blocks
                }
                if let collections {
                    self.collections = collections
                }
            }
        }
    }
}
