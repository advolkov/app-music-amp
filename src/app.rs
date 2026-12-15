use std::{borrow::Cow, error::Error, io, path::PathBuf, process::ExitCode};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use windows::{
    Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW},
    core::{HSTRING, w},
};
use wry::{
    NewWindowResponse, RGBA, WebContext, WebViewBuilder, WebViewBuilderExtWindows,
    http::{Method, Request, Response, StatusCode, Uri},
};

const SCHEME: &str = "appmusicamp-direct";
const HOST: &str = "appmusicamp-direct.localhost";
const WIDTH: f64 = 360.0;
const COMPACT_HEIGHT: f64 = 153.0;
const EXPANDED_HEIGHT: f64 = 369.0;
const WEBVIEW_DARK_NAVY: RGBA = (16, 19, 29, 255);

#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
enum WindowCommand {
    Drag,
    Expand,
    Collapse,
    SetAlwaysOnTop(bool),
    Close,
}

impl TryFrom<&str> for WindowCommand {
    type Error = ();

    fn try_from(message: &str) -> Result<Self, Self::Error> {
        match message {
            "drag" => Ok(Self::Drag),
            "expand" => Ok(Self::Expand),
            "collapse" => Ok(Self::Collapse),
            "pin" => Ok(Self::SetAlwaysOnTop(true)),
            "unpin" => Ok(Self::SetAlwaysOnTop(false)),
            "close" => Ok(Self::Close),
            _ => Err(()),
        }
    }
}

pub(crate) fn run() -> ExitCode {
    if let Err(error) = open() {
        let message = HSTRING::from(format!("AppMusicAmp Direct could not open.\n\n{error}"));
        // SAFETY: both UTF-16 strings remain alive until MessageBoxW returns.
        unsafe {
            MessageBoxW(None, &message, w!("AppMusicAmp Direct"), MB_ICONERROR);
        }
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn open() -> Result<(), Box<dyn Error>> {
    let events = EventLoopBuilder::<WindowCommand>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title("AppMusicAmp")
        .with_inner_size(LogicalSize::new(WIDTH, EXPANDED_HEIGHT))
        .with_resizable(false)
        .with_decorations(false)
        .build(&events)?;

    let profile = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|path| path.join("AppMusicAmpDirect").join("WebView2"))
        .ok_or_else(|| {
            io::Error::other("Windows did not provide a local application data folder")
        })?;

    let mut context = WebContext::new(Some(profile));
    let proxy = events.create_proxy();
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_background_color(WEBVIEW_DARK_NAVY)
        .with_https_scheme(true)
        .with_custom_protocol(SCHEME.into(), |_, request| serve(&request))
        .with_navigation_handler(|url| url.parse::<Uri>().is_ok_and(|uri| is_local(&uri)))
        .with_new_window_req_handler(|url, _| {
            if is_apple_popup(&url) { NewWindowResponse::Allow } else { NewWindowResponse::Deny }
        })
        .with_ipc_handler(move |request| {
            if !is_local(request.uri()) {
                return;
            }
            if let Ok(command) = WindowCommand::try_from(request.body().as_str()) {
                let _ = proxy.send_event(command);
            }
        })
        .with_url("appmusicamp-direct://localhost/")
        .build(&window)
        .map_err(|error| io::Error::other(format!(
            "WebView2 could not start. Check that Microsoft Edge WebView2 Runtime is installed.\n\n{error}"
        )))?;

    events.run(move |event, _, flow| {
        let _keep_alive = (&webview, &context);
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
            | Event::UserEvent(WindowCommand::Close) => *flow = ControlFlow::Exit,
            Event::UserEvent(WindowCommand::Drag) => {
                let _ = window.drag_window();
            }
            Event::UserEvent(WindowCommand::Expand) => {
                window.set_inner_size(LogicalSize::new(WIDTH, EXPANDED_HEIGHT));
            }
            Event::UserEvent(WindowCommand::Collapse) => {
                window.set_inner_size(LogicalSize::new(WIDTH, COMPACT_HEIGHT));
            }
            Event::UserEvent(WindowCommand::SetAlwaysOnTop(always_on_top)) => {
                window.set_always_on_top(always_on_top);
            }
            _ => {}
        }
    })
}

fn is_local(uri: &Uri) -> bool {
    uri.scheme_str() == Some("https")
        && uri
            .authority()
            .is_some_and(|authority| authority.as_str() == HOST)
}

