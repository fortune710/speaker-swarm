//! The per-OS Bluetooth surface. Real backends implement [`BtLinkApi`]; tests use
//! [`MockBtLinkApi`].

use crate::frame::{encode, Frame, FrameDecoder, FrameKind};
use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, Mutex as AsyncMutex};

#[derive(Debug, thiserror::Error, PartialEq, Eq, Clone)]
pub enum BtError {
    /// This OS backend is not implemented (or Bluetooth is unavailable).
    #[error("unsupported: {0}")]
    Unsupported(String),
    #[error("bluetooth failed: {0}")]
    Failed(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkTransport {
    L2cap,
    Gatt,
}

/// An advertisement heard while scanning.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sighting {
    pub service_uuid: String,
    pub rssi: i16,
}

pub trait BtWrite: Send + 'static {
    /// One write of at most `mtu` bytes.
    fn write(&mut self, chunk: Vec<u8>) -> BoxFuture<'_, Result<(), BtError>>;
    fn close(&mut self) -> BoxFuture<'_, ()>;
}

pub trait BtRead: Send + 'static {
    /// The next chunk the central sent; `None` once the link is gone.
    fn read(&mut self) -> BoxFuture<'_, Option<Vec<u8>>>;
}

/// One connected central.
pub trait BtLinkConn: Send + 'static {
    fn id(&self) -> String;
    fn transport(&self) -> LinkTransport;
    /// Largest single write/notification payload.
    fn mtu(&self) -> usize;
    fn split(self: Box<Self>) -> (Box<dyn BtWrite>, Box<dyn BtRead>);
}

pub trait BtLinkApi: Send + Sync + 'static {
    /// Advertise `service_uuid` (see `ids::advert_uuid`) and expose the GATT service
    /// whose PSM characteristic reads `psm` (0 = GATT only).
    fn start_advertising(&self, service_uuid: &str, psm: u16) -> Result<(), BtError>;
    fn stop_advertising(&self);
    /// The next central that connected; `None` when the API shut down.
    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn BtLinkConn>>>;
    fn start_scan(&self) -> Result<(), BtError>;
    fn stop_scan(&self);
    /// The next advertisement heard while scanning.
    fn next_sighting(&self) -> BoxFuture<'_, Option<Sighting>>;
    /// False for a backend that cannot work (so the UI can disable Bluetooth rooms).
    fn supported(&self) -> bool {
        true
    }
}

// ───────────────────────── mock ─────────────────────────

#[derive(Default)]
struct MockState {
    advertising: Option<(String, u16)>,
    scanning: bool,
    start_error: Option<BtError>,
    /// Make `start_advertising` take this long, like a real radio waiting for its state.
    start_delay: Option<std::time::Duration>,
}

/// In-memory Bluetooth: tests play the centrals and the radio environment.
#[derive(Clone)]
pub struct MockBtLinkApi {
    state: Arc<Mutex<MockState>>,
    incoming_tx: mpsc::UnboundedSender<Box<dyn BtLinkConn>>,
    incoming_rx: Arc<AsyncMutex<mpsc::UnboundedReceiver<Box<dyn BtLinkConn>>>>,
    sight_tx: mpsc::UnboundedSender<Sighting>,
    sight_rx: Arc<AsyncMutex<mpsc::UnboundedReceiver<Sighting>>>,
}

impl Default for MockBtLinkApi {
    fn default() -> Self {
        Self::new()
    }
}

impl MockBtLinkApi {
    pub fn new() -> Self {
        let (incoming_tx, incoming_rx) = mpsc::unbounded_channel();
        let (sight_tx, sight_rx) = mpsc::unbounded_channel();
        Self {
            state: Arc::default(),
            incoming_tx,
            incoming_rx: Arc::new(AsyncMutex::new(incoming_rx)),
            sight_tx,
            sight_rx: Arc::new(AsyncMutex::new(sight_rx)),
        }
    }

    /// What is currently advertised: `(service uuid, psm)`.
    pub fn advertising(&self) -> Option<(String, u16)> {
        self.state.lock().unwrap().advertising.clone()
    }

    pub fn is_scanning(&self) -> bool {
        self.state.lock().unwrap().scanning
    }

    /// Make every `start_advertising` block for `d` (to exercise overlapping starts).
    pub fn set_start_delay(&self, d: std::time::Duration) {
        self.state.lock().unwrap().start_delay = Some(d);
    }

    /// Make the next `start_advertising` / `start_scan` fail.
    pub fn fail_next_start(&self, e: BtError) {
        self.state.lock().unwrap().start_error = Some(e);
    }

    /// A central connects with the given transport and MTU.
    pub fn connect(&self, transport: LinkTransport, mtu: usize) -> MockCentral {
        let (to_host, from_central) = mpsc::unbounded_channel();
        let (to_central, from_host) = mpsc::unbounded_channel();
        let conn = MockConn {
            id: format!("mock-{}", rand_id()),
            transport,
            mtu,
            to_central,
            from_central,
        };
        let _ = self.incoming_tx.send(Box::new(conn));
        MockCentral {
            mtu,
            to_host: Some(to_host),
            from_host,
            decoder: FrameDecoder::new(),
            pending: Vec::new(),
        }
    }

