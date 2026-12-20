use crate::discovery::{Discovery, LanRoom};
use crate::link::{Link, LinkKind, LinkMessage as Message, WsLink};
use crate::local_only::is_private_addr;
use crate::rooms::{rand_hex, text, text_raw, Client, Room, StreamMeta, Tx};
use crate::tls::generate_cert;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::State;
use axum::http::{header, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use hyper::body::Incoming;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder;
use serde_json::{json, Value};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Notify};
use tokio::time::Instant;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use tokio_rustls::rustls::{self, ServerConfig};
use tokio_rustls::TlsAcceptor;
use tower::Service;

const PROTOCOL_VERSION: u64 = 1;
const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const ADVERT_REFRESH: Duration = Duration::from_secs(2);
/// A peer that stops reading is cut off after this long.
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long `stop()` waits for accepted connections to wind down.
const CONN_DRAIN: Duration = Duration::from_secs(2);

#[derive(Debug, thiserror::Error)]
pub enum RelayError {
    #[error("bind failed: {0}")]
    Bind(String),
}

/// Serves the web client bundle (backed by Tauri's embedded assets in the app).
/// Returns `(content-type, bytes)`.
pub trait AssetProvider: Send + Sync + 'static {
    fn get(&self, path: &str) -> Option<(String, Vec<u8>)>;
}

/// Serves nothing; for tests that do not fetch the web bundle.
#[derive(Default)]
pub struct StaticAssets;

impl AssetProvider for StaticAssets {
    fn get(&self, _path: &str) -> Option<(String, Vec<u8>)> {
        None
    }
}

#[derive(Clone, Debug)]
pub struct RelayConfig {
    pub bind: SocketAddr,
    /// Room capacity including the host.
    pub max_nodes: usize,
    pub resume_grace: Duration,
    pub idle_timeout: Duration,
    /// A peer that cannot take one frame within this long is cut off.
    pub write_timeout: Duration,
    /// Serve over HTTPS/WSS with a generated self-signed cert.
    pub tls: bool,
    /// No outbound connections, private interfaces only.
    pub local_only: bool,
    /// LAN addresses for the cert SANs and the advertised host.
    pub lan_ips: Vec<IpAddr>,
    /// Also listen on plain `127.0.0.1` for the host's own webview, which
    /// cannot trust the self-signed cert. Same room, same state.
    pub host_loopback: bool,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self {
            bind: "127.0.0.1:0".parse().unwrap(),
            max_nodes: 30,
            resume_grace: Duration::from_secs(15),
            idle_timeout: Duration::from_secs(30 * 60),
            write_timeout: WRITE_TIMEOUT,
            tls: false,
            local_only: true,
            lan_ips: vec![],
            host_loopback: false,
        }
    }
}

struct Shared {
    cfg: RelayConfig,
    addr: SocketAddr,
    loopback: Option<SocketAddr>,
    /// Accept loops still running; the last one out marks the relay stopped.
    listeners: AtomicUsize,
    discovery: Arc<dyn Discovery>,
    assets: Arc<dyn AssetProvider>,
    room: Mutex<Option<Room>>,
    cert_der: Option<Vec<u8>>,
    running: AtomicBool,
    /// Set under the room lock once shutdown begins: no new room may start.
    stopping: AtomicBool,
    /// Accepted connections still being served.
    conns: AtomicUsize,
    next_conn: AtomicU64,
    started: Instant,
    shutdown: watch::Sender<bool>,
    /// Hard stop for connection tasks that outlive the drain period.
    kill: watch::Sender<bool>,
    stopped: watch::Sender<bool>,
}

#[derive(Clone)]
pub struct RelayHandle {
    shared: Arc<Shared>,
}

impl RelayHandle {
    pub fn addr(&self) -> SocketAddr {
        self.shared.addr
    }

