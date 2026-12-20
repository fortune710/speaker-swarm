//! macOS backend: a GATT-only peripheral over CoreBluetooth `CBPeripheralManager`.
//!
//! **Not verified on hardware.** It compiles and the radio-independent core
//! ([`crate::gatt`]) is unit-tested, but nothing here has been run against a phone.
//! Scope: advertises the room's service UUID, serves the ADR 0005 GATT service
//! with PSM `0` (L2CAP is not published), and turns each subscribed central into a
//! link. Scanning is not implemented.

use crate::advert::AdvertGate;
use crate::api::{BtError, BtLinkApi, BtLinkConn, Sighting};
use crate::gatt::{GattRadio, GattServer};
use crate::ids::{
    GATT_RX_CHARACTERISTIC_UUID, GATT_SERVICE_UUID, GATT_TX_CHARACTERISTIC_UUID,
    PSM_CHARACTERISTIC_UUID,
};
use crate::trace;
use dispatch2::{DispatchQueue, DispatchRetained};
use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::Message;
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_core_bluetooth::{
    CBATTRequest, CBAdvertisementDataServiceUUIDsKey, CBAttributePermissions, CBCentral,
    CBCharacteristic, CBCharacteristicProperties, CBManagerState, CBMutableCharacteristic,
    CBMutableService, CBPeripheralManager, CBPeripheralManagerDelegate, CBService, CBUUID,
};
use objc2_foundation::{NSArray, NSData, NSDictionary, NSError, NSString};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, Mutex as AsyncMutex};

/// CoreBluetooth objects are used only on the serial queue (every call is dispatched
/// onto it), which is what makes moving them between threads sound.
struct OnQueue<T>(T);
unsafe impl<T> Send for OnQueue<T> {}
unsafe impl<T> Sync for OnQueue<T> {}

