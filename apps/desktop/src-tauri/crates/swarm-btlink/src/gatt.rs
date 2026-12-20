//! Radio-independent core of a GATT-only peripheral (ADR 0005, "GATT rx/tx").
//!
//! A backend (CoreBluetooth today) reports radio events to a [`GattServer`]
//! (`subscribed`, `written`, `unsubscribed`, `ready`) and implements
//! [`GattRadio`] to notify a central. The server turns each subscribed central
//! into a [`BtLinkConn`] and applies the radio's back-pressure (a notify the
//! radio cannot take yet waits for `ready`). Nothing here touches Bluetooth, so
//! it is tested on every OS with a fake radio.

use crate::api::{BtError, BtLinkConn, BtRead, BtWrite, LinkTransport};
use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, Notify};

/// What the server needs from the OS.
pub trait GattRadio: Send + Sync + 'static {
    /// Largest notification payload for this central right now.
    fn mtu(&self, central: &str) -> usize;
    /// Try to notify `data`; `false` means the radio queue is full (wait for `ready`).
    fn notify(&self, central: &str, data: &[u8]) -> bool;
}

struct Central {
    to_reader: mpsc::UnboundedSender<Vec<u8>>,
    closed: Arc<std::sync::atomic::AtomicBool>,
}

pub struct GattServer {
    radio: Arc<dyn GattRadio>,
    centrals: Mutex<HashMap<String, Central>>,
    ready: Arc<Notify>,
    incoming: mpsc::UnboundedSender<Box<dyn BtLinkConn>>,
}

impl GattServer {
    /// Returns the server and the stream of newly connected centrals.
    pub fn new(
        radio: Arc<dyn GattRadio>,
    ) -> (
        Arc<GattServer>,
        mpsc::UnboundedReceiver<Box<dyn BtLinkConn>>,
    ) {
        let (incoming, rx) = mpsc::unbounded_channel();
        (
            Arc::new(GattServer {
                radio,
                centrals: Mutex::new(HashMap::new()),
                ready: Arc::new(Notify::new()),
                incoming,
            }),
            rx,
        )
    }

    /// A central subscribed to the tx characteristic (or wrote first): it is now a link.
    pub fn subscribed(self: &Arc<Self>, central: &str) {
        self.ensure(central);
    }

    /// A central wrote a chunk to the rx characteristic.
    pub fn written(self: &Arc<Self>, central: &str, data: &[u8]) {
        self.ensure(central);
        if let Some(c) = self.centrals.lock().unwrap().get(central) {
            let _ = c.to_reader.send(data.to_vec());
        }
    }

    /// The central went away (unsubscribed or disconnected).
    pub fn unsubscribed(&self, central: &str) {
        if let Some(c) = self.centrals.lock().unwrap().remove(central) {
            c.closed.store(true, std::sync::atomic::Ordering::SeqCst);
            // Dropping `to_reader` ends the read side.
        }
        self.ready.notify_waiters();
    }

    /// The radio can take notifications again.
    pub fn ready(&self) {
        self.ready.notify_waiters();
    }

    /// Drop every link (advertising stopped).
    pub fn shutdown(&self) {
        let all: Vec<String> = self.centrals.lock().unwrap().keys().cloned().collect();
        for c in all {
            self.unsubscribed(&c);
        }
    }

    fn ensure(self: &Arc<Self>, central: &str) {
        let mut map = self.centrals.lock().unwrap();
        if map.contains_key(central) {
            return;
        }
        let (to_reader, from_central) = mpsc::unbounded_channel();
        let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        map.insert(
            central.to_owned(),
            Central {
                to_reader,
                closed: closed.clone(),
            },
        );
        drop(map);
        let conn = GattConn {
            id: central.to_owned(),
            server: self.clone(),
            from_central,
            closed,
        };
        let _ = self.incoming.send(Box::new(conn));
    }
}

struct GattConn {
    id: String,
    server: Arc<GattServer>,
    from_central: mpsc::UnboundedReceiver<Vec<u8>>,
    closed: Arc<std::sync::atomic::AtomicBool>,
}

struct GattWrite {
    id: String,
    server: Arc<GattServer>,
    closed: Arc<std::sync::atomic::AtomicBool>,
}

