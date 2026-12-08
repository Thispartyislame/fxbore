//! Web view permission policy for live guitar input (ADR-018), kept free of Tauri so it is unit-tested
//! everywhere.
//!
//! The app's page asks for audio input with `getUserMedia`. What happens to that request depends on the web
//! view (wry 0.58.2, read from its source):
//! - **Windows (WebView2):** wry only listens to `PermissionRequested` when the app sets a permission handler
//!   (`src/webview2/mod.rs`, "Permission handler" block). Without one WebView2 decides by itself.
//! - **macOS (WKWebView):** wry's UI delegate grants media capture when no handler is set
//!   (`src/wkwebview/class/wry_web_view_ui_delegate.rs`, `request_media_capture_permission`, `else` branch).
//! - **Linux (WebKitGTK):** with no handler, wry leaves the `permission-request` signal unhandled, so
//!   WebKitGTK's default applies.
//!
//! We set a handler so all three behave the same: the microphone is allowed for the app's own window, which
//! the navigation guard keeps on the app's own pages, and everything else is refused or left to the default.
//! The operating system still has the last word (Windows privacy settings, macOS's microphone prompt).

/// The permission kinds the policy cares about (a subset of Tauri's `PermissionKind`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Microphone,
    Camera,
    DisplayCapture,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Deny,
    /// Leave it to the web view's own behaviour.
    Default,
}

/// Label of the only window that shows the app (tauri.conf.json `app.windows[0]`, default label).
pub const MAIN_WINDOW: &str = "main";

/// Decide a permission request from the web view labelled `webview_label`.
pub fn decide(kind: Kind, webview_label: &str) -> Decision {
    match kind {
        Kind::Microphone if webview_label == MAIN_WINDOW => Decision::Allow,
        Kind::Microphone | Kind::Camera | Kind::DisplayCapture => Decision::Deny,
        Kind::Other => Decision::Default,
    }
}

/// `scheme://host[:port]` of `url`, lower-cased, or `None` for URLs without an authority.
fn origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    Some(format!("{}://{}", scheme, authority).to_ascii_lowercase())
}

/// Whether the main window may navigate to `url`: the app's bundled pages (`tauri://localhost` on macOS and
/// Linux, `http(s)://tauri.localhost` on Windows, per Tauri 2.13 `protocol::origin`), the dev server in debug
/// builds, and `about:blank`. Anything else (a stray link to a web site) is refused, so the microphone
/// permission above only ever reaches our own pages.
pub fn is_app_url(url: &str, dev_url: Option<&str>) -> bool {
    if url == "about:blank" {
        return true;
    }
    let Some(o) = origin(url) else { return false };
    if matches!(
        o.as_str(),
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    dev_url.and_then(origin).is_some_and(|d| d == o)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microphone_only_for_the_main_window() {
        assert_eq!(decide(Kind::Microphone, "main"), Decision::Allow);
        assert_eq!(decide(Kind::Microphone, "other"), Decision::Deny);
        assert_eq!(decide(Kind::Camera, "main"), Decision::Deny);
        assert_eq!(decide(Kind::DisplayCapture, "main"), Decision::Deny);
        assert_eq!(decide(Kind::Other, "main"), Decision::Default);
    }

    #[test]
    fn app_urls() {
        for ok in [
            "tauri://localhost",
            "tauri://localhost/index.html#/editor",
            "http://tauri.localhost/",
            "https://tauri.localhost/assets/x.js",
            "HTTP://TAURI.LOCALHOST/",
            "about:blank",
        ] {
            assert!(is_app_url(ok, None), "{ok}");
        }
        for bad in [
            "https://example.com/",
            "http://tauri.localhost.evil.com/",
            "http://user@tauri.localhost/",
            "tauri://localhost:8080/",
            "http://localhost:1420/",
            "file:///C:/x.html",
            "data:text/html,hi",
            "javascript:alert(1)",
            "about:srcdoc",
        ] {
            assert!(!is_app_url(bad, None), "{bad}");
        }
    }

    #[test]
    fn dev_server_only_when_given() {
        let dev = Some("http://localhost:1420");
        assert!(is_app_url("http://localhost:1420/", dev));
        assert!(is_app_url("http://localhost:1420/src/main.tsx?x#y", dev));
        assert!(!is_app_url("http://localhost:1421/", dev));
        assert!(!is_app_url("http://localhost:1420/", None));
    }
}
