//! The transport under a relay connection. `handle_socket` only talks to this
//! abstraction, so a WebSocket and a Bluetooth link run the same protocol.

use axum::extract::ws::{Message, WebSocket};
use futures_util::future::BoxFuture;
use futures_util::{FutureExt, SinkExt, StreamExt};
use tokio::sync::mpsc;

/// What a link carries. Identical to a WebSocket's text and binary messages.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkMessage {
    Text(String),
    Binary(Vec<u8>),
    /// Orderly close request (when sent) or close notice (when received).
    Close,
}

/// How a node is connected; the relay picks the audio stream per kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LinkKind {
    WebSocket,
    Bluetooth,
}

#[derive(Debug, thiserror::Error)]
#[error("link closed")]
pub struct LinkClosed;

/// Write half.
pub trait LinkSink: Send + 'static {
    fn send(&mut self, m: LinkMessage) -> BoxFuture<'_, Result<(), LinkClosed>>;
    fn close(&mut self) -> BoxFuture<'_, ()>;
}

/// Read half. `None` means the link is gone (closed or errored).
pub trait LinkStream: Send + 'static {
    fn recv(&mut self) -> BoxFuture<'_, Option<LinkMessage>>;
}

/// One accepted connection.
pub trait Link: Send + 'static {
    fn kind(&self) -> LinkKind;
    fn split(self: Box<Self>) -> (Box<dyn LinkSink>, Box<dyn LinkStream>);
}

// ───────────────────────── WebSocket ─────────────────────────

pub(crate) struct WsLink(pub WebSocket);

struct WsSink(futures_util::stream::SplitSink<WebSocket, Message>);
struct WsStream(futures_util::stream::SplitStream<WebSocket>);

impl Link for WsLink {
    fn kind(&self) -> LinkKind {
        LinkKind::WebSocket
    }
    fn split(self: Box<Self>) -> (Box<dyn LinkSink>, Box<dyn LinkStream>) {
        let (sink, stream) = self.0.split();
        (Box::new(WsSink(sink)), Box::new(WsStream(stream)))
    }
}

impl LinkSink for WsSink {
    fn send(&mut self, m: LinkMessage) -> BoxFuture<'_, Result<(), LinkClosed>> {
        let m = match m {
            LinkMessage::Text(t) => Message::Text(t),
            LinkMessage::Binary(b) => Message::Binary(b),
            LinkMessage::Close => Message::Close(None),
        };
        async move { self.0.send(m).await.map_err(|_| LinkClosed) }.boxed()
    }
    fn close(&mut self) -> BoxFuture<'_, ()> {
        async move {
            let _ = self.0.close().await;
        }
        .boxed()
    }
}

impl LinkStream for WsStream {
    fn recv(&mut self) -> BoxFuture<'_, Option<LinkMessage>> {
        async move {
            loop {
                match self.0.next().await {
                    Some(Ok(Message::Text(t))) => return Some(LinkMessage::Text(t)),
                    Some(Ok(Message::Binary(b))) => return Some(LinkMessage::Binary(b)),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                    _ => return None,
                }
            }
        }
        .boxed()
    }
}

// ───────────────────────── in-memory mock ─────────────────────────

/// The relay's end of an in-memory link.
pub struct MockLink {
    kind: LinkKind,
    to_peer: mpsc::UnboundedSender<LinkMessage>,
    from_peer: mpsc::UnboundedReceiver<LinkMessage>,
}

/// The test's (or a Bluetooth backend's) end of a [`MockLink`].
pub struct MockPeer {
    to_relay: Option<mpsc::UnboundedSender<LinkMessage>>,
    from_relay: mpsc::UnboundedReceiver<LinkMessage>,
}

impl MockLink {
    pub fn pair(kind: LinkKind) -> (MockLink, MockPeer) {
        let (to_peer, from_relay) = mpsc::unbounded_channel();
        let (to_relay, from_peer) = mpsc::unbounded_channel();
        (
            MockLink {
                kind,
                to_peer,
                from_peer,
            },
            MockPeer {
                to_relay: Some(to_relay),
                from_relay,
            },
        )
    }
}

impl MockPeer {
    pub fn send(&self, m: LinkMessage) {
        if let Some(tx) = &self.to_relay {
            let _ = tx.send(m);
        }
    }

    /// Next message from the relay; `None` once the relay dropped its end.
    pub async fn recv(&mut self) -> Option<LinkMessage> {
        self.from_relay.recv().await
    }

    /// Hang up: the relay sees the link end.
    pub fn close(&mut self) {
        self.to_relay = None;
    }
}

struct MockSink(mpsc::UnboundedSender<LinkMessage>);
struct MockStream(mpsc::UnboundedReceiver<LinkMessage>);

impl Link for MockLink {
    fn kind(&self) -> LinkKind {
        self.kind
    }
    fn split(self: Box<Self>) -> (Box<dyn LinkSink>, Box<dyn LinkStream>) {
        (
            Box::new(MockSink(self.to_peer)),
            Box::new(MockStream(self.from_peer)),
        )
    }
}

impl LinkSink for MockSink {
    fn send(&mut self, m: LinkMessage) -> BoxFuture<'_, Result<(), LinkClosed>> {
        let r = self.0.send(m).map_err(|_| LinkClosed);
        async move { r }.boxed()
    }
    fn close(&mut self) -> BoxFuture<'_, ()> {
        let _ = self.0.send(LinkMessage::Close);
        async {}.boxed()
    }
}

impl LinkStream for MockStream {
    fn recv(&mut self) -> BoxFuture<'_, Option<LinkMessage>> {
        async move {
            match self.0.recv().await {
                Some(LinkMessage::Close) | None => None,
                m => m,
            }
        }
        .boxed()
    }
}
