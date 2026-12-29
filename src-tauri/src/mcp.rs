// MCP adapter: `mine mcp` serves the CLI's subcommands as MCP tools over
// stdio (JSON-RPC 2.0, newline-delimited). Every tool call is translated to
// an argv vector and dispatched through `cli::run`, so behaviour, guards and
// output are identical to the CLI by construction — the adapter owns no
// domain logic of its own.
//
// Contract: SPEC_AI_ACCESS.md (этап 2).

use serde_json::{json, Value};

use crate::cli::{run, CliEnv};

const PROTOCOL_VERSION: &str = "2025-06-18";
const SERVER_NAME: &str = "mine";

/// Serve MCP over the process's stdin/stdout. Runs until stdin closes.
pub fn serve(env: &CliEnv) {
    use std::io::{BufRead, Write};
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(response) = handle_message(env, &line) {
            // Newline-delimited framing: one JSON-RPC message per line.
            let _ = writeln!(stdout, "{response}");
            let _ = stdout.flush();
        }
    }
}

/// Handle one JSON-RPC message; `None` for notifications (no response).
pub fn handle_message(env: &CliEnv, raw: &str) -> Option<String> {
    let message: Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(_) => {
            return Some(
                error_response(Value::Null, -32700, "parse error").to_string(),
            )
        }
    };
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    // A message without an id is a notification: process nothing, answer nothing.
    let id = id?;

    let result = match method {
        "initialize" => initialize_result(env),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tool_definitions() }),
        "tools/call" => {
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let arguments = params.get("arguments").cloned().unwrap_or(json!({}));
            match call_tool(env, name, &arguments) {
                Ok(result) => result,
                Err(message) => {
                    return Some(error_response(id, -32602, &message).to_string())
                }
            }
        }
        _ => return Some(error_response(id, -32601, "method not found").to_string()),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string())
}

/// The server names its build (`0.1.0+<build>`), not the package version
/// alone, which never changed (SPEC_DEEP_AUDIT.md, Е2.22); a server of
/// another build than the Mine app says so in its instructions.
fn initialize_result(env: &CliEnv) -> Value {
    let build = crate::runtime_protocol::BuildIdentity::this_build();
    let mut result = json!({
        "protocolVersion": PROTOCOL_VERSION,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": SERVER_NAME, "version": build.label() },
    });
    if let Some(warning) = env.build_warning() {
        result["instructions"] = Value::String(warning);
    }
    result
}