    /// A scanner hears an advertisement.
    pub fn sight(&self, service_uuid: &str, rssi: i16) {
        let _ = self.sight_tx.send(Sighting {
            service_uuid: service_uuid.to_owned(),
            rssi,
        });
    }
}

fn rand_id() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(1);
    N.fetch_add(1, Ordering::Relaxed)
}

impl BtLinkApi for MockBtLinkApi {
    fn start_advertising(&self, service_uuid: &str, psm: u16) -> Result<(), BtError> {
        let delay = self.state.lock().unwrap().start_delay;
        if let Some(d) = delay {
            std::thread::sleep(d);
        }
        let mut s = self.state.lock().unwrap();
        if let Some(e) = s.start_error.take() {
            return Err(e);
        }
        s.advertising = Some((service_uuid.to_owned(), psm));
        Ok(())
    }

    fn stop_advertising(&self) {
        self.state.lock().unwrap().advertising = None;
    }

    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn BtLinkConn>>> {
        async move { self.incoming_rx.lock().await.recv().await }.boxed()
    }

    fn start_scan(&self) -> Result<(), BtError> {
        let mut s = self.state.lock().unwrap();
        if let Some(e) = s.start_error.take() {
            return Err(e);
        }
        s.scanning = true;
        Ok(())
    }

    fn stop_scan(&self) {
        self.state.lock().unwrap().scanning = false;
    }

    fn next_sighting(&self) -> BoxFuture<'_, Option<Sighting>> {
        async move { self.sight_rx.lock().await.recv().await }.boxed()
    }
}

struct MockConn {
    id: String,
    transport: LinkTransport,
    mtu: usize,
    to_central: mpsc::UnboundedSender<Vec<u8>>,
    from_central: mpsc::UnboundedReceiver<Vec<u8>>,
}

struct MockWrite(mpsc::UnboundedSender<Vec<u8>>, usize);
struct MockRead(mpsc::UnboundedReceiver<Vec<u8>>);

impl BtLinkConn for MockConn {
    fn id(&self) -> String {
        self.id.clone()
    }
    fn transport(&self) -> LinkTransport {
        self.transport
    }
    fn mtu(&self) -> usize {
        self.mtu
    }
    fn split(self: Box<Self>) -> (Box<dyn BtWrite>, Box<dyn BtRead>) {
        (
            Box::new(MockWrite(self.to_central, self.mtu)),
            Box::new(MockRead(self.from_central)),
        )
    }
}

impl BtWrite for MockWrite {
    fn write(&mut self, chunk: Vec<u8>) -> BoxFuture<'_, Result<(), BtError>> {
        // A real radio rejects writes over the MTU; so does the mock.
        let r = if chunk.len() > self.1 {
            Err(BtError::Failed(format!(
                "write of {} bytes exceeds MTU {}",
                chunk.len(),
                self.1
            )))
        } else {
            self.0
                .send(chunk)
                .map_err(|_| BtError::Failed("central gone".into()))
        };
        async move { r }.boxed()
    }
    fn close(&mut self) -> BoxFuture<'_, ()> {
        // Dropping the sender (with the sink) is what ends the central's read.
        async {}.boxed()
    }
}

impl BtRead for MockRead {
    fn read(&mut self) -> BoxFuture<'_, Option<Vec<u8>>> {
        async move { self.0.recv().await }.boxed()
    }
}

/// The central's end: encodes frames, splits them at its MTU, reassembles replies.
pub struct MockCentral {
    mtu: usize,
    to_host: Option<mpsc::UnboundedSender<Vec<u8>>>,
    from_host: mpsc::UnboundedReceiver<Vec<u8>>,
    decoder: FrameDecoder,
    pending: Vec<Frame>,
}

impl MockCentral {
    pub fn send_text(&self, s: &str) {
        self.send_frame(&Frame {
            kind: FrameKind::Text,
            payload: s.as_bytes().to_vec(),
        });
    }

    pub fn send_binary(&self, b: &[u8]) {
        self.send_frame(&Frame {
            kind: FrameKind::Binary,
            payload: b.to_vec(),
        });
    }

    pub fn send_frame(&self, f: &Frame) {
        let bytes = encode(f).expect("encodable frame");
        self.send_raw(&bytes);
    }

    /// Split at the MTU and write, as a real central would.
    pub fn send_raw(&self, bytes: &[u8]) {
        if let Some(tx) = &self.to_host {
            for c in bytes.chunks(self.mtu) {
                let _ = tx.send(c.to_vec());
            }
        }
    }

    /// Hang up.
    pub fn disconnect(&mut self) {
        self.to_host = None;
    }

    /// The next complete frame the host sent; `None` once the host closed the link.
    pub async fn recv_frame(&mut self) -> Option<Frame> {
        loop {
            if !self.pending.is_empty() {
                return Some(self.pending.remove(0));
            }
            let chunk = self.from_host.recv().await?;
            self.pending = self.decoder.push(&chunk).ok()?;
        }
    }
}
