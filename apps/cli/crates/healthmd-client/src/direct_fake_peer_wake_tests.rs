use super::*;
use crate::wake::{SYNTHETIC_WORKER_URL, tests::read_synthetic_wake_request};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

const WAKE_ID: &str = "synthetic-paired-wake";

#[tokio::test]
#[ignore = "requires an explicitly pinned Node installation and synthetic localhost peers"]
async fn synthetic_private_wake_delivers_one_native_notification_or_waits() {
    let runner = private_direct_test_runner();
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let source = Some(trust.installation_id.0);
    let enrollment = fake_enrollment(WAKE_ID);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let status = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.status(source, port, Duration::from_secs(5)),
    );
    let peer = respond_with_ios_status_enrolled(port, &trust, true, Some(&enrollment));
    let (status, ()) = tokio::join!(status, peer);
    status.unwrap();

    for response in [Some("200 OK"), Some("503 Service Unavailable"), None] {
        let worker = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancellation = CancellationToken::new();
        let mut progress = Vec::new();
        let wait = SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(Some(listener)),
            SYNTHETIC_WORKER_URL.scope(
                format!("http://{}", worker.local_addr().unwrap()),
                client.wait_for_active_source_with_private_runner(
                    &runner,
                    source,
                    port,
                    WakeWindow::from_seconds(6),
                    response.is_some(),
                    &cancellation,
                    |event| progress.push(event),
                ),
            ),
        );
        let notify = async {
            if let Some(response) = response {
                let mut stream = read_synthetic_wake_request(&worker, WAKE_ID, &[9; 32]).await;
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 {response}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        };
        let peer = async {
            for active in [false, false, true] {
                respond_with_ios_status(port, &trust, active).await;
            }
        };
        let (result, (), ()) = tokio::time::timeout(Duration::from_secs(40), async {
            tokio::join!(wait, notify, peer)
        })
        .await
        .unwrap();
        result.unwrap();
        assert_eq!(progress.len(), 1);
        assert_eq!(progress[0].timeout_seconds, 6);
        assert_eq!(
            progress[0].message,
            if response.is_some() {
                "Waiting for iPhone; open Health.md or tap its wake notification if it arrives."
            } else {
                "Waiting for iPhone; open Health.md."
            }
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(30), worker.accept())
                .await
                .is_err()
        );
    }

    let worker = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let cancellation = CancellationToken::new();
    let wait = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        SYNTHETIC_WORKER_URL.scope(
            format!("http://{}", worker.local_addr().unwrap()),
            client.wait_for_active_source_with_private_runner(
                &runner,
                source,
                address.port(),
                WakeWindow::from_seconds(6),
                true,
                &cancellation,
                |_| panic!("a cancelled notification must not report progress"),
            ),
        ),
    );
    let cancel_notification = async {
        let mut stream = read_synthetic_wake_request(&worker, WAKE_ID, &[9; 32]).await;
        cancellation.cancel();
        let result = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut [0]))
            .await
            .unwrap();
        assert!(
            matches!(result, Ok(0))
                || result.is_err_and(|error| error.kind() == io::ErrorKind::ConnectionReset)
        );
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(40), async {
        tokio::join!(wait, cancel_notification)
    })
    .await
    .unwrap();
    assert!(matches!(result, Err(ClientError::WaitCancelled)));
    TcpListener::bind(address).await.unwrap();
}

#[tokio::test]
#[ignore = "requires an explicitly pinned Node executable and synthetic localhost peers"]
async fn synthetic_private_wake_releases_listener_before_child_exit() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let node = std::path::PathBuf::from(env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    let package = temporary.path().join("preview");
    let entry = package.join("dist/desktop/internal/private-direct-v2-runner.mjs");
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    fs::write(package.join("package.json"), "{}").unwrap();
    fs::write(
        entry,
        r#"
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
await lines.next();
createHash('sha256').digest();
send({version:1, loadedLibraries:process.report.getReport().sharedObjects});
await lines.next();
send({method:'clock'});
await lines.next();
send({method:'readiness', timeoutMillis:2000});
const {value} = JSON.parse((await lines.next()).value);
if (value !== 'ready') process.exit(17);
await new Promise(() => setInterval(() => {}, 1000));
"#,
    )
    .unwrap();
    let pins = measure_test_pins(&node, &package).unwrap();
    let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let cancellation = CancellationToken::new();
    let wait = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.wait_for_active_source_with_private_runner(
            &runner,
            Some(trust.installation_id.0),
            address.port(),
            WakeWindow::from_seconds(20),
            false,
            &cancellation,
            |_| panic!("the paired source was already active"),
        ),
    );
    let peer = async {
        respond_with_ios_status(address.port(), &trust, true).await;
        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                match TcpListener::bind(address).await {
                    Ok(_) => break,
                    Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    Err(error) => panic!("loopback listener could not be rebound: {error}"),
                }
            }
        })
        .await
        .unwrap();
        cancellation.cancel();
    };
    let (result, ()) =
        tokio::time::timeout(Duration::from_secs(40), async { tokio::join!(wait, peer) })
            .await
            .unwrap();
    assert!(matches!(result, Err(ClientError::TimedOut)));
}