struct GattRead(mpsc::UnboundedReceiver<Vec<u8>>);

impl BtLinkConn for GattConn {
    fn id(&self) -> String {
        self.id.clone()
    }
    fn transport(&self) -> LinkTransport {
        LinkTransport::Gatt
    }
    fn mtu(&self) -> usize {
        self.server.radio.mtu(&self.id).max(1)
    }
    fn split(self: Box<Self>) -> (Box<dyn BtWrite>, Box<dyn BtRead>) {
        (
            Box::new(GattWrite {
                id: self.id,
                server: self.server,
                closed: self.closed,
            }),
            Box::new(GattRead(self.from_central)),
        )
    }
}

impl BtWrite for GattWrite {
    fn write(&mut self, chunk: Vec<u8>) -> BoxFuture<'_, Result<(), BtError>> {
        async move {
            let mtu = self.server.radio.mtu(&self.id).max(1);
            if chunk.len() > mtu {
                return Err(BtError::Failed(format!(
                    "write of {} bytes exceeds MTU {mtu}",
                    chunk.len()
                )));
            }
            loop {
                if self.closed.load(std::sync::atomic::Ordering::SeqCst) {
                    return Err(BtError::Failed("central gone".into()));
                }
                // Register for the wake-up before trying, so a `ready` between the
                // failed notify and the await cannot be missed.
                let waiter = self.server.ready.notified();
                tokio::pin!(waiter);
                waiter.as_mut().enable();
                if self.server.radio.notify(&self.id, &chunk) {
                    return Ok(());
                }
                waiter.await;
            }
        }
        .boxed()
    }

    fn close(&mut self) -> BoxFuture<'_, ()> {
        // A peripheral cannot hang up on a central; end our side of the link.
        self.closed.store(true, std::sync::atomic::Ordering::SeqCst);
        self.server.unsubscribed(&self.id);
        async {}.boxed()
    }
}

impl BtRead for GattRead {
    fn read(&mut self) -> BoxFuture<'_, Option<Vec<u8>>> {
        async move { self.0.recv().await }.boxed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    struct FakeRadio {
        mtu: usize,
        sent: Mutex<Vec<(String, Vec<u8>)>>,
        full: AtomicBool,
        attempts: AtomicUsize,
    }

    impl FakeRadio {
        fn new(mtu: usize) -> Arc<Self> {
            Arc::new(Self {
                mtu,
                sent: Mutex::default(),
                full: AtomicBool::new(false),
                attempts: AtomicUsize::new(0),
            })
        }
    }

    impl GattRadio for FakeRadio {
        fn mtu(&self, _c: &str) -> usize {
            self.mtu
        }
        fn notify(&self, c: &str, d: &[u8]) -> bool {
            self.attempts.fetch_add(1, Ordering::SeqCst);
            if self.full.load(Ordering::SeqCst) {
                return false;
            }
            self.sent.lock().unwrap().push((c.to_owned(), d.to_vec()));
            true
        }
    }

    #[tokio::test]
    async fn a_subscribed_central_becomes_a_gatt_link_with_the_radio_mtu() {
        let radio = FakeRadio::new(182);
        let (srv, mut rx) = GattServer::new(radio);
        srv.subscribed("A");
        let conn = rx.recv().await.unwrap();
        assert_eq!(conn.id(), "A");
        assert_eq!(conn.transport(), LinkTransport::Gatt);
        assert_eq!(conn.mtu(), 182);
    }

