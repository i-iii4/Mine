//! The clipper's helper answers its short requests while a Save runs or the
//! folder chooser is open, and a failed folder chooser is told, not taken
//! for a cancel (SPEC_DEEP_AUDIT.md, Н9, Н11, Е4.2, Е4.5).
//!
//! The real helper binary runs with a home of its own and a stand-in
//! `osascript` first on its `PATH`, so nothing of the person's setup is read
//! or written and the real folder chooser never opens. A Save is held at the
//! operation journal by a lock the test takes, as a long download holds it.
//!
//! `MINE_NATIVE_HOST_UNDER_TEST` runs these against another helper binary,
//! one built before the fix among them.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

const SPACE_ID: &str = "0123456789abcdef0123456789abcdef";

struct Helper {
    child: Child,
    stdin: Option<ChildStdin>,
    responses: Receiver<serde_json::Value>,
    _root: tempfile::TempDir,
    root: PathBuf,
}

impl Helper {
    /// Start the helper with `osascript` standing for the folder chooser.
    fn start(osascript: &str) -> Self {
        let root_dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(root_dir.path()).unwrap();
        let host = root.join("native-host");
        let binary = std::env::var_os("MINE_NATIVE_HOST_UNDER_TEST")
            .map_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_native-host")), PathBuf::from);
        std::fs::copy(binary, &host).unwrap();
        let tools = root.join("bin");
        std::fs::create_dir(&tools).unwrap();
        let script = tools.join("osascript");
        std::fs::write(&script, format!("#!/bin/sh\n{osascript}\n")).unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let home = root.join("home");
        std::fs::create_dir(&home).unwrap();
        let mut child = Command::new(&host)
            .env_clear()
            .env("HOME", &home)
            // The stand-in first, and no `/usr/bin`, where the real
            // `osascript` lives.
            .env("PATH", format!("{}:/bin", tools.display()))
            .env("TMPDIR", &root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdout = child.stdout.take().unwrap();
        let (sender, responses) = channel();
        std::thread::spawn(move || loop {
            let mut length = [0u8; 4];
            if stdout.read_exact(&mut length).is_err() {
                break;
            }
            let mut bytes = vec![0u8; u32::from_le_bytes(length) as usize];
            if stdout.read_exact(&mut bytes).is_err() {
                break;
            }
            if sender.send(serde_json::from_slice(&bytes).unwrap()).is_err() {
                break;
            }
        });
        let stdin = child.stdin.take();
        Self { child, stdin, responses, _root: root_dir, root }
    }

    fn app_data(&self) -> PathBuf {
        self.root.join("home/Library/Application Support/com.mine.app")
    }

    /// A space with the collection `Art`, listed as Mine's current space.
    fn space(&self) -> String {
        let space = self.root.join("Space");
        for folder in [".mine", "Elements", "Media", "Collections"] {
            std::fs::create_dir_all(space.join(folder)).unwrap();
        }
        std::fs::write(space.join(".mine/vault-id"), SPACE_ID).unwrap();
        std::fs::write(
            space.join(".mine/layout.json"),
            r#"{"elements":"Elements","media":"Media","collections":"Collections"}"#,
        )
        .unwrap();
        std::fs::write(space.join("Collections/Art.md"), "---\ntype: channel\n---\n").unwrap();
        let path = space.to_string_lossy().into_owned();
        mine_lib::app_config::AppConfig::in_dir(&self.app_data())
            .update(|cfg| mine_lib::space_registry::record_open(cfg, SPACE_ID, &path, 1))
            .unwrap();
        path
    }

    fn send(&mut self, message: serde_json::Value) {
        let bytes = serde_json::to_vec(&message).unwrap();
        let stdin = self.stdin.as_mut().unwrap();
        stdin.write_all(&u32::try_from(bytes.len()).unwrap().to_le_bytes()).unwrap();
        stdin.write_all(&bytes).unwrap();
        stdin.flush().unwrap();
    }

    /// The answer to request `id`, within `within`. Signs of work for other
    /// requests are passed over.
    fn answer(&self, id: i64, within: Duration) -> serde_json::Value {
        let deadline = Instant::now() + within;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let response = self
                .responses
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("request {id} got no answer within {within:?}"));
            if response["_messageId"] == id && response.get("progress").is_none() {
                return response;
            }
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Hold the operation journal of the space, as a Save that downloads holds it.
fn hold_journal(app_data: &Path) -> std::fs::File {
    use std::os::unix::io::AsRawFd;
    let journal = app_data.join("vaults/operations/v1").join(SPACE_ID);
    std::fs::create_dir_all(&journal).unwrap();
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(journal.join(".lock"))
        .unwrap();
    // SAFETY: the descriptor is open for the call.
    assert_eq!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) }, 0);
    lock
}