fn error_response(id: Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

// ─── Tools ──────────────────────────────────────────────────────────────────

struct ToolSpec {
    name: &'static str,
    description: &'static str,
    schema: fn() -> Value,
}

fn prop(name: &str, ty: &str, description: &str) -> (String, Value) {
    (name.to_string(), json!({ "type": ty, "description": description }))
}

fn schema(required: &[&str], props: Vec<(String, Value)>) -> Value {
    let mut map = serde_json::Map::new();
    for (name, value) in props {
        map.insert(name, value);
    }
    json!({ "type": "object", "properties": map, "required": required })
}

fn space_prop() -> (String, Value) {
    prop(
        "space",
        "string",
        "Absolute path of the space; defaults to the app's current space when this server first needed one",
    )
}

fn slug_prop() -> (String, Value) {
    prop("slug", "string", "Space-relative element slug, e.g. Elements/sunset")
}

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "spaces",
        description: "List known spaces; the active one is marked",
        schema: || schema(&[], vec![]),
    },
    ToolSpec {
        name: "search",
        description: "Hybrid search over elements (lexical when the embedding model is absent). \
Each result is named by its file name (`name`); `title` is the note's H1 or legacy title, null without one",
        schema: || schema(&["query"], vec![
            prop("query", "string", "Search query"),
            prop("limit", "integer", "Max results"),
            prop("offset", "integer", "Results offset"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "collections",
        description: "List collections with element counts",
        schema: || schema(&[], vec![space_prop()]),
    },
    ToolSpec {
        name: "elements",
        description: "List elements of one collection",
        schema: || schema(&["collection"], vec![
            prop("collection", "string", "Collection name"),
            prop("limit", "integer", "Max results"),
            prop("offset", "integer", "Results offset"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "element",
        description: "Read one element's metadata",
        schema: || schema(&["slug"], vec![slug_prop(), space_prop()]),
    },
    ToolSpec {
        name: "element_body",
        description: "Read one element's markdown body",
        schema: || schema(&["slug"], vec![slug_prop(), space_prop()]),
    },
    ToolSpec {
        name: "element_set",
        description: "Set one known front-matter field (title|description|url|author|source)",
        schema: || schema(&["slug", "field", "value"], vec![
            slug_prop(),
            prop("field", "string", "Field name"),
            prop("value", "string", "New value"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "element_unset",
        description: "Remove one known front-matter field",
        schema: || schema(&["slug", "field"], vec![
            slug_prop(),
            prop("field", "string", "Field name"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "element_set_body",
        description: "Replace an element's body; media embeds are guarded unless allow_media_changes",
        schema: || schema(&["slug", "body"], vec![
            slug_prop(),
            prop("body", "string", "New markdown body"),
            prop("allow_media_changes", "boolean", "Permit changing the set of media embeds"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "element_create",
        description: "Create an element from title/url/body/media file",
        schema: || schema(&[], vec![
            prop("title", "string", "Element title"),
            prop("url", "string", "Source URL"),
            prop("collection", "string", "Existing collection to connect the element to; refused when it has no page"),
            prop("file", "string", "Absolute path of a media file to copy in"),
            prop("body", "string", "Markdown body"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "element_rename",
        description: "Rename an element; references and index follow. A collection page renames its collection, membership included",
        schema: || schema(&["slug", "new_name"], vec![
            slug_prop(),
            prop("new_name", "string", "New element name (no folder, no extension)"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "element_delete",
        description: "Delete an element (files go to the OS trash; text backed up for restore)",
        schema: || schema(&["slug"], vec![
            slug_prop(),
            prop("delete_unused_media", "boolean", "Also trash unused media files"),
            prop("dry_run", "boolean", "Report the plan without deleting"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "merge",
        description: "Merge two or more elements into a new one (sources removed)",
        schema: || schema(&["slugs"], vec![
            ("slugs".to_string(), json!({
                "type": "array", "items": { "type": "string" },
                "description": "Element slugs in merge order, first defines the base",
            })),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "connect",
        description: "Add an element to an existing collection; refused when the collection has no page (collection_create makes one)",
        schema: || schema(&["slug", "collection"], vec![
            slug_prop(),
            prop("collection", "string", "Collection name"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "disconnect",
        description: "Remove an element from a collection",
        schema: || schema(&["slug", "collection"], vec![
            slug_prop(),
            prop("collection", "string", "Collection name"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "collection_create",
        description: "Create a collection",
        schema: || schema(&["name"], vec![
            prop("name", "string", "Collection name"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "collection_rename",
        description: "Rename a collection; its page, the membership in elements and the links to it in text and Mine Related Notes follow",
        schema: || schema(&["old", "new"], vec![
            prop("old", "string", "Current name"),
            prop("new", "string", "New name"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "collection_delete",
        description: "Delete a collection: its page goes to the Trash and its link comes off every element (elements keep their files); kept_links names elements that could not be changed",
        schema: || schema(&["name"], vec![
            prop("name", "string", "Collection name"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "clip",
        description: "Save a page of the person's open browser to Mine through the Mine clipper, with their logins and as they see it: \
the page in front, or the one at url. dry_run saves nothing and returns what would be saved, a screenshot as an image.",
        schema: || schema(&[], vec![
            prop("url", "string", "Address of the page to open; the page in front of the person without it"),
            ("type".to_string(), json!({
                "type": "string", "enum": ["content", "screenshot", "link"],
                "description": "What to save; the clipper's own choice for the page without it",
            })),
            prop("dry_run", "boolean", "Save nothing and return what would be saved"),
            prop("area", "string", "Part of the screenshot as x,y,width,height in points of the visible page, at least 20 by 20"),
            prop("select", "string", "Text of the page to select and save; it must be on the page once"),
            prop("image", "string", "Address of a picture of the page to save instead of the page"),
            ("collections".to_string(), json!({
                "type": "array", "items": { "type": "string" },
                "description": "Existing collections to connect the element to; refused when one has no page",
            })),
            prop("browser", "string", "Browser name or profile number, when several allow agents to save"),
            space_prop(),
        ]),
    },
    ToolSpec {
        name: "restore",
        description: "Swap an element with its CLI backup (one level of undo)",
        schema: || schema(&["slug"], vec![slug_prop(), space_prop()]),
    },
];

fn tool_definitions() -> Vec<Value> {
    TOOLS
        .iter()
        .map(|tool| {
            json!({
                "name": tool.name,
                "description": tool.description,
                "inputSchema": (tool.schema)(),
            })
        })
        .collect()
}

// ─── Dispatch ───────────────────────────────────────────────────────────────

fn required_str(arguments: &Value, key: &str) -> Result<String, String> {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("missing required argument: {key}"))
}

fn push_opt_str(argv: &mut Vec<String>, arguments: &Value, key: &str, flag: &str) {
    if let Some(value) = arguments.get(key).and_then(Value::as_str) {
        argv.push(flag.to_string());
        argv.push(value.to_string());
    }
}

fn push_opt_int(argv: &mut Vec<String>, arguments: &Value, key: &str, flag: &str) {
    if let Some(value) = arguments.get(key).and_then(Value::as_i64) {
        argv.push(flag.to_string());
        argv.push(value.to_string());
    }
}

fn flag_on(arguments: &Value, key: &str) -> bool {
    arguments.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Write a body argument to a temp file so it can travel through `--from`.
/// The CLI reads bodies from files/stdin; MCP arguments arrive as strings.
fn body_to_temp_file(body: &str) -> Result<tempfile::NamedTempFile, String> {
    use std::io::Write;
    let mut file = tempfile::NamedTempFile::new().map_err(|e| format!("temp file: {e}"))?;
    file.write_all(body.as_bytes()).map_err(|e| format!("temp file: {e}"))?;
    Ok(file)
}

/// Build the argv for one tool call. Returns the argv plus a temp file that
/// must stay alive until the CLI has run (bodies travel through `--from`).
fn tool_argv(
    name: &str,
    arguments: &Value,
) -> Result<(Vec<String>, Option<tempfile::NamedTempFile>), String> {
    let mut argv: Vec<String> = Vec::new();
    let mut temp: Option<tempfile::NamedTempFile> = None;
    match name {
        "spaces" => argv.push("spaces".into()),
        "search" => {
            argv.push("search".into());
            argv.push(required_str(arguments, "query")?);
            push_opt_int(&mut argv, arguments, "limit", "--limit");
            push_opt_int(&mut argv, arguments, "offset", "--offset");
        }
        "collections" => argv.push("collections".into()),
        "elements" => {
            argv.push("elements".into());
            argv.push("--collection".into());
            argv.push(required_str(arguments, "collection")?);
            push_opt_int(&mut argv, arguments, "limit", "--limit");
            push_opt_int(&mut argv, arguments, "offset", "--offset");
        }
        "element" => {
            argv.push("element".into());
            argv.push(required_str(arguments, "slug")?);
        }
        "element_body" => {
            argv.extend(["element".into(), "body".into()]);
            argv.push(required_str(arguments, "slug")?);
        }
        "element_set" => {
            argv.extend(["element".into(), "set".into()]);
            argv.push(required_str(arguments, "slug")?);
            argv.push(required_str(arguments, "field")?);
            argv.push(required_str(arguments, "value")?);
        }
        "element_unset" => {
            argv.extend(["element".into(), "unset".into()]);
            argv.push(required_str(arguments, "slug")?);
            argv.push(required_str(arguments, "field")?);
        }
        "element_set_body" => {
            argv.extend(["element".into(), "set-body".into()]);
            argv.push(required_str(arguments, "slug")?);
            let file = body_to_temp_file(&required_str(arguments, "body")?)?;
            argv.push("--from".into());
            argv.push(file.path().display().to_string());
            temp = Some(file);
            if flag_on(arguments, "allow_media_changes") {
                argv.push("--allow-media-changes".into());
            }
        }
        "element_create" => {
            argv.extend(["element".into(), "create".into()]);
            push_opt_str(&mut argv, arguments, "title", "--title");
            push_opt_str(&mut argv, arguments, "url", "--url");
            push_opt_str(&mut argv, arguments, "collection", "--collection");
            push_opt_str(&mut argv, arguments, "file", "--file");
            if let Some(body) = arguments.get("body").and_then(Value::as_str) {
                let file = body_to_temp_file(body)?;
                argv.push("--from".into());
                argv.push(file.path().display().to_string());
                temp = Some(file);
            }
        }
        "element_rename" => {
            argv.extend(["element".into(), "rename".into()]);
            argv.push(required_str(arguments, "slug")?);
            argv.push(required_str(arguments, "new_name")?);
        }
        "element_delete" => {
            argv.extend(["element".into(), "delete".into()]);
            argv.push(required_str(arguments, "slug")?);
            if flag_on(arguments, "delete_unused_media") {
                argv.push("--delete-unused-media".into());
            }
            if flag_on(arguments, "dry_run") {
                argv.push("--dry-run".into());
            }
        }
        "merge" => {
            argv.push("merge".into());
            let slugs = arguments
                .get("slugs")
                .and_then(Value::as_array)
                .ok_or_else(|| "missing required argument: slugs".to_string())?;
            for slug in slugs {
                argv.push(
                    slug.as_str()
                        .ok_or_else(|| "slugs must be strings".to_string())?
                        .to_string(),
                );
            }
        }
        "connect" | "disconnect" => {
            argv.push(name.into());
            argv.push(required_str(arguments, "slug")?);
            argv.push(required_str(arguments, "collection")?);
        }
        "collection_create" => {
            argv.extend(["collection".into(), "create".into()]);
            argv.push(required_str(arguments, "name")?);
        }
        "collection_rename" => {
            argv.extend(["collection".into(), "rename".into()]);
            argv.push(required_str(arguments, "old")?);
            argv.push(required_str(arguments, "new")?);
        }
        "collection_delete" => {
            argv.extend(["collection".into(), "delete".into()]);
            argv.push(required_str(arguments, "name")?);
        }
        "clip" => {
            argv.push("clip".into());
            argv.extend(arguments.get("url").and_then(Value::as_str).map(str::to_string));
            for (key, flag) in [("type", "--type"), ("area", "--area"), ("select", "--select"), ("image", "--image"), ("browser", "--browser")] {
                push_opt_str(&mut argv, arguments, key, flag);
            }
            for collection in arguments.get("collections").and_then(Value::as_array).into_iter().flatten() {
                argv.push("--collection".into());
                argv.push(collection.as_str().ok_or_else(|| "collections must be strings".to_string())?.to_string());
            }
            if flag_on(arguments, "dry_run") {
                argv.push("--dry-run".into());
            }
        }
        "restore" => {
            argv.push("restore".into());
            argv.push(required_str(arguments, "slug")?);
        }
        other => return Err(format!("unknown tool: {other}")),
    }
    if let Some(space) = arguments.get("space").and_then(Value::as_str) {
        argv.push("--space".into());
        argv.push(space.to_string());
    }
    argv.push("--json".into());
    Ok((argv, temp))
}

/// A call that names no space acts on the space pinned for this process:
/// clicking another tab in Mine never moves an agent's next call to another
/// space (SPEC_TABS.md, В75).
fn with_pinned_space(env: &CliEnv, arguments: &Value) -> Value {
    if arguments.get("space").and_then(Value::as_str).is_some() {
        return arguments.clone();
    }
    let mut pinned = arguments.clone();
    if let (Some(space), Some(object)) = (env.default_space(), pinned.as_object_mut()) {
        object.insert("space".into(), Value::String(space));
    }
    pinned
}

/// The screenshot a preview of `clip` names, as an image: a client of MCP may
/// have no way to the file.
fn screenshot_of(answer: &str) -> Option<Value> {
    use base64::Engine;
    let answer: Value = serde_json::from_str(answer).ok()?;
    let path = std::path::Path::new(answer["screenshot"].as_str()?);
    let kind = path.extension()?.to_str()?;
    let data = base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).ok()?);
    Some(json!({ "type": "image", "data": data, "mimeType": format!("image/{kind}") }))
}

fn call_tool(env: &CliEnv, name: &str, arguments: &Value) -> Result<Value, String> {
    let arguments = with_pinned_space(env, arguments);
    let (argv, _temp) = tool_argv(name, &arguments)?;
    let output = run(env, &argv);
    // Tool-level failures travel inside the result as isError, per MCP; only
    // malformed calls become JSON-RPC errors (handled by the caller).
    if output.code == 0 {
        let mut content = vec![json!({ "type": "text", "text": output.stdout.trim_end() })];
        if name == "clip" {
            content.extend(screenshot_of(&output.stdout));
        }
        // A server of another build than the app says so beside each
        // answer: the agent may otherwise trust an outdated reading (Е2.22).
        if let Some(warning) = env.build_warning() {
            content.push(json!({ "type": "text", "text": warning }));
        }
        Ok(json!({
            "content": content,
            "isError": false,
        }))
    } else {
        Ok(json!({
            "content": [{ "type": "text", "text": output.stderr.trim_end() }],
            "isError": true,
        }))
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::tests::{args, fixture};

    #[test]
    fn a_call_without_a_space_keeps_the_space_pinned_first() {
        // SPEC_TABS.md, В75: switching tabs in Mine never moves an agent.
        let env = CliEnv::in_dir(std::path::PathBuf::from("/nonexistent"));
        env.pinned_space.set(Some("/spaces/First".into())).unwrap();
        let pinned = with_pinned_space(&env, &json!({ "slug": "Note" }));
        assert_eq!(pinned["space"], "/spaces/First");
        let named = with_pinned_space(&env, &json!({ "slug": "Note", "space": "/spaces/Other" }));
        assert_eq!(named["space"], "/spaces/Other");
    }

    fn request(env: &CliEnv, method: &str, params: Value) -> Value {
        let raw = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let response = handle_message(env, &raw.to_string()).expect("a response");
        serde_json::from_str(&response).unwrap()
    }

    fn call(env: &CliEnv, name: &str, arguments: Value) -> Value {
        let response = request(env, "tools/call", json!({ "name": name, "arguments": arguments }));
        response["result"].clone()
    }

    fn text_of(result: &Value) -> String {
        result["content"][0]["text"].as_str().unwrap().to_string()
    }

    /// Е2.22: the server names its build, and says when the app is another one.
    #[test]
    fn the_server_names_its_build_and_an_other_app_build() {
        let (_dir, env, _root) = fixture();
        let build = crate::runtime_protocol::BuildIdentity::this_build();
        let response = request(&env, "initialize", json!({}));
        assert_eq!(response["result"]["serverInfo"]["version"], build.label());
        assert!(response["result"].get("instructions").is_none());
        std::fs::write(
            env.app_data_dir.join(crate::runtime_protocol::APP_BUILD_FILE),
            r#"{"version":"0.1.0","build_id":"0123456789abcdef","commit":"other"}"#,
        )
        .unwrap();
        let response = request(&env, "initialize", json!({}));
        assert!(response["result"]["instructions"].as_str().unwrap().starts_with("warning:"));
        let result = call(&env, "collections", json!({}));
        assert_eq!(result["isError"], false);
        assert!(result["content"][1]["text"].as_str().unwrap().starts_with("warning:"));
    }

    /// SPEC_DEEP_AUDIT.md, Е2.25: a server and an app of one source, built
    /// with other features and so of other build ids, say nothing.
    #[test]
    fn a_server_and_an_app_of_one_source_say_nothing() {
        let (_dir, env, _root) = fixture();
        std::fs::write(
            env.app_data_dir.join(crate::runtime_protocol::APP_BUILD_FILE),
            format!(
                r#"{{"version":"0.1.0","build_id":"231de455861f0000","commit":"{}","source_id":"{}"}}"#,
                env!("MINE_BUILD_COMMIT"),
                option_env!("MINE_SOURCE_ID").unwrap_or("none")
            ),
        )
        .unwrap();

        let response = request(&env, "initialize", json!({}));

        assert!(response["result"].get("instructions").is_none(), "{response}");
        let result = call(&env, "collections", json!({}));
        assert_eq!(result["content"].as_array().unwrap().len(), 1, "{result}");
    }

    /// The names of the nine tools before 26.11.2026, named once, for the
    /// test that proves them gone (SPEC_ELEMENT_NAMING.md, ЭН8.3).
    const FORMER_TOOLS: [&str; 9] = ["cards", "card", "card_body", "card_set", "card_unset", "card_set_body", "card_create", "card_rename", "card_delete"];

    /// SPEC_ELEMENT_NAMING.md, ЭН-Т26 (ЭН8.1): exactly the 20 tools, the
    /// nine of an element by the name `element`.
    #[test]
    fn initialize_and_list_all_tools() {
        let (_dir, env, _root) = fixture();
        let response = request(&env, "initialize", json!({}));
        assert_eq!(response["result"]["serverInfo"]["name"], "mine");

        let response = request(&env, "tools/list", json!({}));
        let tools = response["result"]["tools"].as_array().unwrap();
        let mut names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        names.sort_unstable();
        let mut expected = vec![
            "spaces", "search", "collections", "elements", "element", "element_body",
            "element_set", "element_unset", "element_set_body", "element_create",
            "element_rename", "element_delete", "merge", "connect", "disconnect",
            "collection_create", "collection_rename", "collection_delete",
            "restore", "clip",
        ];
        expected.sort_unstable();
        assert_eq!(names, expected, "exactly the documented tools");
        for tool in tools {
            assert!(tool["inputSchema"]["type"] == "object", "schema present for {}", tool["name"]);
        }
    }

    /// SPEC_ELEMENT_NAMING.md, ЭН-Т26 (ЭН8.3): a former tool name is no
    /// synonym; a call by it is a malformed call, JSON-RPC -32602.
    #[test]
    fn a_former_tool_name_is_an_unknown_tool() {
        let (_dir, env, _root) = fixture();
        for name in FORMER_TOOLS {
            let response = request(&env, "tools/call", json!({
                "name": name, "arguments": { "slug": "Elements/sunset", "collection": "Nature" },
            }));
            assert_eq!(response["error"]["code"], -32602, "{name}: {response}");
            assert_eq!(response["error"]["message"], format!("unknown tool: {name}"));
        }
    }

    #[test]
    fn notifications_get_no_response_and_unknown_methods_error() {
        let (_dir, env, _root) = fixture();
        let notification = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert!(handle_message(&env, &notification.to_string()).is_none());

        let response = request(&env, "no/such", json!({}));
        assert_eq!(response["error"]["code"], -32601);

        let garbage = handle_message(&env, "{not json").unwrap();
        let parsed: Value = serde_json::from_str(&garbage).unwrap();
        assert_eq!(parsed["error"]["code"], -32700);
    }

    #[test]
    fn read_tools_return_the_cli_json() {
        let (_dir, env, _root) = fixture();
        let result = call(&env, "element", json!({ "slug": "Elements/sunset" }));
        assert_eq!(result["isError"], false);
        let payload: Value = serde_json::from_str(&text_of(&result)).unwrap();
        assert_eq!(payload["contract"], 2);
        assert_eq!(payload["slug"], "Elements/sunset");
    }

    #[test]
    fn search_names_a_result_by_its_file_name() {
        let (_dir, env, _root) = fixture();
        let result = call(&env, "element_set_body", json!({
            "slug": "Elements/plain", "body": "# Typography notes\n\nNotes about typography.\n",
        }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));

        let result = call(&env, "search", json!({ "query": "typography" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        let payload: Value = serde_json::from_str(&text_of(&result)).unwrap();
        let first = &payload["results"][0];
        assert_eq!(first["slug"], "Elements/plain");
        assert_eq!(first["name"], "plain");
        assert_eq!(first["title"], "Typography notes");
    }

    #[test]
    fn mutation_tools_mirror_the_cli() {
        let (_dir, env, root) = fixture();
        let result = call(&env, "element_set", json!({
            "slug": "Elements/plain", "field": "title", "value": "Via MCP",
        }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        let content = std::fs::read_to_string(root.join("Elements/plain.md")).unwrap();
        assert!(content.contains("title: Via MCP"));

        let result = call(&env, "element_set_body", json!({
            "slug": "Elements/plain", "body": "Тело через MCP.\n",
        }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        let content = std::fs::read_to_string(root.join("Elements/plain.md")).unwrap();
        assert!(content.contains("Тело через MCP."));

        let result = call(&env, "element_create", json!({ "title": "MCP Element", "body": "Раз.\n" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        assert!(root.join("MCP Element.md").exists());

        let result = call(&env, "collection_create", json!({ "name": "MCP Shelf" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        let result = call(&env, "connect", json!({ "slug": "MCP Element", "collection": "MCP Shelf" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        assert!(std::fs::read_to_string(root.join("MCP Element.md")).unwrap().contains("[[MCP Shelf]]"));
    }

    /// К7 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): `connect` to a name without a
    /// page is a tool failure with the CLI's words, and the element stays as it
    /// was.
    #[test]
    fn connect_to_a_name_without_a_page_is_a_tool_failure() {
        let (_dir, env, root) = fixture();
        let before = std::fs::read(root.join("Elements/plain.md")).unwrap();

        let result = call(&env, "connect", json!({ "slug": "Elements/plain", "collection": "Pageless" }));

        assert_eq!(result["isError"], true);
        assert!(
            text_of(&result).contains("no collection \"Pageless\": its page does not exist"),
            "{}",
            text_of(&result)
        );
        assert_eq!(std::fs::read(root.join("Elements/plain.md")).unwrap(), before);

        let result = call(&env, "element_create", json!({ "title": "Nowhere", "collection": "Pageless" }));
        assert_eq!(result["isError"], true);
        assert!(!root.join("Nowhere.md").exists());
    }

    #[test]
    fn tool_failures_come_back_as_is_error_not_rpc_errors() {
        let (_dir, env, _root) = fixture();
        let result = call(&env, "element", json!({ "slug": "Elements/ghost" }));
        assert_eq!(result["isError"], true);
        assert!(!text_of(&result).is_empty());

        // A malformed call (missing argument) is a JSON-RPC error instead.
        let response = request(&env, "tools/call", json!({
            "name": "element_set", "arguments": { "slug": "Elements/plain" },
        }));
        assert_eq!(response["error"]["code"], -32602);

        let response = request(&env, "tools/call", json!({ "name": "nope", "arguments": {} }));
        assert_eq!(response["error"]["code"], -32602);
    }

    #[test]
    fn read_only_check_still_holds_under_mcp() {
        let (_dir, env, _root) = fixture();
        // args() is imported for parity with cli tests; silence unused warning.
        let _ = args(&[]);
        let vault = crate::cli::resolve_space(&env, None).map_err(|e| e.message).unwrap();
        use sha2::{Digest, Sha256};
        let before = Sha256::digest(std::fs::read(vault.index_db_path()).unwrap());
        let result = call(&env, "search", json!({ "query": "sunset" }));
        assert_eq!(result["isError"], false);
        let after = Sha256::digest(std::fs::read(vault.index_db_path()).unwrap());
        assert_eq!(before, after, "reads must not touch the index");
    }

    /// SPEC_DEEP_AUDIT.md, Е1.1 and Е1.2 (Н1) through the MCP: a CRLF note
    /// keeps its properties under a new body, and a field set over an element
    /// scalar reads back as the value written, line breaks included.
    #[test]
    fn field_and_body_tools_keep_the_note_as_the_app_reads_it() {
        use crate::cli::source_fidelity_tests::{parsed, read, write, MULTILINE};
        let (_dir, env, root) = fixture();
        write(&root, "Elements/crlf", "---\r\nsaved_at: 2026-01-03T00:00:00Z\r\nauthor: Ann\r\n---\r\nOld\r\n");
        write(&root, "Elements/multi", MULTILINE);

        let result = call(&env, "element_set_body", json!({ "slug": "Elements/crlf", "body": "New\n" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        assert_eq!(
            read(&root, "Elements/crlf"),
            "---\r\nsaved_at: 2026-01-03T00:00:00Z\r\nauthor: Ann\r\n---\r\nNew\n"
        );

        let value = "One\nTwo";
        let result = call(&env, "element_set", json!({
            "slug": "Elements/multi", "field": "description", "value": value,
        }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        let note = parsed(&root, "Elements/multi");
        assert_eq!(note.element.frontmatter.description.as_deref(), Some(value));
        assert_eq!(note.element.frontmatter.author.as_deref(), Some("Ann"));
        assert!(!read(&root, "Elements/multi").contains("First line"));
    }

    /// SPEC_DEEP_AUDIT.md, Е1.3 and Е1.5 (Н2) through the MCP: deleting a
    /// collection takes its links off the elements; renaming its page renames it.
    #[test]
    fn collection_tools_keep_membership_whole() {
        use crate::cli::source_fidelity_tests::parsed;
        let (_dir, env, root) = fixture();

        let result = call(&env, "element_rename", json!({ "slug": "Collections/Nature", "new_name": "Wild" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        assert_eq!(parsed(&root, "Elements/sunset").element.frontmatter.tags, vec!["Wild"]);

        let result = call(&env, "collection_delete", json!({ "name": "Wild" }));
        assert_eq!(result["isError"], false, "{}", text_of(&result));
        assert!(!root.join("Collections/Wild.md").exists());
        assert!(parsed(&root, "Elements/sunset").element.frontmatter.tags.is_empty());
        assert!(!std::fs::read_to_string(root.join("Elements/sunset.md")).unwrap().contains("Wild"));
    }
}
