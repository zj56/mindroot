//! `cloud_request`, called through Tauri's real IPC layer the way `src/sync/transport.ts` calls it:
//! a raw binary body, the request in the `cloud-request` header, and one binary frame as the answer.

use std::io::{Read, Write};
use std::net::TcpListener;

use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{ipc::{CallbackFn, InvokeBody, InvokeResponseBody}, WebviewWindowBuilder};

type W = tauri::WebviewWindow<tauri::test::MockRuntime>;

fn call(w: &W, body: Vec<u8>, meta: &str) -> Result<Vec<u8>, serde_json::Value> {
    let mut headers = tauri::http::HeaderMap::new();
    headers.insert("cloud-request", meta.parse().unwrap());
    let res = get_ipc_response(
        w,
        InvokeRequest {
            cmd: "cloud_request".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: InvokeBody::Raw(body),
            headers,
            invoke_key: INVOKE_KEY.to_string(),
        },
    )?;
    match res {
        InvokeResponseBody::Raw(bytes) => Ok(bytes),
        other => panic!("expected raw bytes, got {other:?}"),
    }
}

/// Split the frame: (status, headers, body).
fn unframe(f: &[u8]) -> (u64, serde_json::Value, Vec<u8>) {
    let n = u32::from_be_bytes([f[0], f[1], f[2], f[3]]) as usize;
    let head: serde_json::Value = serde_json::from_slice(&f[4..4 + n]).unwrap();
    (head["status"].as_u64().unwrap(), head["headers"].clone(), f[4 + n..].to_vec())
}

/// One-shot HTTP server. It reads the whole request (head and body), answers, and returns what it received.
fn serve(status: &str, extra_headers: &str, body: Vec<u8>) -> (u16, std::thread::JoinHandle<Vec<u8>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let status = status.to_string();
    let extra = extra_headers.to_string();
    let h = std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        let mut got = Vec::new();
        let mut buf = [0u8; 65536];
        loop {
            let n = s.read(&mut buf).unwrap();
            got.extend_from_slice(&buf[..n]);
            if let Some(end) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&got[..end]).to_lowercase();
                let want = head.lines().find_map(|l| l.strip_prefix("content-length: ")).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
                if got.len() >= end + 4 + want {
                    break;
                }
            }
            if n == 0 {
                break;
            }
        }
        let head = format!("HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        let _ = s.write_all(head.as_bytes());
        let _ = s.write_all(&body);
        got
    });
    (port, h)
}

#[test]
fn cloud_request_carries_binary_bodies_both_ways() {
    let home = std::env::temp_dir().join(format!("mindroot-cloud-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    std::env::set_var("XDG_DATA_HOME", home.join("data"));
    std::env::set_var("APPDATA", &home);
    mindroot_lib::use_memory_secrets();
    let app = mindroot_lib::configure(mock_builder()).build(mock_context(noop_assets())).unwrap();
    let w = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();

    // binary in, binary out: every byte value survives, the headers go out, status and etag come back
    let png: Vec<u8> = (0u8..=255).chain([0, 0, 255, 128]).collect();
    let answer: Vec<u8> = vec![0, 1, 2, 255, 254, 0, 13, 10];
    let (port, server) = serve("409 Conflict", "ETag: \"7\"\r\nContent-Type: application/json\r\nSet-Cookie: secret=1\r\n", answer.clone());
    let meta = format!(
        r#"{{"method":"PUT","url":"http://127.0.0.1:{port}/api/v1/assets/x.png","headers":{{"Authorization":"Bearer tok","If-Match":"3","Content-Type":"application/octet-stream"}}}}"#
    );
    let frame = call(&w, png.clone(), &meta).unwrap();
    let (status, headers, body) = unframe(&frame);
    assert_eq!(status, 409, "an error status is data, not an error");
    assert_eq!(headers["etag"], "\"7\"");
    assert_eq!(headers["content-type"], "application/json");
    assert!(headers.get("set-cookie").is_none(), "only the headers the app reads come back");
    assert_eq!(body, answer);
    let got = server.join().unwrap();
    let split = got.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&got[..split]).to_lowercase();
    assert!(head.starts_with("put /api/v1/assets/x.png"), "{head}");
    assert!(head.contains("authorization: bearer tok"), "{head}");
    assert!(head.contains("if-match: 3"), "{head}");
    assert_eq!(&got[split + 4..], &png[..], "the body reaches the server unchanged");

    // a GET has no body
    let (port, server) = serve("200 OK", "", b"ok".to_vec());
    let meta = format!(r#"{{"method":"GET","url":"http://127.0.0.1:{port}/api/v1/me","headers":{{}}}}"#);
    let (status, _, body) = unframe(&call(&w, vec![], &meta).unwrap());
    assert_eq!((status, body), (200, b"ok".to_vec()));
    server.join().unwrap();

    // refused before any connection: plain http to another host, a header that is not allowed, no request header
    let e = call(&w, vec![], r#"{"method":"GET","url":"http://example.com/","headers":{}}"#).unwrap_err();
    assert!(e.as_str().unwrap().contains("https"), "{e}");
    assert!(call(&w, vec![], r#"{"method":"GET","url":"https://example.com/","headers":{"Cookie":"a=b"}}"#).is_err());
    assert!(call(&w, vec![], "not json").is_err());
}