    /// Serve a non-WebSocket connection (a Bluetooth link) with the same
    /// protocol. The link counts as an open connection until it ends.
    pub fn attach_link(&self, link: Box<dyn Link>) {
        let sh = self.shared.clone();
        let guard = ConnGuard::new(&sh);
        tokio::spawn(async move {
            let _guard = guard;
            handle_socket(sh, link).await;
        });
    }

    pub fn is_running(&self) -> bool {
        self.shared.running.load(Ordering::SeqCst)
    }

    /// Plain-HTTP loopback address for the host's own webview, if requested.
    pub fn loopback_addr(&self) -> Option<SocketAddr> {
        self.shared.loopback
    }

    /// The self-signed leaf certificate (DER) when serving HTTPS. Shown so the
    /// UI can document it and tests can trust it.
    pub fn cert_der(&self) -> Option<Vec<u8>> {
        self.shared.cert_der.clone()
    }

    /// Accepted connections whose task has not ended yet.
    pub fn open_connections(&self) -> usize {
        self.shared.conns.load(Ordering::SeqCst)
    }

    /// Live streams the relay is currently fanning out.
    pub fn active_streams(&self) -> usize {
        self.shared
            .room
            .lock()
            .unwrap()
            .as_ref()
            .map_or(0, |r| r.streams.len())
    }

    /// Idempotent. Closes the room, frees the port and withdraws the advert.
    pub async fn stop(&self) {
        close_room(&self.shared, "explicit");
        self.shared.shutdown.send_replace(true);
        self.stopped().await;
    }

    /// Resolves once the relay has fully stopped (room dropped or `stop()`).
    pub async fn stopped(&self) {
        let mut rx = self.shared.stopped.subscribe();
        let _ = rx.wait_for(|stopped| *stopped).await;
    }
}

pub async fn start(
    cfg: RelayConfig,
    assets: Arc<dyn AssetProvider>,
    discovery: Arc<dyn Discovery>,
) -> Result<RelayHandle, RelayError> {
    let ip = cfg.bind.ip();
    if cfg.local_only && (ip.is_unspecified() || !is_private_addr(ip)) {
        return Err(RelayError::Bind(format!(
            "local-only mode refuses to listen on {ip}; bind a private interface"
        )));
    }
    let listener = TcpListener::bind(cfg.bind)
        .await
        .map_err(|e| RelayError::Bind(e.to_string()))?;
    let addr = listener
        .local_addr()
        .map_err(|e| RelayError::Bind(e.to_string()))?;
    let loopback_listener = if cfg.host_loopback {
        let l = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| RelayError::Bind(e.to_string()))?;
        Some(l)
    } else {
        None
    };
    let loopback = loopback_listener.as_ref().and_then(|l| l.local_addr().ok());
    let tls = cfg.tls.then(|| tls_acceptor(&cfg.lan_ips));
    let (acceptor, cert_der) = match tls {
        Some((a, der)) => (Some(a), Some(der)),
        None => (None, None),
    };

    let (shutdown, _) = watch::channel(false);
    let (stopped, _) = watch::channel(false);
    let shared = Arc::new(Shared {
        cfg,
        addr,
        loopback,
        listeners: AtomicUsize::new(1 + usize::from(loopback_listener.is_some())),
        discovery,
        assets,
        room: Mutex::new(None),
        cert_der,
        running: AtomicBool::new(true),
        stopping: AtomicBool::new(false),
        conns: AtomicUsize::new(0),
        next_conn: AtomicU64::new(1),
        started: Instant::now(),
        shutdown,
        kill: watch::channel(false).0,
        stopped,
    });

    let app = Router::new()
        .route("/ws", get(ws_handler))
        .route("/healthz", get(healthz))
        .fallback(static_handler)
        .with_state(shared.clone());

    if let Some(l) = loopback_listener {
        tokio::spawn(accept_loop(l, None, app.clone(), shared.clone()));
    }
    tokio::spawn(accept_loop(listener, acceptor, app, shared.clone()));
    tokio::spawn(supervisor(shared.clone()));
    Ok(RelayHandle { shared })
}