type SubscribedCentral = (OnQueue<Retained<CBCentral>>, usize);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Phase {
    Unknown,
    Ready,
    Blocked(&'static str),
}

struct Shared {
    server: Mutex<Option<Arc<GattServer>>>,
    phase: Mutex<Phase>,
    phase_cv: Condvar,
    /// What to advertise and when the radio and service allow it.
    gate: Mutex<AdvertGate>,
    /// subscribed centrals, with the MTU they reported.
    centrals: Mutex<HashMap<String, SubscribedCentral>>,
    manager: Mutex<Option<OnQueue<Retained<CBPeripheralManager>>>>,
    tx_char: Mutex<Option<OnQueue<Retained<CBMutableCharacteristic>>>>,
    /// The GATT service is registered with the current radio power cycle.
    service_registered: Mutex<bool>,
}

impl Shared {
    fn set_phase(&self, p: Phase) {
        *self.phase.lock().unwrap() = p;
        self.phase_cv.notify_all();
    }
}

fn cbuuid(s: &str) -> Retained<CBUUID> {
    unsafe { CBUUID::UUIDWithString(&NSString::from_str(s)) }
}

fn central_id(c: &CBCentral) -> String {
    unsafe { c.identifier() }.UUIDString().to_string()
}

pub struct Ivars {
    shared: Arc<Shared>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "SwarmBtPeripheralDelegate"]
    #[ivars = Ivars]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl CBPeripheralManagerDelegate for Delegate {
        #[unsafe(method(peripheralManagerDidUpdateState:))]
        unsafe fn did_update_state(&self, p: &CBPeripheralManager) {
            let shared = &self.ivars().shared;
            let state = unsafe { p.state() };
            trace(&format!("state changed: {state:?}"));
            if state == CBManagerState::PoweredOn {
                shared.set_phase(Phase::Ready);
                let go = shared.gate.lock().unwrap().radio(true);
                add_service(shared, p);
                if let Some(uuid) = go {
                    begin_advert(p, &uuid);
                }
            } else {
                shared.gate.lock().unwrap().radio(false);
                *shared.service_registered.lock().unwrap() = false;
                *shared.tx_char.lock().unwrap() = None;
                shared.set_phase(Phase::Blocked(match state {
                    CBManagerState::PoweredOff => "Bluetooth is turned off",
                    CBManagerState::Unauthorized => {
                        "Bluetooth permission was denied for this app (System Settings > Privacy & Security > Bluetooth)"
                    }
                    CBManagerState::Unsupported => "this Mac has no Bluetooth LE",
                    _ => "Bluetooth is not available",
                }));
            }
        }

        #[unsafe(method(peripheralManager:didAddService:error:))]
        unsafe fn did_add_service(
            &self,
            p: &CBPeripheralManager,
            _s: &CBService,
            e: Option<&NSError>,
        ) {
            let shared = &self.ivars().shared;
            trace(&format!(
                "service added, error: {:?}",
                e.map(|e| e.to_string())
            ));
            if e.is_some() {
                shared.set_phase(Phase::Blocked("could not add the GATT service"));
                return;
            }
            *shared.service_registered.lock().unwrap() = true;
            let go = shared.gate.lock().unwrap().service_added();
            if let Some(uuid) = go {
                begin_advert(p, &uuid);
            }
        }

        #[unsafe(method(peripheralManagerDidStartAdvertising:error:))]
        unsafe fn did_start_advertising(&self, p: &CBPeripheralManager, e: Option<&NSError>) {
            trace(&format!(
                "didStartAdvertising error={:?} isAdvertising={}",
                e.map(|e| e.to_string()),
                unsafe { p.isAdvertising() }
            ));
        }

        #[unsafe(method(peripheralManager:central:didSubscribeToCharacteristic:))]
        unsafe fn did_subscribe(
            &self,
            _p: &CBPeripheralManager,
            c: &CBCentral,
            ch: &CBCharacteristic,
        ) {
            let shared = &self.ivars().shared;
            if unsafe { ch.UUID() }.UUIDString().to_string().to_lowercase()
                != GATT_TX_CHARACTERISTIC_UUID
            {
                return;
            }
            let id = central_id(c);
            trace(&format!("central subscribed: {id}"));
            let mtu = unsafe { c.maximumUpdateValueLength() };
            shared
                .centrals
                .lock()
                .unwrap()
                .insert(id.clone(), (OnQueue(c.retain()), mtu));
            if let Some(s) = shared.server.lock().unwrap().clone() {
                s.subscribed(&id);
            }
        }

        #[unsafe(method(peripheralManager:central:didUnsubscribeFromCharacteristic:))]
        unsafe fn did_unsubscribe(
            &self,
            _p: &CBPeripheralManager,
            c: &CBCentral,
            _ch: &CBCharacteristic,
        ) {
            let shared = &self.ivars().shared;
            let id = central_id(c);
            shared.centrals.lock().unwrap().remove(&id);
            if let Some(s) = shared.server.lock().unwrap().clone() {
                s.unsubscribed(&id);
            }
        }

        #[unsafe(method(peripheralManager:didReceiveWriteRequests:))]
        unsafe fn did_receive_writes(
            &self,
            _p: &CBPeripheralManager,
            reqs: &NSArray<CBATTRequest>,
        ) {
            let shared = &self.ivars().shared;
            let server = shared.server.lock().unwrap().clone();
            let Some(server) = server else { return };
            for r in reqs.iter() {
                let ch = unsafe { r.characteristic() };
                if unsafe { ch.UUID() }.UUIDString().to_string().to_lowercase()
                    != GATT_RX_CHARACTERISTIC_UUID
                {
                    continue;
                }
                if let Some(v) = unsafe { r.value() } {
                    server.written(&central_id(unsafe { &r.central() }), &v.to_vec());
                }
            }
        }

        #[unsafe(method(peripheralManagerIsReadyToUpdateSubscribers:))]
        unsafe fn is_ready(&self, _p: &CBPeripheralManager) {
            if let Some(s) = self.ivars().shared.server.lock().unwrap().clone() {
                s.ready();
            }
        }
    }
);