/// Е4.2, Н9: a Save held at the journal does not hold the other requests:
/// the status, the collections, a new collection and a lookup all answer at
/// once, the lookup saying the space is busy. The Save then ends committed.
#[test]
fn short_requests_answer_while_a_save_runs() {
    let mut helper = Helper::start("exit 1");
    let space = helper.space();
    let held = hold_journal(&helper.app_data());

    helper.send(serde_json::json!({
        "action": "save_element", "_messageId": 1, "_progress": true,
        "vault_path": space, "binding_id": SPACE_ID, "operation_id": "held-save",
        "frontmatter_type": "link", "title": "Held", "url": "https://example.com", "body": "", "tags": [],
    }));
    std::thread::sleep(Duration::from_millis(300));
    let quick = Duration::from_secs(3);
    helper.send(serde_json::json!({ "action": "get_status", "_messageId": 2, "vault_path": space }));
    let status = helper.answer(2, quick);
    assert_eq!(status["folder_state"], "ready", "{status}");
    helper.send(serde_json::json!({ "action": "list_channels", "_messageId": 3, "vault_path": space }));
    let listed = helper.answer(3, quick);
    assert_eq!(listed["channels"][0]["tag"], "Art", "{listed}");
    helper.send(serde_json::json!({
        "action": "create_channel", "_messageId": 4, "vault_path": space, "tag": "Fresh",
    }));
    let created = helper.answer(4, quick);
    assert_eq!(created["ok"], true, "{created}");
    helper.send(serde_json::json!({
        "action": "get_save_operation", "_messageId": 5, "vault_path": space,
        "binding_id": SPACE_ID, "executor_id": "native", "operation_id": "held-save",
    }));
    let looked_up = helper.answer(5, quick);
    assert_eq!(looked_up["outcome"], "unknown", "{looked_up}");
    assert_eq!(looked_up["code"], "operation_busy", "{looked_up}");

    drop(held);
    let saved = helper.answer(1, Duration::from_secs(20));
    assert_eq!(saved["outcome"], "committed", "{saved}");
    assert!(Path::new(&space).join("Elements/Held.md").is_file());
}

/// Е4.2, Н9: the open folder chooser does not hold the other requests.
#[test]
fn the_status_answers_while_the_folder_chooser_is_open() {
    // The chooser stays open until the test closes it. Only `/bin` is on the
    // path: the marker is written by the shell itself.
    let mut helper = Helper::start(
        ": > \"$TMPDIR/chooser-open\"\nwhile [ ! -f \"$TMPDIR/chooser-close\" ]; do /bin/sleep 0.05; done\necho 'execution error: User canceled. (-128)' >&2\nexit 1",
    );
    let space = helper.space();

    helper.send(serde_json::json!({ "action": "pick_vault_folder", "_messageId": 1 }));
    // The chooser is open once its stand-in has started.
    let open_by = Instant::now() + Duration::from_secs(30);
    while !helper.root.join("chooser-open").exists() {
        assert!(Instant::now() < open_by, "the folder chooser never opened");
        std::thread::sleep(Duration::from_millis(5));
    }
    helper.send(serde_json::json!({ "action": "get_status", "_messageId": 2, "vault_path": space }));
    let status = helper.answer(2, Duration::from_secs(30));
    assert_eq!(status["ok"], true, "{status}");

    std::fs::write(helper.root.join("chooser-close"), "").unwrap();
    let picked = helper.answer(1, Duration::from_secs(30));
    assert_eq!(picked["cancelled"], true, "{picked}");
}

