//! `mine clip`: save the page of the person's browser through the clipper
//! (SPEC_AGENT_CLIP.md). The command checks what it can on its own, picks the
//! browser, hands the request to the clipper and words its answer; the page
//! is read and saved by the clipper alone.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::agent_clip::{live_browsers, LinkError, LiveBrowser};
use crate::cli::{open_index, resolve_space, CliEnv, CliError, CONTRACT_VERSION};
use crate::cli_mutations;
use crate::domain::vault::VaultLayout;

/// The smallest side of an area, as of the frame Crop Area draws
/// (extension/content.js).
const SMALLEST_AREA: f64 = 20.0;
/// How long a command that was not begun looks for its browser again: the
/// helper or the extension was replaced, and they connect anew in seconds
/// (SPEC_CLIPPER.md, К4).
const RECONNECT_WITHIN: Duration = Duration::from_secs(20);
const RECONNECT_EVERY: Duration = Duration::from_millis(500);

#[derive(Debug, Default, PartialEq)]
struct ClipFlags {
    url: Option<String>,
    kind: Option<String>,
    space: Option<String>,
    collections: Vec<String>,
    area: Option<[f64; 4]>,
    select: Option<String>,
    image: Option<String>,
    browser: Option<String>,
    dry_run: bool,
    json: bool,
}

fn web_address(text: &str) -> Result<String, CliError> {
    url::Url::parse(text)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .map(String::from)
        .ok_or_else(|| CliError::usage(format!("{text} is not the address of a web page")))
}

fn parse_area(text: &str) -> Result<[f64; 4], CliError> {
    let numbers: Vec<f64> = text
        .split(',')
        .map(|part| part.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .unwrap_or_default();
    match numbers.as_slice() {
        &[x, y, width, height]
            if numbers.iter().all(|number| number.is_finite())
                && x >= 0.0
                && y >= 0.0
                && width >= SMALLEST_AREA
                && height >= SMALLEST_AREA =>
        {
            Ok([x, y, width, height])
        }
        _ => Err(CliError::usage(
            "--area needs x,y,width,height in points of the visible part of the page, at least 20 by 20".into(),
        )),
    }
}

fn parse(args: &[String]) -> Result<ClipFlags, CliError> {
    let mut flags = ClipFlags::default();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let mut value = || {
            args.next()
                .cloned()
                .ok_or_else(|| CliError::usage(format!("{arg} needs a value")))
        };
        match arg.as_str() {
            "--type" => {
                let kind = value()?;
                if !matches!(kind.as_str(), "content" | "screenshot" | "link") {
                    return Err(CliError::usage("--type is content, screenshot or link".into()));
                }
                flags.kind = Some(kind);
            }
            "--space" => flags.space = Some(value()?),
            "--collection" => flags.collections.push(value()?),
            "--area" => flags.area = Some(parse_area(&value()?)?),
            "--select" => flags.select = Some(value()?),
            "--image" => flags.image = Some(web_address(&value()?)?),
            "--browser" => flags.browser = Some(value()?),
            "--dry-run" => flags.dry_run = true,
            "--json" => flags.json = true,
            other if other.starts_with("--") => return Err(CliError::usage(format!("unknown flag {other}"))),
            address if flags.url.is_none() => flags.url = Some(web_address(address)?),
            _ => return Err(CliError::usage("clip takes one address".into())),
        }
    }
    if flags.select.as_deref().is_some_and(|text| text.trim().is_empty()) {
        return Err(CliError::usage("--select needs the text to select".into()));
    }
    if flags.image.is_some() && (flags.kind.is_some() || flags.area.is_some() || flags.select.is_some()) {
        return Err(CliError::usage("--image saves the picture itself; it goes without --type, --area and --select".into()));
    }
    if flags.area.is_some() {
        if flags.kind.as_deref().is_some_and(|kind| kind != "screenshot") {
            return Err(CliError::usage("--area is a part of a screenshot; it goes with --type screenshot".into()));
        }
        flags.kind = Some("screenshot".into());
    }
    Ok(flags)
}