/// QR/share URL: `https://<lan-ip>:<port>/join?c=XXXX`. Always HTTPS: the page
/// must be a secure context for the phone's mic (calibration).
pub fn share_url(lan_ip: IpAddr, port: u16, code: &str) -> String {
    assert!(
        is_private_addr(lan_ip),
        "share_url requires a private LAN IP, got {lan_ip}"
    );
    let host = match lan_ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
    };
    format!("https://{host}:{port}/join?c={code}")
}

#[allow(deprecated)] // ring's default_provider; the replacement needs a newer rustls
fn tls_acceptor(ips: &[IpAddr]) -> (TlsAcceptor, Vec<u8>) {
    let bundle = generate_cert(ips);
    let cert_der = bundle.cert_der.clone();
    let cert = CertificateDer::from(bundle.cert_der);
    let key = PrivatePkcs8KeyDer::from(bundle.key_der).into();
    let cfg =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .expect("tls versions")
            .with_no_client_auth()
            .with_single_cert(vec![cert], key)
            .expect("tls config");
    (TlsAcceptor::from(Arc::new(cfg)), cert_der)
}

// ───────────────────────── accept loop ─────────────────────────

/// Resolves once shutdown was requested, even if that happened before the
/// receiver was created (`changed()` would miss it).
async fn wait_stop(rx: &mut watch::Receiver<bool>) {
    let _ = rx.wait_for(|stop| *stop).await;
}