fn is_apple_popup(url: &str) -> bool {
    if url.is_empty() || url == "about:blank" {
        return true;
    }
    url.parse::<Uri>().is_ok_and(|uri| {
        uri.scheme_str() == Some("https")
            && uri
                .host()
                .is_some_and(|host| host == "apple.com" || host.ends_with(".apple.com"))
    })
}

fn web_asset(path: &str) -> Option<(&'static str, &'static [u8])> {
    match path {
        "/" => Some((
            "text/html; charset=utf-8",
            include_bytes!("../web/index.html"),
        )),
        "/player.css" => Some((
            "text/css; charset=utf-8",
            include_bytes!("../web/player.css"),
        )),
        "/player.mjs" => Some((
            "text/javascript; charset=utf-8",
            include_bytes!("../web/player.mjs"),
        )),
        "/library.mjs" => Some((
            "text/javascript; charset=utf-8",
            include_bytes!("../web/library.mjs"),
        )),
        _ => None,
    }
}

fn serve(request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let uri = request.uri();
    let asset = if request.method() == Method::GET
        && uri.scheme_str() == Some(SCHEME)
        && uri
            .authority()
            .is_some_and(|authority| authority.as_str() == "localhost")
    {
        web_asset(uri.path())
    } else {
        None
    };
    let (status, mime, body): (_, _, &[u8]) = match asset {
        Some((mime, body)) => (StatusCode::OK, mime, body),
        None => (StatusCode::NOT_FOUND, "text/plain", b"Not found"),
    };
    let mut response = Response::new(Cow::Borrowed(body));
    *response.status_mut() = status;
    response.headers_mut().insert(
        wry::http::header::CONTENT_TYPE,
        wry::http::HeaderValue::from_static(mime),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::{WindowCommand, is_local, serve};
    use wry::http::{Method, Request, StatusCode, header::CONTENT_TYPE};

    #[test]
    fn parses_only_known_window_commands() {
        for (message, command) in [
            ("drag", WindowCommand::Drag),
            ("expand", WindowCommand::Expand),
            ("collapse", WindowCommand::Collapse),
            ("pin", WindowCommand::SetAlwaysOnTop(true)),
            ("unpin", WindowCommand::SetAlwaysOnTop(false)),
            ("close", WindowCommand::Close),
        ] {
            assert_eq!(WindowCommand::try_from(message), Ok(command), "{message}");
        }
        assert!(WindowCommand::try_from("unknown").is_err());
    }

    #[test]
    fn ipc_accepts_only_the_local_webview_origin() {
        assert!(is_local(
            &"https://appmusicamp-direct.localhost/".parse().unwrap()
        ));
        assert!(!is_local(
            &"http://appmusicamp-direct.localhost/".parse().unwrap()
        ));
        assert!(!is_local(&"https://example.com/".parse().unwrap()));
    }

    #[test]
    fn serves_embedded_assets_with_their_content_types() {
        let routes: &[(&str, &str, &[u8])] = &[
            (
                "/",
                "text/html; charset=utf-8",
                include_bytes!("../web/index.html"),
            ),
            (
                "/player.css",
                "text/css; charset=utf-8",
                include_bytes!("../web/player.css"),
            ),
            (
                "/player.mjs",
                "text/javascript; charset=utf-8",
                include_bytes!("../web/player.mjs"),
            ),
            (
                "/library.mjs",
                "text/javascript; charset=utf-8",
                include_bytes!("../web/library.mjs"),
            ),
        ];

        for &(path, content_type, body) in routes {
            let request = Request::get(format!("appmusicamp-direct://localhost{path}"))
                .body(Vec::new())
                .unwrap();
            let response = serve(&request);

            assert_eq!(response.status(), StatusCode::OK, "{path}");
            assert_eq!(response.headers()[CONTENT_TYPE], content_type, "{path}");
            assert_eq!(response.body().as_ref(), body, "{path}");
        }
    }

    #[test]
    fn rejects_unknown_routes_and_unsupported_requests() {
        for (method, url) in [
            (Method::GET, "appmusicamp-direct://localhost/missing"),
            (Method::POST, "appmusicamp-direct://localhost/"),
            (Method::GET, "appmusicamp-direct://example.com/"),
            (Method::GET, "https://localhost/"),
        ] {
            let request = Request::builder()
                .method(method)
                .uri(url)
                .body(Vec::new())
                .unwrap();
            let response = serve(&request);

            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "{} {url}",
                request.method()
            );
            assert_eq!(
                response.body().as_ref(),
                b"Not found",
                "{} {url}",
                request.method()
            );
        }
    }
}