/// Е4.5, Е4.4: a folder chooser macOS did not let open is told with its
/// reason, not taken for a cancel, and the helper's journal has the line
/// with its time.
#[test]
fn a_failed_folder_chooser_is_told_and_journaled() {
    let mut helper = Helper::start(
        "echo '0:47: execution error: Not authorized to send Apple events to System Events. (-1743)' >&2\nexit 1",
    );
    helper.send(serde_json::json!({ "action": "pick_vault_folder", "_messageId": 1 }));
    let picked = helper.answer(1, Duration::from_secs(10));
    assert_eq!(picked["ok"], false, "{picked}");
    assert_eq!(picked["code"], "folder_chooser_failed", "{picked}");
    assert_eq!(
        picked["error"],
        "The folder chooser did not open: Not authorized to send Apple events to System Events. (-1743)"
    );
    let journal = std::fs::read_to_string(helper.root.join("home/Library/Logs/com.mine.app/native-host.log"))
        .expect("the helper keeps a journal");
    let line = journal
        .lines()
        .find(|line| line.contains("pick_vault_folder") && line.contains("-1743"))
        .unwrap_or_else(|| panic!("no journal line: {journal}"));
    assert_eq!(&line[10..11], "T", "{line}");
    assert_eq!(&line[19..20], ".", "{line}");
}

/// One route of a file through the real helper (SPEC_CLIPPER.md, «Один путь файла
/// со страницы», Б7, Б9): the status names the route, the plan answers without
/// writing, a file from the browser goes through the upload server into the element,
/// and an upload no Save took is discarded. The addresses are of the documentation
/// range, which the helper's own fetch refuses: no site can be reached.
#[test]
fn a_file_from_the_browser_goes_through_the_upload_server_into_the_element() {
    const ANSWER: Duration = Duration::from_secs(30);
    let mut helper = Helper::start("exit 0");
    let space = helper.space();
    helper.send(serde_json::json!({ "_messageId": 1, "action": "get_status", "vault_path": space }));
    let status = helper.answer(1, ANSWER);
    assert!(status["features"].as_array().unwrap().iter().any(|feature| feature == "browser_files_v1"), "{status}");
    let token = status["upload_token"].as_str().unwrap().to_string();
    let port = status["upload_port"].as_u64().unwrap();

    let picture = "http://192.0.2.1/picture.jpg";
    let body = format!("# A file\n\n![a]({picture})\n");
    helper.send(serde_json::json!({
        "_messageId": 2, "action": "plan_page_files", "document_url": "http://192.0.2.1/page", "body": body,
    }));
    let plan = helper.answer(2, ANSWER);
    assert_eq!(plan["ok"], true, "{plan}");
    assert_eq!((plan["parallel"].as_u64(), plan["per_domain"].as_u64()), (Some(3), Some(2)));
    let planned = &plan["files"][0];
    assert_eq!(planned["url"], picture);
    assert_eq!(planned["reachable"], false, "{plan}");
    assert_eq!(planned["cookies"], true, "{plan}");
    assert_eq!(planned["referer"], "http://192.0.2.1/", "{plan}");

    let upload = |bytes: &[u8]| -> String {
        let address = url::Url::parse_with_params(
            &format!("http://127.0.0.1:{port}/upload"),
            [("filename", "picture.jpg"), ("source", "browser_file"), ("vault_path", space.as_str())],
        )
        .unwrap();
        let response: serde_json::Value = ureq::post(address.as_str())
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Type", "image/jpeg")
            .send_bytes(bytes)
            .unwrap()
            .into_json()
            .unwrap();
        response["upload_id"].as_str().unwrap().to_string()
    };
    let bytes = [&[0xFF, 0xD8, 0xFF, 0xE0][..], b"the file of the browser"].concat();
    let taken = upload(&bytes);
    helper.send(serde_json::json!({
        "_messageId": 3, "action": "save_element", "vault_path": space, "operation_id": "route-of-a-file",
        "frontmatter_type": "article", "url": "http://192.0.2.1/page", "body": body, "tags": [],
        "browser_files": [{ "url": picture, "upload_id": taken, "source": "page" }],
    }));
    let saved = helper.answer(3, ANSWER);
    assert_eq!(saved["outcome"], "committed", "{saved}");
    assert_eq!(saved["remote_media"], serde_json::json!([]), "{saved}");
    let media: Vec<_> = std::fs::read_dir(Path::new(&space).join("Media")).unwrap().flatten().map(|entry| entry.path()).collect();
    assert_eq!(media.len(), 1, "{media:?}");
    assert_eq!(std::fs::read(&media[0]).unwrap(), bytes);

    let unused = upload(&bytes);
    helper.send(serde_json::json!({
        "_messageId": 4, "action": "discard_pending_uploads", "vault_path": space, "upload_ids": [unused, taken],
    }));
    let discarded = helper.answer(4, ANSWER);
    assert_eq!(discarded, serde_json::json!({ "_messageId": 4, "ok": true, "discarded": 1 }));
}