fn add_service(shared: &Shared, p: &CBPeripheralManager) {
    if *shared.service_registered.lock().unwrap() || shared.tx_char.lock().unwrap().is_some() {
        return;
    }
    unsafe {
        let psm_zero = NSData::with_bytes(&[0u8, 0u8]);
        let psm = CBMutableCharacteristic::initWithType_properties_value_permissions(
            CBMutableCharacteristic::alloc(),
            &cbuuid(PSM_CHARACTERISTIC_UUID),
            CBCharacteristicProperties::Read,
            Some(&psm_zero),
            CBAttributePermissions::Readable,
        );
        let rx = CBMutableCharacteristic::initWithType_properties_value_permissions(
            CBMutableCharacteristic::alloc(),
            &cbuuid(GATT_RX_CHARACTERISTIC_UUID),
            CBCharacteristicProperties::WriteWithoutResponse,
            None,
            CBAttributePermissions::Writeable,
        );
        let tx = CBMutableCharacteristic::initWithType_properties_value_permissions(
            CBMutableCharacteristic::alloc(),
            &cbuuid(GATT_TX_CHARACTERISTIC_UUID),
            CBCharacteristicProperties::Notify,
            None,
            CBAttributePermissions::Readable,
        );
        let svc = CBMutableService::initWithType_primary(
            CBMutableService::alloc(),
            &cbuuid(GATT_SERVICE_UUID),
            true,
        );
        let chars: Retained<NSArray<CBCharacteristic>> = NSArray::from_retained_slice(&[
            Retained::into_super(psm),
            Retained::into_super(rx),
            Retained::into_super(tx.clone()),
        ]);
        svc.setCharacteristics(Some(&chars));
        *shared.tx_char.lock().unwrap() = Some(OnQueue(tx));
        p.addService(&svc);
    }
}

fn begin_advert(p: &CBPeripheralManager, uuid: &str) {
    trace(&format!("startAdvertising {uuid}"));
    unsafe {
        let uuids = NSArray::from_retained_slice(&[cbuuid(uuid)]);
        let key: &NSString = CBAdvertisementDataServiceUUIDsKey;
        let dict = NSDictionary::from_retained_objects(
            &[key],
            &[Retained::into_super(Retained::into_super(uuids))],
        );
        p.startAdvertising(Some(&dict));
    }
}

struct Radio {
    shared: Arc<Shared>,
    queue: OnQueue<DispatchRetained<DispatchQueue>>,
}

impl GattRadio for Radio {
    fn mtu(&self, central: &str) -> usize {
        self.shared
            .centrals
            .lock()
            .unwrap()
            .get(central)
            .map(|(_, m)| *m)
            .unwrap_or(20)
    }

    fn notify(&self, central: &str, data: &[u8]) -> bool {
        let result = Arc::new(Mutex::new(false));
        let out = result.clone();
        let shared = self.shared.clone();
        let id = central.to_owned();
        let data = data.to_vec();
        self.queue.0.exec_sync(move || {
            let centrals = shared.centrals.lock().unwrap();
            let (Some((c, _)), Some(m), Some(tx)) = (
                centrals.get(&id),
                shared
                    .manager
                    .lock()
                    .unwrap()
                    .as_ref()
                    .map(|m| OnQueue(m.0.clone())),
                shared
                    .tx_char
                    .lock()
                    .unwrap()
                    .as_ref()
                    .map(|t| OnQueue(t.0.clone())),
            ) else {
                return;
            };
            let arr = NSArray::from_retained_slice(std::slice::from_ref(&c.0));
            let ok = unsafe {
                m.0.updateValue_forCharacteristic_onSubscribedCentrals(
                    &NSData::with_bytes(&data),
                    &tx.0,
                    Some(&arr),
                )
            };
            *out.lock().unwrap() = ok;
        });
        let ok = *result.lock().unwrap();
        ok
    }
}

pub struct MacosApi {
    shared: Arc<Shared>,
    queue: OnQueue<DispatchRetained<DispatchQueue>>,
    delegate: Mutex<Option<OnQueue<Retained<Delegate>>>>,
    incoming: Arc<AsyncMutex<mpsc::UnboundedReceiver<Box<dyn BtLinkConn>>>>,
    server: Arc<GattServer>,
}