async fn accept_loop(
    listener: TcpListener,
    acceptor: Option<TlsAcceptor>,
    app: Router,
    sh: Arc<Shared>,
) {
    let mut shutdown = sh.shutdown.subscribe();
    loop {
        tokio::select! {
            _ = wait_stop(&mut shutdown) => break,
            res = listener.accept() => {
                let Ok((stream, _)) = res else { continue };
                let guard = ConnGuard::new(&sh);
                let (acc, app) = (acceptor.clone(), app.clone());
                let shutdown = sh.shutdown.subscribe();
                let mut kill = sh.kill.subscribe();
                tokio::spawn(async move {
                    let _guard = guard;
                    tokio::select! {
                        _ = serve_conn(stream, acc, app, shutdown) => {}
                        // Dropping the future closes the socket.
                        _ = wait_stop(&mut kill) => {}
                    }
                });
            }
        }
    }
    // Dropping the listener frees the port before `stopped` is signalled.
    drop(listener);
    if sh.listeners.fetch_sub(1, Ordering::SeqCst) == 1 {
        // Let accepted connections wind down (bounded) so none outlives `stop()`.
        let deadline = Instant::now() + CONN_DRAIN;
        while sh.conns.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // Whatever is still open (a peer that stopped reading, a half-open
        // handshake) is cut off now, so no task outlives `stop()`.
        if sh.conns.load(Ordering::SeqCst) > 0 {
            sh.kill.send_replace(true);
            // Every tracked task (HTTP connection, upgraded WebSocket, its
            // writer) selects on this signal, so they all end at their next
            // await. `stopped` is only signalled once none is left.
            while sh.conns.load(Ordering::SeqCst) > 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        sh.running.store(false, Ordering::SeqCst);
        sh.stopped.send_replace(true);
    }
}

/// Counts an accepted connection until its task ends.
struct ConnGuard(Arc<Shared>);

impl ConnGuard {
    fn new(sh: &Arc<Shared>) -> Self {
        sh.conns.fetch_add(1, Ordering::SeqCst);
        ConnGuard(sh.clone())
    }
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.conns.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn serve_conn(
    stream: TcpStream,
    acceptor: Option<TlsAcceptor>,
    app: Router,
    shutdown: watch::Receiver<bool>,
) {
    let _ = stream.set_nodelay(true);
    match acceptor {
        Some(a) => {
            // A client that never sends a ClientHello must not hold this task.
            let mut stop = shutdown.clone();
            let tls = tokio::select! {
                _ = wait_stop(&mut stop) => return,
                r = tokio::time::timeout(TLS_HANDSHAKE_TIMEOUT, a.accept(stream)) => match r {
                    Ok(Ok(tls)) => tls,
                    _ => return,
                },
            };
            serve_io(TokioIo::new(tls), app, shutdown).await;
        }
        None => serve_io(TokioIo::new(stream), app, shutdown).await,
    }
}

async fn serve_io<I>(io: TokioIo<I>, app: Router, mut shutdown: watch::Receiver<bool>)
where
    I: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let svc =
        hyper::service::service_fn(move |req: axum::http::Request<Incoming>| app.clone().call(req));
    let builder = Builder::new(TokioExecutor::new());
    let conn = builder.serve_connection_with_upgrades(io, svc);
    tokio::pin!(conn);
    tokio::select! {
        _ = conn.as_mut() => {}
        _ = wait_stop(&mut shutdown) => {
            conn.as_mut().graceful_shutdown();
            let _ = conn.await;
        }
    }
}

/// Idle-timeout watchdog and advert refresh.
async fn supervisor(sh: Arc<Shared>) {
    let mut shutdown = sh.shutdown.subscribe();
    let tick = (sh.cfg.idle_timeout / 4).clamp(Duration::from_millis(50), Duration::from_secs(1));
    let mut last_refresh = Instant::now();
    loop {
        tokio::select! {
            _ = wait_stop(&mut shutdown) => return,
            _ = tokio::time::sleep(tick) => {}
        }
        let idle = {
            // Refresh under the room lock so it cannot interleave with
            // `close_room` removing the room and withdrawing the advert.
            let guard = sh.room.lock().unwrap();
            match guard.as_ref() {
                Some(r) => {
                    if last_refresh.elapsed() >= ADVERT_REFRESH {
                        sh.discovery.advertise(advert_for(&sh, r));
                        last_refresh = Instant::now();
                    }
                    r.last_activity.elapsed() > sh.cfg.idle_timeout
                }
                None => false,
            }
        };
        if idle {
            close_room(&sh, "idle");
            sh.shutdown.send_replace(true);
            return;
        }
    }
}

fn advert_for(sh: &Shared, room: &Room) -> LanRoom {
    LanRoom {
        name: room.name.clone(),
        code: room.code.clone(),
        host: sh
            .cfg
            .lan_ips
            .first()
            .copied()
            .unwrap_or_else(|| sh.addr.ip())
            .to_string(),
        port: sh.addr.port(),
    }
}

/// Tell everyone the room is gone, close their sockets and withdraw the advert.
fn close_room(sh: &Arc<Shared>, reason: &str) {
    // Every room close ends the relay, so refuse new rooms in the same
    // critical section that removes this one.
    let room = {
        let mut guard = sh.room.lock().unwrap();
        sh.stopping.store(true, Ordering::SeqCst);
        guard.take()
    };
    let Some(room) = room else {
        return;
    };
    let msg = text(
        &json!({"v": PROTOCOL_VERSION, "type": "room.closed", "code": room.code, "reason": reason}),
    );
    for c in room.clients.values() {
        let _ = c.tx.send(msg.clone());
        let _ = c.tx.send(Message::Close);
    }
    sh.discovery.withdraw(&room.code);
}

// ───────────────────────── HTTP handlers ─────────────────────────

async fn healthz() -> Json<Value> {
    Json(json!({"ok": true, "v": PROTOCOL_VERSION}))
}

async fn static_handler(State(sh): State<Arc<Shared>>, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if !is_bundle_path(path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let wanted = if path.is_empty() { "index.html" } else { path }.to_owned();
    // The provider is synchronous (it may read from disk). Run it off the
    // async workers so a slow lookup never stops this task from being
    // cancelled when the relay shuts down.
    let assets = sh.assets.clone();
    let hit = tokio::task::spawn_blocking(move || {
        assets.get(&wanted).or_else(|| {
            // SPA routes (/join, /host/XXXX) fall back to index.html.
            (!wanted.contains('.'))
                .then(|| assets.get("index.html"))
                .flatten()
        })
    })
    .await
    .ok()
    .flatten();
    match hit {
        Some((mime, body)) => ([(header::CONTENT_TYPE, mime)], body).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A request path may only name a file inside the bundle: no `..`, absolute
/// or backslash tricks, even percent-encoded, before it reaches the provider.
fn is_bundle_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
        || path.contains('\\')
    {
        return false;
    }
    std::path::Path::new(path)
        .components()
        .all(|c| matches!(c, std::path::Component::Normal(_)))
}

async fn ws_handler(ws: WebSocketUpgrade, State(sh): State<Arc<Shared>>) -> Response {
    // The upgraded socket outlives the HTTP connection task: count it too.
    let guard = ConnGuard::new(&sh);
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |sock| async move {
            let _guard = guard;
            handle_socket(sh, Box::new(WsLink(sock))).await;
        })
}

// ───────────────────────── WebSocket protocol ─────────────────────────

fn err(code: &str, message: &str, id: Option<&Value>) -> Message {
    text(
        &json!({"v": PROTOCOL_VERSION, "type": "error", "code": code, "message": message, "refId": id}),
    )
}

/// Runs the protocol for one connection until it ends. Transport-agnostic.
async fn handle_socket(sh: Arc<Shared>, link: Box<dyn Link>) {
    let conn_id = sh.next_conn.fetch_add(1, Ordering::SeqCst);
    let link_kind = link.kind();
    let (mut sink, mut stream) = link.split();
    let (tx, mut rx) = Tx::channel();
    // Writer outlives this function so queued `room.closed` + Close still flush.
    // A peer that stops reading is cut off after `WRITE_TIMEOUT`, and the hard
    // stop ends the flush, so `stop()` never waits on it for long.
    let writer_guard = ConnGuard::new(&sh);
    let mut kill = sh.kill.subscribe();
    let write_timeout = sh.cfg.write_timeout;
    // The reader must not outlive a writer that gave up: the link would
    // stay open and the node would keep its slot with nothing able to send.
    let writer_done = Arc::new(Notify::new());
    let signal_done = writer_done.clone();
    tokio::spawn(async move {
        let _guard = writer_guard;
        let flush = async {
            while let Some(m) = rx.recv().await {
                let close = matches!(m, Message::Close);
                match tokio::time::timeout(write_timeout, sink.send(m)).await {
                    Ok(Ok(())) if !close => {}
                    _ => break,
                }
            }
            let _ = tokio::time::timeout(write_timeout, sink.close()).await;
        };
        tokio::select! {
            _ = flush => {}
            _ = wait_stop(&mut kill) => {}
        }
        signal_done.notify_one();
    });

    let mut me: Option<String> = None;
    let mut shutdown = sh.shutdown.subscribe();
    loop {
        tokio::select! {
            _ = wait_stop(&mut shutdown) => break,
            _ = tx.overflowed() => break, // receiver too slow: cut it loose
            _ = writer_done.notified() => break, // writer gave up: nothing can reach this peer
            msg = stream.recv() => match msg {
                Some(Message::Text(t)) => on_text(&sh, conn_id, link_kind, &tx, &mut me, &t),
                Some(Message::Binary(b)) => on_binary(&sh, conn_id, me.as_deref(), &b),
                _ => break,
            }
        }
    }
    on_disconnect(&sh, conn_id, me.as_deref());
}

fn on_binary(sh: &Shared, conn_id: u64, me: Option<&str>, data: &[u8]) {
    let mut guard = sh.room.lock().unwrap();
    let Some(room) = guard.as_mut() else { return };
    // Live audio frames come from the host and fan out to everyone else. A
    // replaced socket (the node resumed on a new one) no longer owns the host.
    if me == Some(room.host_id.as_str()) && room.owns(me.unwrap_or(""), conn_id) {
        room.touch();
        room.broadcast_binary(data, me);
    }
}

fn on_text(
    sh: &Arc<Shared>,
    conn_id: u64,
    link_kind: LinkKind,
    tx: &Tx,
    me: &mut Option<String>,
    raw: &str,
) {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        let _ = tx.send(err("BAD_MESSAGE", "Invalid JSON", None));
        return;
    };
    let id = v.get("id");
    if v.get("v").and_then(Value::as_u64) != Some(PROTOCOL_VERSION) {
        let _ = tx.send(err("UNSUPPORTED_VERSION", "Expected protocol v1", id));
        return;
    }
    let Some(kind) = v.get("type").and_then(Value::as_str) else {
        let _ = tx.send(err("BAD_MESSAGE", "Missing type", id));
        return;
    };

    match kind {
        "ping" => {
            let _ = tx.send(text(&json!({"v": PROTOCOL_VERSION, "type": "pong"})));
        }
        "clock.ping" => {
            let now = sh.started.elapsed().as_secs_f64() * 1000.0;
            let _ = tx.send(text(&json!({
                "v": PROTOCOL_VERSION, "type": "clock.pong", "t0": v["t0"], "t1": now, "t2": now
            })));
        }
        "room.create" => on_create(sh, conn_id, link_kind, tx, me, &v),
        "room.join" => on_join(sh, conn_id, link_kind, tx, me, &v),
        "room.leave" => on_leave(sh, conn_id, tx, me),
        _ => on_in_room(sh, conn_id, tx, me.as_deref(), kind, &v),
    }
}

fn on_create(
    sh: &Arc<Shared>,
    conn_id: u64,
    link_kind: LinkKind,
    tx: &Tx,
    me: &mut Option<String>,
    v: &Value,
) {
    let id = v.get("id");
    if me.is_some() {
        let _ = tx.send(err("FORBIDDEN", "Already in a room", id));
        return;
    }
    let display = v
        .get("displayName")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let mut guard = sh.room.lock().unwrap();
    if sh.stopping.load(Ordering::SeqCst) {
        let _ = tx.send(err("FORBIDDEN", "This relay is shutting down", id));
        return;
    }
    if guard.is_some() {
        let _ = tx.send(err("FORBIDDEN", "This relay already hosts a room", id));
        return;
    }
    let mut room = Room::new(display.clone().unwrap_or_else(|| "Swarm room".into()));
    let host = Client {
        node_id: rand_hex(8),
        role: "host".into(),
        display_name: display,
        resume_token: rand_hex(12),
        conn_id,
        tx: tx.clone(),
        kind: link_kind,
    };
    room.host_id = host.node_id.clone();
    let _ = tx.send(text(&json!({
        "v": PROTOCOL_VERSION, "type": "room.created", "code": room.code,
        "joinToken": room.join_token, "nodeId": host.node_id,
        "resumeToken": host.resume_token, "role": "host", "id": id,
    })));
    *me = Some(host.node_id.clone());
    room.clients.insert(host.node_id.clone(), host);
    let _ = tx.send(text(
        &json!({"v": PROTOCOL_VERSION, "type": "presence.update", "nodes": room.presence()}),
    ));
    sh.discovery.advertise(advert_for(sh, &room));
    *guard = Some(room);
}

fn on_join(
    sh: &Arc<Shared>,
    conn_id: u64,
    link_kind: LinkKind,
    tx: &Tx,
    me: &mut Option<String>,
    v: &Value,
) {
    let id = v.get("id");
    if me.is_some() {
        let _ = tx.send(err("FORBIDDEN", "Already in a room", id));
        return;
    }
    let code = v
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_uppercase();
    let mut guard = sh.room.lock().unwrap();
    let Some(room) = guard.as_mut().filter(|r| r.code == code) else {
        let _ = tx.send(err("ROOM_NOT_FOUND", "No such room on this network", id));
        return;
    };
    if let Some(t) = v.get("joinToken").and_then(Value::as_str) {
        if t != room.join_token {
            let _ = tx.send(err("FORBIDDEN", "Invalid join token", id));
            return;
        }
    }
    let resume_token = v.get("resumeToken").and_then(Value::as_str);
    // A parked client's slot may have been taken meanwhile: enforce capacity
    // before consuming its token so it can retry once someone leaves.
    if resume_token.is_some_and(|t| room.is_parked(t)) && room.clients.len() >= sh.cfg.max_nodes {
        let _ = tx.send(err("ROOM_FULL", "Room is full", id));
        return;
    }
    let resumed = resume_token.and_then(|t| room.take_resume(t));
    let display = v
        .get("displayName")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let (node_id, role, display_name) = match resumed {
        Some(r) => (r.node_id, r.role, display.or(r.display_name)),
        None => {
            if room.clients.len() >= sh.cfg.max_nodes {
                let _ = tx.send(err("ROOM_FULL", "Room is full", id));
                return;
            }
            (rand_hex(8), "node".to_string(), display)
        }
    };
    if role == "host" {
        room.host_gen += 1; // cancels the pending grace timer
    }
    let client = Client {
        node_id: node_id.clone(),
        role: role.clone(),
        display_name,
        resume_token: rand_hex(12),
        conn_id,
        tx: tx.clone(),
        kind: link_kind,
    };
    let presence = Room::presence_of(&client);
    let resume_token = client.resume_token.clone();
    room.clients.insert(node_id.clone(), client);
    room.touch();
    *me = Some(node_id.clone());
    let _ = tx.send(text(&json!({
        "v": PROTOCOL_VERSION, "type": "room.joined", "code": room.code, "nodeId": node_id,
        "resumeToken": resume_token, "role": role, "nodes": room.presence(),
        "throwAllowed": false, "serverTimeMs": sh.started.elapsed().as_secs_f64() * 1000.0, "id": id,
    })));
    // Capture may have started before this node arrived: tell it which stream
    // (and with what config) the binary frames belong to.
    for frame in room.stream_replay() {
        let _ = tx.send(text_raw(&frame));
    }
    room.broadcast(
        &json!({"v": PROTOCOL_VERSION, "type": "presence.delta", "added": [presence]}),
        Some(&node_id),
    );
}

fn on_leave(sh: &Arc<Shared>, conn_id: u64, tx: &Tx, me: &mut Option<String>) {
    let Some(node_id) = me.clone() else { return };
    let host_left = {
        let mut guard = sh.room.lock().unwrap();
        let Some(room) = guard.as_mut() else { return };
        // A socket that was replaced by a resume must not remove the node.
        if !room.owns(&node_id, conn_id) {
            return;
        }
        *me = None;
        if room.host_id == node_id {
            true
        } else {
            room.clients.remove(&node_id);
            room.touch();
            room.broadcast(
                &json!({"v": PROTOCOL_VERSION, "type": "presence.delta", "removed": [node_id]}),
                None,
            );
            false
        }
    };
    if host_left {
        // An explicit host leave ends the room; there is nothing to resume.
        close_room(sh, "host_left");
        sh.shutdown.send_replace(true);
    } else {
        let _ = tx.send(Message::Close);
    }
}

fn on_in_room(sh: &Arc<Shared>, conn_id: u64, tx: &Tx, me: Option<&str>, kind: &str, v: &Value) {
    let id = v.get("id");
    let mut guard = sh.room.lock().unwrap();
    let (Some(me), Some(room)) = (me, guard.as_mut()) else {
        let _ = tx.send(err("FORBIDDEN", "Not in a room", id));
        return;
    };
    let Some(role) = room.clients.get(me).map(|c| c.role.clone()) else {
        let _ = tx.send(err("FORBIDDEN", "Unknown node", id));
        return;
    };
    // This socket was replaced by a resume: the node's new socket speaks for it.
    if !room.owns(me, conn_id) {
        return;
    }
    room.touch();
    let is_host = role == "host";
    let forbid = |what: &str| {
        let _ = tx.send(err(
            "FORBIDDEN",
            &format!("Role {role} cannot send {what}"),
            id,
        ));
    };
    let mut out = v.clone();
    out["v"] = json!(PROTOCOL_VERSION);
    out["from"] = json!(me);

    match kind {
        "relay" => match v.get("to").and_then(Value::as_str) {
            Some("*") => room.broadcast_raw(&out, Some(me)),
            Some(to) => room.send_to_raw(to, &out),
            None => {
                let _ = tx.send(err("BAD_MESSAGE", "Missing to", id));
            }
        },
        "rtc.offer" | "rtc.answer" | "rtc.ice" => {
            if let Some(to) = v.get("to").and_then(Value::as_str) {
                room.send_to_raw(to, &out);
            }
        }
        "transport.play" | "transport.pause" | "transport.seek" | "calib.prepare"
        | "calib.start" | "calib.cancel" | "demo.play" => {
            if role == "node" {
                forbid(kind);
            } else {
                room.broadcast_raw(&out, None);
            }
        }
        "calib.ready" | "calib.report" => room.broadcast_raw(&out, Some(me)),
        "stream.start" | "stream.stop" | "stream.config" => {
            if !is_host {
                forbid(kind);
                return;
            }
            if let Some(sid) = v.get("streamId").and_then(Value::as_str) {
                match kind {
                    "stream.start" => {
                        room.streams.insert(
                            sid.to_owned(),
                            StreamMeta {
                                start: out.clone(),
                                config: None,
                            },
                        );
                    }
                    "stream.stop" => {
                        room.streams.remove(sid);
                    }
                    _ => {
                        if let Some(m) = room.streams.get_mut(sid) {
                            m.config = Some(out.clone());
                        }
                    }
                }
            }
            room.broadcast_raw(&out, Some(me));
        }
        "stream.stats" => {
            let host = room.host_id.clone();
            room.send_to_raw(&host, &out);
        }
        // Everything else (node.health, latency.*, layout.*, ...) is not served
        // by the LAN relay yet. Ignored rather than errored: the web client
        // turns any `error` frame into a visible failure.
        _ => {}
    }
}

fn on_disconnect(sh: &Arc<Shared>, conn_id: u64, me: Option<&str>) {
    let Some(node_id) = me else { return };
    let (host_gen, grace) = {
        let mut guard = sh.room.lock().unwrap();
        let Some(room) = guard.as_mut() else { return };
        // A resumed or replaced connection owns this node now.
        if room.clients.get(node_id).map(|c| c.conn_id) != Some(conn_id) {
            return;
        }
        let Some(client) = room.clients.remove(node_id) else {
            return;
        };
        room.park(&client, sh.cfg.resume_grace);
        room.broadcast(
            &json!({"v": PROTOCOL_VERSION, "type": "presence.delta", "removed": [node_id]}),
            None,
        );
        if client.role != "host" {
            return;
        }
        room.host_gen += 1;
        (room.host_gen, sh.cfg.resume_grace)
    };
    let sh = sh.clone();
    tokio::spawn(async move {
        tokio::time::sleep(grace).await;
        let gone = sh
            .room
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|r| r.host_gen == host_gen && !r.clients.contains_key(&r.host_id));
        if gone {
            close_room(&sh, "host_left");
            sh.shutdown.send_replace(true);
        }
    });
}