/// SPEC_ELEMENT_NAMING.md, ЭН5.3, ЭН-Т10: the helper takes a Save of protocol
/// 1, from an extension the browser has not reloaded, and the same Save of
/// protocol 2 alike: the same file on disk, and each answer in the names of
/// its own request. The status declares both protocols, and the collection
/// list answers each protocol in its names too.
#[test]
fn protocol_1_and_protocol_2_save_the_same_element() {
    const ANSWER: Duration = Duration::from_secs(30);
    let save = serde_json::json!({
        "action": "save_element", "save_protocol": 2, "_messageId": 2, "binding_id": SPACE_ID,
        "operation_id": "same-element", "frontmatter_type": "link", "title": "Same link",
        "url": "https://example.com/same", "body": "", "tags": ["Art"], "saved_at": "2026-11-26T10:00:00",
        "required_capabilities": ["save_operation_v1", "operation_lookup_v1"],
    });
    let list = serde_json::json!({ "action": "list_channels", "save_protocol": 2, "_messageId": 3 });
    // Protocol 1 is protocol 2 in the old names, without the declaration of 2.
    let earlier = |request: &serde_json::Value| {
        let mut old = request.clone();
        mine_core::legacy_names::save_protocol_2_to_1(&mut old);
        old["save_protocol"] = serde_json::json!(1);
        old
    };
    let mut saved = Vec::new();
    for request in [save.clone(), earlier(&save)] {
        let mut helper = Helper::start("exit 0");
        let space = helper.space();
        helper.send(serde_json::json!({ "action": "get_status", "_messageId": 1, "vault_path": space }));
        let status = helper.answer(1, ANSWER);
        assert_eq!(status["save_protocols"], serde_json::json!([1, 2]), "{status}");
        let mut request = request;
        request["vault_path"] = serde_json::json!(space);
        helper.send(request.clone());
        let answer = helper.answer(2, ANSWER);
        assert_eq!(answer["outcome"], "committed", "{answer}");
        let mut listing = if request["save_protocol"] == 2 { list.clone() } else { earlier(&list) };
        listing["vault_path"] = serde_json::json!(space);
        helper.send(listing);
        let listed = helper.answer(3, ANSWER);
        let file = Path::new(&space).join(format!("{}.md", answer["slug"].as_str().unwrap()));
        saved.push((answer, listed, std::fs::read(&file).unwrap()));
    }
    let [(new_answer, new_list, new_file), (old_answer, old_list, old_file)] = <[_; 2]>::try_from(saved).unwrap();
    assert_eq!(new_file, old_file, "the same element on disk");
    assert_eq!(new_answer["frontmatter_type"], "link", "{new_answer}");
    assert!(new_list["channels"][0].get("element_count").is_some(), "{new_list}");
    let mut old_in_new_names = (old_answer.clone(), old_list.clone());
    assert!(old_answer.get("frontmatter_type").is_none(), "{old_answer}");
    assert!(old_list["channels"][0].get("element_count").is_none(), "{old_list}");
    mine_core::legacy_names::save_protocol_1_to_2(&mut old_in_new_names.0);
    mine_core::legacy_names::save_protocol_1_to_2(&mut old_in_new_names.1);
    assert_eq!(old_in_new_names, (new_answer, new_list));
}