impl MacosApi {
    pub fn new() -> Self {
        let shared = Arc::new(Shared {
            server: Mutex::new(None),
            phase: Mutex::new(Phase::Unknown),
            phase_cv: Condvar::new(),
            gate: Mutex::new(AdvertGate::default()),
            centrals: Mutex::default(),
            manager: Mutex::new(None),
            tx_char: Mutex::new(None),
            service_registered: Mutex::new(false),
        });
        let queue = DispatchQueue::new("app.swarm.btlink", None);
        let radio = Arc::new(Radio {
            shared: shared.clone(),
            queue: OnQueue(queue.clone()),
        });
        let (server, rx) = GattServer::new(radio);
        *shared.server.lock().unwrap() = Some(server.clone());
        MacosApi {
            shared,
            queue: OnQueue(queue),
            delegate: Mutex::new(None),
            incoming: Arc::new(AsyncMutex::new(rx)),
            server,
        }
    }

    /// Creating the manager is what triggers the system's Bluetooth permission prompt,
    /// so it happens on first use, not at app start.
    fn ensure_manager(&self) {
        let mut m = self.shared.manager.lock().unwrap();
        if m.is_some() {
            return;
        }
        let delegate: Retained<Delegate> = {
            let this = Delegate::alloc().set_ivars(Ivars {
                shared: self.shared.clone(),
            });
            unsafe { msg_send![super(this), init] }
        };
        let proto = ProtocolObject::from_ref(&*delegate);
        let manager = unsafe {
            CBPeripheralManager::initWithDelegate_queue(
                CBPeripheralManager::alloc(),
                Some(proto),
                Some(&self.queue.0),
            )
        };
        *m = Some(OnQueue(manager));
        *self.delegate.lock().unwrap() = Some(OnQueue(delegate));
    }
}

impl Default for MacosApi {
    fn default() -> Self {
        Self::new()
    }
}

impl BtLinkApi for MacosApi {
    fn start_advertising(&self, service_uuid: &str, _psm: u16) -> Result<(), BtError> {
        // This backend never publishes L2CAP: the PSM characteristic reads 0 (GATT only).
        let go = self.shared.gate.lock().unwrap().want(service_uuid);
        trace(&format!(
            "start_advertising {service_uuid}, start now: {}",
            go.is_some()
        ));
        self.ensure_manager();
        if let Some(uuid) = go {
            // The radio and service are already up (a restart): nothing will call us
            // back, so start the advert ourselves on the radio's queue.
            let shared = self.shared.clone();
            self.queue.0.exec_sync(move || {
                if let Some(m) = shared.manager.lock().unwrap().as_ref() {
                    begin_advert(&m.0, &uuid);
                }
            });
        }
        // Wait briefly for a definite answer. While the permission prompt is up the
        // state stays unknown; advertising then starts on its own once allowed.
        let guard = self.shared.phase.lock().unwrap();
        let (guard, _) = self
            .shared
            .phase_cv
            .wait_timeout_while(guard, Duration::from_secs(3), |p| *p == Phase::Unknown)
            .unwrap();
        trace(&format!("start_advertising phase after wait: {:?}", *guard));
        match *guard {
            Phase::Blocked(why) => {
                self.shared.gate.lock().unwrap().stop();
                Err(BtError::Failed(why.into()))
            }
            _ => Ok(()),
        }
    }

    fn stop_advertising(&self) {
        trace("stop_advertising");
        self.shared.gate.lock().unwrap().stop();
        let shared = self.shared.clone();
        self.queue.0.exec_sync(move || {
            if let Some(m) = shared.manager.lock().unwrap().as_ref() {
                unsafe { m.0.stopAdvertising() };
            }
        });
        self.server.shutdown();
        self.shared.centrals.lock().unwrap().clear();
    }

    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn BtLinkConn>>> {
        async move { self.incoming.lock().await.recv().await }.boxed()
    }

    fn start_scan(&self) -> Result<(), BtError> {
        Err(BtError::Unsupported(
            "scanning for nearby rooms is not implemented on macOS yet".into(),
        ))
    }

    fn stop_scan(&self) {}

    fn next_sighting(&self) -> BoxFuture<'_, Option<Sighting>> {
        async { None }.boxed()
    }
}
