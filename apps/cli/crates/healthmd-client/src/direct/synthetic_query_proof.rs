use healthmd_protocol::{
    transfer::sha256_hex,
    wire::{DirectQueryDetailLevel, DirectQueryRequest},
};
use serde_json::Value;
use tokio::sync::mpsc;

/// An immutable synthetic request, its native admission, and the expected validated outcome.
pub struct Pin {
    pub requested_sha256: String,
    pub admitted_sha256: String,
    pub outcome: OutcomePin,
}

pub enum OutcomePin {
    Page { bytes: usize, sha256: String },
    Rejected,
}

pub struct Proof {
    pub requested: Vec<u8>,
    pub admitted: Vec<u8>,
    pub outcome: Outcome,
}

pub enum Outcome {
    Page(Vec<u8>),
    Rejected,
}

pub(super) struct Observer {
    pins: Vec<Pin>,
    reports: mpsc::Sender<Proof>,
}

impl Observer {
    pub(super) fn new(pins: Vec<Pin>, reports: mpsc::Sender<Proof>) -> Self {
        Self { pins, reports }
    }

    pub(super) fn request(&self, request: &DirectQueryRequest) -> Option<Requested<'_>> {
        if request.detail_level != DirectQueryDetailLevel::Lossless
            || request
                .query
                .pointer("/operation/type")
                .and_then(Value::as_str)
                != Some("source_record_listing")
        {
            return None;
        }
        let requested = serde_json::to_vec(&request.query).ok()?;
        let digest = sha256_hex(&requested);
        let pin = self
            .pins
            .iter()
            .find(|pin| pin.requested_sha256 == digest)?;
        Some(Requested {
            pin,
            reports: &self.reports,
            requested,
        })
    }
}

pub(super) struct Requested<'a> {
    pin: &'a Pin,
    reports: &'a mpsc::Sender<Proof>,
    requested: Vec<u8>,
}

impl<'a> Requested<'a> {
    pub(super) fn admit(self, query: &Value) -> Option<Admitted<'a>> {
        let admitted = serde_json::to_vec(query).ok()?;
        (sha256_hex(&admitted) == self.pin.admitted_sha256).then_some(Admitted {
            requested: self.requested,
            admitted,
            expected: &self.pin.outcome,
            reports: self.reports,
        })
    }
}

pub(super) struct Admitted<'a> {
    requested: Vec<u8>,
    admitted: Vec<u8>,
    expected: &'a OutcomePin,
    reports: &'a mpsc::Sender<Proof>,
}

impl Admitted<'_> {
    pub(super) fn page(self, response: &Value) {
        let OutcomePin::Page { bytes, sha256 } = self.expected else {
            return;
        };
        let Ok(response) = serde_json::to_vec(response) else {
            return;
        };
        if response.len() == *bytes && sha256_hex(&response) == *sha256 {
            self.emit(Outcome::Page(response));
        }
    }

    pub(super) fn rejection(self) {
        if matches!(self.expected, OutcomePin::Rejected) {
            self.emit(Outcome::Rejected);
        }
    }

    fn emit(self, outcome: Outcome) {
        let _ = self.reports.try_send(Proof {
            requested: self.requested,
            admitted: self.admitted,
            outcome,
        });
    }
}
