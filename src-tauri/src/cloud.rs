//! Sync traffic of the desktop and mobile apps (Cloud sync).
//!
//! The webview of these apps may not open network connections (its CSP blocks them), and `net_request`
//! carries text up to 2 MB. Cloud sync needs images and maps (up to 16 MB with the frame), so this one command
//! carries binary requests and answers. Like `net_request` it checks the address in Rust (https, or http for this
//! computer only), follows no redirects, and sends only the few headers the sync calls use.
//!
//! The request: the body is the raw bytes; the header `cloud-request` holds `{"method","url","headers"}` as
//! ASCII JSON. The answer is one binary frame: 4 bytes (big endian) = length N of the JSON, then N bytes of
//! `{"status":..,"headers":{..}}`, then the body.

use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{redirect::Policy, Method, Url};
use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request, Response};

use crate::net::{check_url, describe};
use crate::storage::CmdResult;

pub const MAX_BODY: usize = 16 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(60);
/// The request headers the sync calls use. Anything else (Cookie, Host, ...) is refused.
const SEND_HEADERS: [&str; 4] = ["authorization", "content-type", "if-match", "x-mindroot-client"];
/// The response headers the app reads.
const RETURN_HEADERS: [&str; 2] = ["content-type", "etag"];

#[derive(Deserialize)]
pub struct Meta {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

/// Every rule about what may be sent, in one place that needs no network to test.
pub fn check(meta: &Meta, body_len: usize) -> CmdResult<(Method, Url, HeaderMap)> {
    if body_len > MAX_BODY {
        return Err("The request body is too large (limit 16 MB)".into());
    }
    let method = match meta.method.to_ascii_uppercase().as_str() {
        "GET" => Method::GET,
        "PUT" => Method::PUT,
        "POST" => Method::POST,
        "DELETE" => Method::DELETE,
        "HEAD" => Method::HEAD,
        other => return Err(format!("Method not allowed: {other:?}")),
    };
    let url = check_url(&meta.url)?;
    let mut headers = HeaderMap::new();
    for (k, v) in &meta.headers {
        let lower = k.to_ascii_lowercase();
        if !SEND_HEADERS.contains(&lower.as_str()) {
            return Err(format!("Header not allowed: {k:?}"));
        }
        let name = HeaderName::from_bytes(lower.as_bytes()).map_err(|_| format!("Bad header name: {k:?}"))?;
        let value = HeaderValue::from_str(v).map_err(|_| format!("Bad header value for {k:?}"))?;
        headers.insert(name, value);
    }
    Ok((method, url, headers))
}

pub fn frame(status: u16, headers: &BTreeMap<String, String>, body: &[u8]) -> Vec<u8> {
    let head = serde_json::json!({ "status": status, "headers": headers }).to_string().into_bytes();
    let mut out = Vec::with_capacity(4 + head.len() + body.len());
    out.extend_from_slice(&(head.len() as u32).to_be_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(body);
    out
}

#[tauri::command]
pub async fn cloud_request(request: Request<'_>) -> CmdResult<Response> {
    let InvokeBody::Raw(body) = request.body() else { return Err("expected a raw body".into()) };
    let body = body.clone();
    let raw = request.headers().get("cloud-request").and_then(|v| v.to_str().ok()).ok_or("missing cloud-request header")?;
    let meta: Meta = serde_json::from_str(raw).map_err(|_| "bad cloud-request header".to_string())?;
    let (method, url, headers) = check(&meta, body.len())?;
    // No redirects: a redirect could send the request (and its token) to a host the checks never saw.
    let client = reqwest::Client::builder().redirect(Policy::none()).timeout(TIMEOUT).user_agent("Mindroot").build().map_err(|e| e.to_string())?;
    let mut builder = client.request(method, url).headers(headers);
    if !body.is_empty() {
        builder = builder.body(body);
    }
    let mut res = builder.send().await.map_err(describe)?;
    let status = res.status().as_u16();
    let mut out_headers = BTreeMap::new();
    for name in RETURN_HEADERS {
        if let Some(v) = res.headers().get(name).and_then(|v| v.to_str().ok()) {
            out_headers.insert(name.to_string(), v.to_string());
        }
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(describe)? {
        if buf.len() + chunk.len() > MAX_BODY {
            return Err("The response is too large (limit 16 MB)".into());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(Response::new(frame(status, &out_headers, &buf)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn meta(method: &str, url: &str, headers: &[(&str, &str)]) -> Meta {
        Meta { method: method.into(), url: url.into(), headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() }
    }

    #[test]
    fn rejects_plain_http_to_remote_host() {
        assert!(check(&meta("GET", "http://example.com/api/v1/me", &[]), 0).is_err());
        assert!(check(&meta("GET", "https://example.com/api/v1/me", &[]), 0).is_ok());
        assert!(check(&meta("GET", "http://localhost:8788/api/v1/me", &[]), 0).is_ok(), "plain http is for this computer only");
        assert!(check(&meta("GET", "file:///etc/passwd", &[]), 0).is_err());
    }

    #[test]
    fn rejects_body_over_16mb() {
        let m = meta("PUT", "https://example.com/api/v1/maps/m1", &[]);
        assert!(check(&m, MAX_BODY).is_ok());
        assert!(check(&m, MAX_BODY + 1).is_err());
    }

    #[test]
    fn only_the_headers_the_sync_calls_need_are_sent() {
        let ok = meta("PUT", "https://example.com/x", &[("Authorization", "Bearer abc"), ("If-Match", "3"), ("Content-Type", "text/plain; charset=utf-8"), ("X-Mindroot-Client", "web")]);
        assert!(check(&ok, 0).is_ok());
        assert!(check(&meta("GET", "https://example.com/x", &[("Cookie", "a=b")]), 0).is_err());
        assert!(check(&meta("GET", "https://example.com/x", &[("Host", "evil.example")]), 0).is_err());
        assert!(check(&meta("GET", "https://example.com/x", &[("If-Match", "1\r\nX: y")]), 0).is_err(), "a header value cannot hold a line break");
    }

    #[test]
    fn only_the_methods_of_the_sync_calls_are_allowed() {
        for m in ["GET", "PUT", "POST", "DELETE", "HEAD", "get"] {
            assert!(check(&meta(m, "https://example.com/x", &[]), 0).is_ok(), "{m}");
        }
        for m in ["PATCH", "TRACE", "CONNECT", ""] {
            assert!(check(&meta(m, "https://example.com/x", &[]), 0).is_err(), "{m}");
        }
    }

    #[test]
    fn frame_is_a_length_then_json_then_the_body() {
        let mut h = BTreeMap::new();
        h.insert("etag".to_string(), "\"3\"".to_string());
        let f = frame(409, &h, &[0, 255, 7]);
        let n = u32::from_be_bytes([f[0], f[1], f[2], f[3]]) as usize;
        let head: serde_json::Value = serde_json::from_slice(&f[4..4 + n]).unwrap();
        assert_eq!(head["status"], 409);
        assert_eq!(head["headers"]["etag"], "\"3\"");
        assert_eq!(&f[4 + n..], &[0, 255, 7]);
    }
}