    #[tokio::test]
    async fn subscribing_twice_is_one_link() {
        let (srv, mut rx) = GattServer::new(FakeRadio::new(20));
        srv.subscribed("A");
        srv.subscribed("A");
        srv.written("A", b"x");
        rx.recv().await.unwrap();
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_write_before_subscribing_still_opens_the_link() {
        let (srv, mut rx) = GattServer::new(FakeRadio::new(20));
        srv.written("A", b"hello");
        let conn = rx.recv().await.unwrap();
        let (_w, mut r) = conn.split();
        assert_eq!(r.read().await.unwrap(), b"hello");
    }

    #[tokio::test]
    async fn writes_arrive_in_order_and_unsubscribe_ends_the_read() {
        let (srv, mut rx) = GattServer::new(FakeRadio::new(20));
        srv.subscribed("A");
        let (_w, mut r) = rx.recv().await.unwrap().split();
        srv.written("A", b"one");
        srv.written("A", b"two");
        srv.unsubscribed("A");
        assert_eq!(r.read().await.unwrap(), b"one");
        assert_eq!(r.read().await.unwrap(), b"two");
        assert_eq!(r.read().await, None);
    }

    #[tokio::test]
    async fn centrals_are_isolated_from_each_other() {
        let radio = FakeRadio::new(20);
        let (srv, mut rx) = GattServer::new(radio.clone());
        srv.subscribed("A");
        srv.subscribed("B");
        let (mut wa, mut ra) = rx.recv().await.unwrap().split();
        let (_wb, mut rb) = rx.recv().await.unwrap().split();
        srv.written("B", b"for-b");
        srv.written("A", b"for-a");
        assert_eq!(ra.read().await.unwrap(), b"for-a");
        assert_eq!(rb.read().await.unwrap(), b"for-b");
        wa.write(b"to-a".to_vec()).await.unwrap();
        assert_eq!(
            radio.sent.lock().unwrap()[0],
            ("A".to_owned(), b"to-a".to_vec())
        );
    }

    #[tokio::test]
    async fn a_write_over_the_mtu_is_rejected() {
        let (srv, mut rx) = GattServer::new(FakeRadio::new(4));
        srv.subscribed("A");
        let (mut w, _r) = rx.recv().await.unwrap().split();
        assert!(w.write(vec![0; 5]).await.is_err());
        assert!(w.write(vec![0; 4]).await.is_ok());
    }

    #[tokio::test]
    async fn a_full_radio_queue_waits_for_ready_and_keeps_order() {
        let radio = FakeRadio::new(20);
        let (srv, mut rx) = GattServer::new(radio.clone());
        srv.subscribed("A");
        let (mut w, _r) = rx.recv().await.unwrap().split();
        radio.full.store(true, Ordering::SeqCst);
        let task = tokio::spawn(async move {
            w.write(b"first".to_vec()).await.unwrap();
            w.write(b"second".to_vec()).await.unwrap();
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            radio.sent.lock().unwrap().is_empty(),
            "nothing goes out while full"
        );
        assert!(!task.is_finished());
        radio.full.store(false, Ordering::SeqCst);
        srv.ready();
        task.await.unwrap();
        let sent: Vec<_> = radio
            .sent
            .lock()
            .unwrap()
            .iter()
            .map(|(_, d)| d.clone())
            .collect();
        assert_eq!(sent, vec![b"first".to_vec(), b"second".to_vec()]);
    }

    #[tokio::test]
    async fn a_write_waiting_on_a_full_radio_fails_when_the_central_leaves() {
        let radio = FakeRadio::new(20);
        let (srv, mut rx) = GattServer::new(radio.clone());
        srv.subscribed("A");
        let (mut w, _r) = rx.recv().await.unwrap().split();
        radio.full.store(true, Ordering::SeqCst);
        let task = tokio::spawn(async move { w.write(b"x".to_vec()).await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        srv.unsubscribed("A");
        assert!(task.await.unwrap().is_err());
    }

    #[tokio::test]
    async fn closing_ends_our_side_and_a_resubscribe_is_a_new_link() {
        let (srv, mut rx) = GattServer::new(FakeRadio::new(20));
        srv.subscribed("A");
        let (mut w, mut r) = rx.recv().await.unwrap().split();
        w.close().await;
        assert_eq!(r.read().await, None);
        assert!(w.write(b"x".to_vec()).await.is_err());
        srv.subscribed("A");
        assert_eq!(rx.recv().await.unwrap().id(), "A");
    }

    #[tokio::test]
    async fn shutdown_drops_every_link() {
        let (srv, mut rx) = GattServer::new(FakeRadio::new(20));
        srv.subscribed("A");
        srv.subscribed("B");
        let (_wa, mut ra) = rx.recv().await.unwrap().split();
        let (_wb, mut rb) = rx.recv().await.unwrap().split();
        srv.shutdown();
        assert_eq!(ra.read().await, None);
        assert_eq!(rb.read().await, None);
    }
}
