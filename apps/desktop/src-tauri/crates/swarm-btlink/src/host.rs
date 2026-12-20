//! Accepts Bluetooth links and hands each to the relay as a `Link`.

use crate::api::{BtError, BtLinkApi, BtLinkConn, BtRead, BtWrite};
use crate::frame::{encode, Frame, FrameDecoder, FrameKind};
use crate::ids::{advert_uuid, AdvertMode};
use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use swarm_relay::{Link, LinkClosed, LinkKind, LinkMessage, LinkSink, LinkStream};
use tokio::sync::watch;

#[derive(Clone, Debug)]
pub struct BtHostConfig {
    pub code: String,
    pub mode: AdvertMode,
    /// L2CAP PSM published in the PSM characteristic; 0 = GATT only.
    pub psm: u16,
    pub max_links: usize,
}

impl BtHostConfig {
    pub const DEFAULT_MAX_LINKS: usize = 5;
}

struct Inner {
    api: Arc<dyn BtLinkApi>,
    running: AtomicBool,
    links: AtomicUsize,
    stop: watch::Sender<bool>,
}

impl Inner {
    fn stop(&self) {
        if self.running.swap(false, Ordering::SeqCst) {
            self.api.stop_advertising();
            self.stop.send_replace(true);
        }
    }
}

/// Holds one link slot until both halves of the link are dropped.
struct Slot(Arc<Inner>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.links.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct BtHost {
    inner: Arc<Inner>,
}

impl BtHost {
    /// Advertises and serves links until `stop()` or until `until` resolves
    /// (pass the relay's `stopped()` so the advert ends with the room).
    /// Must be called inside a tokio runtime.
    pub fn start(
        api: Arc<dyn BtLinkApi>,
        cfg: BtHostConfig,
        attach: impl Fn(Box<dyn Link>) + Send + Sync + 'static,
        until: impl std::future::Future<Output = ()> + Send + 'static,
    ) -> Result<BtHost, BtError> {
        api.start_advertising(&advert_uuid(&cfg.code, cfg.mode), cfg.psm)?;
        let (stop, mut stop_rx) = watch::channel(false);
        let inner = Arc::new(Inner {
            api,
            running: AtomicBool::new(true),
            links: AtomicUsize::new(0),
            stop,
        });
        let task = inner.clone();
        let max = cfg.max_links;
        tokio::spawn(async move {
            tokio::pin!(until);
            loop {
                let conn = tokio::select! {
                    _ = stop_rx.wait_for(|s| *s) => break,
                    _ = &mut until => break,
                    c = task.api.accept() => match c {
                        Some(c) => c,
                        None => break,
                    },
                };
                if task.links.load(Ordering::SeqCst) >= max {
                    // Over the limit: refuse by closing straight away.
                    let (mut w, r) = conn.split();
                    w.close().await;
                    drop((w, r));
                    continue;
                }
                task.links.fetch_add(1, Ordering::SeqCst);
                let slot = Arc::new(Slot(task.clone()));
                attach(Box::new(BtLink::new(conn, slot)));
            }
            task.stop();
        });
        Ok(BtHost { inner })
    }

    pub fn active_links(&self) -> usize {
        self.inner.links.load(Ordering::SeqCst)
    }

    pub fn is_running(&self) -> bool {
        self.inner.running.load(Ordering::SeqCst)
    }

    /// Idempotent. Stops advertising and accepting. Links already handed to the
    /// relay stay until the relay closes them.
    pub fn stop(&self) {
        self.inner.stop();
    }
}

impl Drop for BtHost {
    fn drop(&mut self) {
        self.inner.stop();
    }
}

// ───────────────────────── Link adapter ─────────────────────────

struct BtLink {
    conn: Box<dyn BtLinkConn>,
    slot: Arc<Slot>,
}

impl BtLink {
    fn new(conn: Box<dyn BtLinkConn>, slot: Arc<Slot>) -> Self {
        Self { conn, slot }
    }
}

struct BtSink {
    w: Box<dyn BtWrite>,
    mtu: usize,
    _slot: Arc<Slot>,
}

struct BtStream {
    r: Box<dyn BtRead>,
    decoder: FrameDecoder,
    pending: VecDeque<Frame>,
    _slot: Arc<Slot>,
}

impl Link for BtLink {
    fn kind(&self) -> LinkKind {
        LinkKind::Bluetooth
    }

    fn split(self: Box<Self>) -> (Box<dyn LinkSink>, Box<dyn LinkStream>) {
        let mtu = self.conn.mtu().max(1);
        let (w, r) = self.conn.split();
        (
            Box::new(BtSink {
                w,
                mtu,
                _slot: self.slot.clone(),
            }),
            Box::new(BtStream {
                r,
                decoder: FrameDecoder::new(),
                pending: VecDeque::new(),
                _slot: self.slot,
            }),
        )
    }
}

impl LinkSink for BtSink {
    fn send(&mut self, m: LinkMessage) -> BoxFuture<'_, Result<(), LinkClosed>> {
        async move {
            let frame = match m {
                LinkMessage::Text(t) => Frame {
                    kind: FrameKind::Text,
                    payload: t.into_bytes(),
                },
                LinkMessage::Binary(b) => Frame {
                    kind: FrameKind::Binary,
                    payload: b,
                },
                LinkMessage::Close => {
                    self.w.close().await;
                    return Ok(());
                }
            };
            // An unencodable (oversize) message cannot be sent on this link.
            let bytes = encode(&frame).map_err(|_| LinkClosed)?;
            for chunk in bytes.chunks(self.mtu) {
                self.w.write(chunk.to_vec()).await.map_err(|_| LinkClosed)?;
            }
            Ok(())
        }
        .boxed()
    }

    fn close(&mut self) -> BoxFuture<'_, ()> {
        self.w.close()
    }
}

impl LinkStream for BtStream {
    fn recv(&mut self) -> BoxFuture<'_, Option<LinkMessage>> {
        async move {
            loop {
                if let Some(f) = self.pending.pop_front() {
                    return match f.kind {
                        FrameKind::Binary => Some(LinkMessage::Binary(f.payload)),
                        FrameKind::Text => String::from_utf8(f.payload).ok().map(LinkMessage::Text),
                    };
                }
                let chunk = self.r.read().await?;
                // A malformed stream cannot be resynchronised: end the link.
                self.pending = self.decoder.push(&chunk).ok()?.into();
            }
        }
        .boxed()
    }
}
