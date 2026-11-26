use super::{ClientError, Uuid, v2};

#[derive(Clone, Copy)]
#[cfg_attr(test, derive(serde::Serialize), serde(rename_all = "snake_case"))]
pub(super) enum LocalDestination {
    Absent,
    Utf8,
    InvalidEncoding,
}

#[derive(Clone, Copy)]
#[cfg_attr(
    test,
    derive(serde::Serialize),
    serde(
        tag = "phase",
        rename_all = "snake_case",
        rename_all_fields = "camelCase"
    )
)]
pub(super) enum ExportBinding<'a> {
    Resume {
        source: Uuid,
        requested: Option<Uuid>,
    },
    Request {
        source: Uuid,
        selected: Uuid,
        generated: bool,
        wire_destination: bool,
        local_destination: LocalDestination,
    },
    Retained {
        selected: Uuid,
        local: Uuid,
        saved: Option<&'a v2::PeerBinding>,
    },
}

#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(
    test,
    derive(serde::Serialize),
    serde(
        tag = "action",
        rename_all = "snake_case",
        rename_all_fields = "camelCase"
    )
)]
enum Action {
    Admit,
    Unpaired { device: Uuid },
    DestinationShape,
    DestinationEncoding,
}

impl ExportBinding<'_> {
    fn plan(self) -> Action {
        match self {
            Self::Resume { source, requested } => match requested {
                Some(device) if device != source => Action::Unpaired { device },
                _ => Action::Admit,
            },
            Self::Request {
                source,
                selected,
                generated,
                wire_destination,
                local_destination,
            } => {
                if source != selected {
                    return Action::Unpaired { device: source };
                }
                if generated != wire_destination
                    || generated == matches!(local_destination, LocalDestination::Absent)
                {
                    return Action::DestinationShape;
                }
                if matches!(local_destination, LocalDestination::InvalidEncoding) {
                    return Action::DestinationEncoding;
                }
                Action::Admit
            }
            Self::Retained {
                selected,
                local,
                saved,
            } => {
                if saved.is_some_and(|saved| {
                    saved.source_installation_id != selected
                        || saved.destination_installation_id != local
                }) {
                    return Action::Unpaired { device: selected };
                }
                Action::Admit
            }
        }
    }

    pub(super) fn check(self) -> Result<(), ClientError> {
        let action = self.plan();
        #[cfg(test)]
        let _ = witness::BINDING_TRACE.try_with(|trace| {
            trace
                .borrow_mut()
                .push((serde_json::json!(self), serde_json::json!(action)));
        });
        match action {
            Action::Admit => Ok(()),
            Action::Unpaired { device } => Err(ClientError::DeviceNotPaired(device)),
            Action::DestinationShape => Err(ClientError::InvalidTransfer(
                "Android destination does not match the requested product".into(),
            )),
            Action::DestinationEncoding => Err(ClientError::InvalidTransfer(
                "Android generated-file destination must be valid UTF-8".into(),
            )),
        }
    }
}

#[cfg(test)]
pub(super) mod witness {
    use serde_json::Value;
    use std::cell::RefCell;

    tokio::task_local! {
        pub(in crate::direct) static BINDING_TRACE: RefCell<Vec<(Value, Value)>>;
    }
}