/// The space as an earlier Mine laid it out: the old folder of elements
/// and the layout naming it by the old key (SPEC_ELEMENT_NAMING.md, ЭН7).
fn earlier_space(helper: &Helper) -> (String, mine_lib::domain::vault::VaultLayout) {
    use mine_core::legacy_names::{LEGACY_ELEMENTS_DIR, LEGACY_LAYOUT_ELEMENTS_KEY};
    let space = helper.space();
    let root = Path::new(&space);
    std::fs::rename(root.join("Elements"), root.join(LEGACY_ELEMENTS_DIR)).unwrap();
    std::fs::write(
        root.join(".mine/layout.json"),
        format!(r#"{{"{LEGACY_LAYOUT_ELEMENTS_KEY}":"{LEGACY_ELEMENTS_DIR}","media":"Media","collections":"Collections"}}"#),
    )
    .unwrap();
    let vault = mine_lib::domain::vault::VaultLayout::with_derived_root(
        root.to_path_buf(),
        helper.app_data().join("vaults").join(SPACE_ID),
    );
    (space, vault)
}

fn move_now(
    hold: &mine_lib::storage::element_folder::ElementFolderHold,
    vault: &mine_lib::domain::vault::VaultLayout,
) -> mine_lib::storage::element_folder::MoveOutcome {
    use mine_lib::storage::element_folder::{move_locked, MoveChecks};
    let conn = mine_lib::storage::db::open_or_create(&vault.index_db_path()).unwrap();
    move_locked(hold, vault, &conn, &MoveChecks { unsaved_edits: &|| false }).unwrap()
}

fn save_request(id: i64, space: &str, operation: &str) -> serde_json::Value {
    serde_json::json!({
        "action": "save_element", "_messageId": id, "_progress": true,
        "vault_path": space, "binding_id": SPACE_ID, "operation_id": operation,
        "frontmatter_type": "link", "title": "Held", "url": "https://example.com", "body": "", "tags": [],
    })
}

/// ЭН7.5, ЭН-Т20: a Save of the real helper that comes while the app moves
/// the folder of elements waits for the move and writes into the new folder.
#[test]
fn a_save_during_the_move_waits_and_lands_in_the_new_folder() {
    use mine_core::legacy_names::LEGACY_ELEMENTS_DIR;
    use mine_lib::storage::element_folder::{hold_exclusive, MoveOutcome};
    let mut helper = Helper::start("exit 1");
    let (space, vault) = earlier_space(&helper);
    let hold = hold_exclusive(&vault).unwrap();

    helper.send(save_request(1, &space, "save-during-move"));
    std::thread::sleep(Duration::from_millis(600));
    let root = Path::new(&space);
    assert!(!root.join(format!("{LEGACY_ELEMENTS_DIR}/Held.md")).exists(), "the Save waits for the move");
    assert!(matches!(move_now(&hold, &vault), MoveOutcome::Moved(_)));
    drop(hold);

    let saved = helper.answer(1, Duration::from_secs(20));
    assert_eq!(saved["outcome"], "committed", "{saved}");
    assert!(root.join("Elements/Held.md").is_file(), "{saved}");
    assert!(!root.join(LEGACY_ELEMENTS_DIR).exists());
}

/// ЭН7.5, ЭН-Т20: a Save of the real helper under way holds the move off;
/// the move goes once the Save wrote its note, and the note moves with the
/// folder.
#[test]
fn a_save_under_way_holds_the_move_off() {
    use mine_core::legacy_names::LEGACY_ELEMENTS_DIR;
    use mine_lib::storage::element_folder::{hold_exclusive, MoveOutcome};
    let mut helper = Helper::start("exit 1");
    let (space, vault) = earlier_space(&helper);
    let journal = hold_journal(&helper.app_data());
    helper.send(save_request(1, &space, "save-before-move"));
    // The Save holds the lock of the folder and waits at the journal: the
    // lock can no longer be taken alone.
    let lock_path = vault.derived_root().join(mine_lib::storage::element_folder::LOCK_NAME);
    let held_by = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(probe) = std::fs::OpenOptions::new().read(true).write(true).open(&lock_path) {
            use std::os::unix::io::AsRawFd;
            // SAFETY: the descriptor is open for the call.
            if unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
                break;
            }
        }
        assert!(Instant::now() < held_by, "the Save never held the lock of the folder");
        std::thread::sleep(Duration::from_millis(10));
    }

    let (moved, done) = channel();
    let mover_vault = vault.clone();
    let mover = std::thread::spawn(move || {
        let hold = hold_exclusive(&mover_vault).unwrap();
        let outcome = move_now(&hold, &mover_vault);
        moved.send(()).unwrap();
        outcome
    });
    assert!(done.recv_timeout(Duration::from_millis(600)).is_err(), "the move waits for the Save");
    let root = Path::new(&space);
    assert!(root.join(LEGACY_ELEMENTS_DIR).is_dir());

    drop(journal);
    let saved = helper.answer(1, Duration::from_secs(20));
    assert_eq!(saved["outcome"], "committed", "{saved}");
    done.recv_timeout(Duration::from_secs(20)).unwrap();
    assert!(matches!(mover.join().unwrap(), MoveOutcome::Moved(_)));
    assert!(root.join("Elements/Held.md").is_file());
    assert!(!root.join(LEGACY_ELEMENTS_DIR).exists());
}