/// What the clipper is asked, in the words of `AgentClipRequest`
/// (extension/lib/agentClip.types.d.ts).
fn request(flags: &ClipFlags, vault: &VaultLayout, collections: &[String]) -> Value {
    json!({
        "url": flags.url,
        "type": flags.kind,
        "space": vault.root(),
        "collections": collections,
        "area": flags.area.map(|[x, y, width, height]| json!({ "x": x, "y": y, "width": width, "height": height })),
        "select": flags.select,
        "image": flags.image,
        "dry_run": flags.dry_run,
    })
}

fn no_browser() -> CliError {
    CliError::browser("no open browser with the Mine clipper answers: open the browser".into())
}

/// The browser `named`, or the only one there is.
fn choose(live: Vec<LiveBrowser>, named: Option<&str>) -> Result<LiveBrowser, CliError> {
    if live.is_empty() {
        return Err(no_browser());
    }
    let list = |browsers: &[LiveBrowser]| {
        browsers
            .iter()
            .map(|live| format!("  {}  {}", live.browser.profile, live.browser.name))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let all = list(&live);
    let mut matching: Vec<LiveBrowser> = live
        .into_iter()
        .filter(|live| {
            named.is_none_or(|named| {
                live.browser.profile == named || live.browser.name.to_lowercase() == named.to_lowercase()
            })
        })
        .collect();
    match (matching.len(), named) {
        (1, _) => Ok(matching.remove(0)),
        (0, Some(named)) => Err(CliError::browser(format!("no open browser {named} answers; these do:\n{all}"))),
        _ => Err(CliError::browser(format!(
            "several browsers answer; name one with --browser, by its number or name:\n{}",
            list(&matching)
        ))),
    }
}

/// Bring the program at `app` before the person, as a click on a link in
/// another program does. macOS lets a program step forward at another's
/// request, not at its own.
fn bring_forward(app: &Path) -> Result<(), String> {
    let output = Command::new("open")
        .arg("-a")
        .arg(app)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

/// The clipper's answer to `request`. A browser that lost its connection
/// before the save began gets the request again once it is back.
fn ask(env: &CliEnv, named: Option<&str>, request: &Value) -> Result<Value, CliError> {
    let mut live = choose(live_browsers(&env.app_data_dir), named)?;
    let profile = live.browser.profile.clone();
    let until = Instant::now() + RECONNECT_WITHIN;
    loop {
        let app = live.browser.app.clone();
        let mut not_forward = None;
        let answer = live.clip(request, |progress| {
            if let (true, Some(app)) = (progress.activate, app.as_deref()) {
                not_forward = bring_forward(app).err();
            }
        });
        let refused = match answer {
            Ok(answer) if answer["retry"] == true => refusal(&answer),
            Ok(answer) if answer["ok"] == true => return Ok(answer),
            Ok(answer) => {
                let mut refused = refusal(&answer);
                if let Some(reason) = not_forward {
                    refused.message.push_str(&format!("\nthe browser did not come forward: {reason}"));
                }
                return Err(refused);
            }
            Err(LinkError::Closed { saving: true } | LinkError::Silent { saving: true }) => {
                return Err(CliError::browser(
                    "the browser stopped answering while the page was being saved; check in Mine whether the element is there before saving again".into(),
                ))
            }
            Err(LinkError::Silent { saving: false }) => {
                return Err(CliError::browser("the browser did not answer".into()))
            }
            // Gone between the search and the request, or under way.
            Err(error @ (LinkError::Closed { saving: false } | LinkError::Failed(_))) => {
                CliError::browser(error.to_string())
            }
        };
        live = loop {
            if Instant::now() >= until {
                return Err(refused);
            }
            std::thread::sleep(RECONNECT_EVERY);
            let back = live_browsers(&env.app_data_dir)
                .into_iter()
                .find(|live| live.browser.profile == profile);
            if let Some(back) = back {
                break back;
            }
        };
    }
}

fn refusal(answer: &Value) -> CliError {
    CliError {
        code: answer["code"]
            .as_i64()
            .and_then(|code| i32::try_from(code).ok())
            .unwrap_or(crate::cli::EXIT_BROWSER),
        message: answer["error"].as_str().unwrap_or("the browser refused").to_string(),
    }
}

/// Put the screenshot of a preview into a temporary file that stays, and name
/// its path in its place.
fn keep_screenshot(answer: &mut Value) -> Result<(), CliError> {
    use base64::Engine;
    use std::io::Write;
    let Some(address) = answer["screenshot"].as_str() else { return Ok(()) };
    let unreadable = || CliError::browser("the clipper returned a screenshot that cannot be read".into());
    let (kind, data) = address
        .strip_prefix("data:image/")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or_else(unreadable)?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| unreadable())?;
    let written = |error: std::io::Error| CliError::internal(format!("cannot write the screenshot: {error}"));
    let mut file = tempfile::Builder::new()
        .prefix("mine-clip-")
        .suffix(&format!(".{kind}"))
        .tempfile()
        .map_err(written)?;
    file.write_all(&bytes).map_err(written)?;
    let (_, path) = file.keep().map_err(|error| written(error.error))?;
    answer["screenshot"] = json!(path);
    Ok(())
}

/// The answer as lines `name: value`, the messages and the text last.
fn as_text(answer: &Value) -> String {
    let mut out = String::new();
    let mut line = |name: &str, value: &Value| {
        let text = match value {
            Value::Null => return,
            Value::String(text) => text.clone(),
            other => other.to_string(),
        };
        if !text.is_empty() {
            out.push_str(&format!("{name}: {text}\n"));
        }
    };
    for name in ["slug", "type", "title", "url", "author", "space", "screenshot"] {
        line(name, &answer[name]);
    }
    for (name, list) in [("collection", "collections"), ("picture", "pictures"), ("video", "videos"), ("message", "messages")] {
        for value in answer[list].as_array().into_iter().flatten() {
            line(name, value);
        }
    }
    if let Some(text) = answer["text"].as_str().filter(|text| !text.is_empty()) {
        out.push_str(&format!("\n{}\n", text.trim_end()));
    }
    out
}

pub(crate) fn cmd_clip(env: &CliEnv, args: &[String]) -> Result<String, CliError> {
    let flags = parse(args)?;
    let vault = resolve_space(env, flags.space.as_deref())?;
    let mut collections: Vec<String> = Vec::new();
    if !flags.collections.is_empty() {
        let conn = open_index(&vault)?;
        for collection in &flags.collections {
            cli_mutations::require_collection_page(&conn, &vault, collection)?;
            let name = crate::domain::collection::normalize_collection_ref(collection);
            if !collections.contains(&name) {
                collections.push(name);
            }
        }
    }
    let mut answer = ask(env, flags.browser.as_deref(), &request(&flags, &vault, &collections))?;
    keep_screenshot(&mut answer)?;
    if let Some(fields) = answer.as_object_mut() {
        fields.remove("ok");
        fields.insert("contract".into(), json!(CONTRACT_VERSION));
        fields.insert("space".into(), json!(vault.root()));
        fields.insert("collections".into(), json!(collections));
        fields.insert("dry_run".into(), json!(flags.dry_run));
    }
    if flags.json {
        return Ok(format!("{answer}\n"));
    }
    Ok(as_text(&answer))
}

#[cfg(test)]
mod tests {
    use crate::cli::tests::{args, fixture};
    use crate::cli::{run, EXIT_BROWSER, EXIT_NOT_FOUND, EXIT_SPACE, EXIT_USAGE};

    /// SPEC_AGENT_CLIP.md, АК7: what the command refuses before any browser
    /// is asked, and the refusal with no browser at all.
    #[test]
    fn each_refusal_of_the_command_itself_has_its_code() {
        let (_dir, env, _root) = fixture();
        for (line, code) in [
            (&["clip", "notes.txt"][..], EXIT_USAGE),
            (&["clip", "--type", "video"], EXIT_USAGE),
            (&["clip", "--area", "0,0,19,20"], EXIT_USAGE),
            (&["clip", "--area", "0,0,20,20", "--type", "link"], EXIT_USAGE),
            (&["clip", "--image", "https://a.example/b.png", "--type", "link"], EXIT_USAGE),
            (&["clip", "--space", "/nowhere"], EXIT_SPACE),
            (&["clip", "--collection", "Nature", "--collection", "Absent"], EXIT_NOT_FOUND),
            (&["clip"], EXIT_BROWSER),
        ] {
            let output = run(&env, &args(line));
            assert_eq!(output.code, code, "{line:?}: {}", output.stderr);
        }
    }
}
