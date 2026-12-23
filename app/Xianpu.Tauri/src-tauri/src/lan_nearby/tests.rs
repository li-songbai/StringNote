use super::sender::dial_with_alpns;
use super::session::{Phase, Role, Session};
use super::wire::{pair, parse_pin, write_offer};
use super::*;
use crate::lan_share::{LocalSubnet, sha256};
use serde_json::json;
use std::{
    fs,
    io::{Read, Seek, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream},
    path::Path,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use stringnote_score::{BackingMetadata, PracticePack};

    const HOST: Ipv4Addr = Ipv4Addr::LOCALHOST;
    const MASK: Ipv4Addr = Ipv4Addr::new(255, 0, 0, 0);

    fn until(engine: &NearbyTransfer, phase: &str) -> NearbyStatus {
        let end = Instant::now() + Duration::from_secs(6);
        loop {
            let status = engine.status().unwrap();
            if status.phase == phase {
                return status;
            }
            assert!(
                !matches!(status.phase, "failed" | "cancelled" | "expired"),
                "{status:?}"
            );
            assert!(
                Instant::now() < end,
                "waiting for {phase}, last status {status:?}"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn wait_cleanup(path: &Path) {
        let end = Instant::now() + Duration::from_secs(3);
        while fs::read_dir(path).unwrap().next().is_some() {
            assert!(
                Instant::now() < end,
                "staged transfer file was not cleaned up"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn outgoing(directory: &Path, data: &[u8]) -> NamedTempFile {
        let mut file = NamedTempFile::new_in(directory).unwrap();
        file.write_all(data).unwrap();
        file.flush().unwrap();
        file
    }

    fn match_pair(sender: &NearbyTransfer, receiver: &NearbyTransfer) -> (Pairing, Pairing) {
        let a = until(sender, "pairing").pairing.unwrap();
        let b = until(receiver, "pairing").pairing.unwrap();
        assert_eq!(a.code, b.code);
        assert_eq!(a.code.len(), 8);
        (a, b)
    }

    #[test]
    fn nearby_probe_does_not_refresh_idle_but_valid_near_expiry_connection_gets_its_own_window() {
        let socket = TcpListener::bind((HOST, 0)).unwrap();
        let _client = TcpStream::connect(socket.local_addr().unwrap()).unwrap();
        let (socket, _) = socket.accept().unwrap();
        let session = Session::new("receiver-test".into(), Role::Receiver, Phase::Listening, 0);
        let idle_deadline = session.lock().unwrap().deadline;
        let probe_deadline = session.begin_probe(&socket).unwrap();
        assert!(probe_deadline <= Instant::now() + HANDSHAKE);
        {
            let mut progress = session.lock().unwrap();
            assert_eq!(progress.phase.name(), "listening");
            session.restore_idle(&mut progress);
            assert_eq!(
                progress.deadline, idle_deadline,
                "failed probe must not renew idle advert"
            );
            assert!(matches!(progress.phase, Phase::Listening));
        }

        let second_socket = TcpListener::bind((HOST, 0)).unwrap();
        let _client = TcpStream::connect(second_socket.local_addr().unwrap()).unwrap();
        let (socket, _) = second_socket.accept().unwrap();
        session.begin_probe(&socket).unwrap();
        {
            let mut progress = session.lock().unwrap();
            // Model an idle deadline that elapsed during an already accepted
            // probe without needing to sleep or shortening its TLS deadline.
            progress.phase = Phase::Probing(Instant::now());
            session.expire(&mut progress);
            assert!(matches!(progress.phase, Phase::Probing(_)));
        }
        let job_deadline = session.finish_probe("01234567".into()).unwrap();
        assert!(job_deadline > Instant::now() + HANDSHAKE);
        assert!(job_deadline <= Instant::now() + LIFETIME);
        assert!(matches!(session.lock().unwrap().phase, Phase::Pairing(_)));
    }

    #[test]
    fn nearby_score_and_practice_pack_need_two_explicit_confirms_and_commit_before_ack() {
        for kind in [PayloadKind::Score, PayloadKind::PracticePack] {
            let receiver = NearbyTransfer::default();
            let sender = NearbyTransfer::default();
            let incoming_dir = tempfile::tempdir().unwrap();
            let outgoing_dir = tempfile::tempdir().unwrap();
            let score = json!({"Title":"Real fixture","Lines":[{"Text":"test"}]});
            let audio = b"RIFF\0\0\0\0WAVEfixture";
            let bytes = if kind == PayloadKind::Score {
                serde_json::to_vec(&score).unwrap()
            } else {
                PracticePack {
                    score: serde_json::from_value(score.clone()).unwrap(),
                    backing: Some(BackingMetadata {
                        audio_entry: "audio/fixture.wav".into(),
                        ..BackingMetadata::default()
                    }),
                    audio: Some(audio.to_vec()),
                }
                .into_archive()
                .unwrap()
            };
            let endpoint = receiver
                .start_receive(HOST, MASK, incoming_dir.path().into())
                .unwrap();
            sender
                .start_send(
                    SocketAddrV4::new(HOST, endpoint.port),
                    &endpoint.fingerprint,
                    kind,
                    "Real fixture",
                    outgoing(outgoing_dir.path(), &bytes),
                )
                .unwrap();
            let (a, b) = match_pair(&sender, &receiver);
            assert!(
                receiver.suspend_idle_receive().is_err(),
                "must not suspend an active pairing"
            );
            assert!(
                receiver
                    .accept(&b.id, |_, _| panic!("payload before two approvals"))
                    .is_err()
            );
            sender.confirm(&a.id, &b.code).unwrap();
            assert_eq!(sender.status().unwrap().phase, "waitingForPeer");
            assert!(receiver.status().unwrap().offer.is_none());
            assert_eq!(receiver.status().unwrap().bytes_transferred, 0);
            receiver.confirm(&b.id, &a.code).unwrap();
            let offer = until(&receiver, "awaitingApproval").offer.unwrap();
            assert_eq!(
                (offer.title.as_str(), offer.kind, offer.bytes),
                ("Real fixture", kind, bytes.len() as u64)
            );
            assert_eq!(sender.status().unwrap().bytes_transferred, 0);
            assert_eq!(
                receiver
                    .accept(&offer.id, |offer, file| {
                        assert_eq!(sender.status().unwrap().phase, "sending");
                        assert_eq!(offer.kind, kind);
                        let mut actual = Vec::new();
                        file.read_to_end(&mut actual).unwrap();
                        assert_eq!(actual, bytes);
                        if kind == PayloadKind::PracticePack {
                            file.rewind().unwrap();
                            assert_eq!(
                                PracticePack::read(file).unwrap().audio.as_deref(),
                                Some(audio.as_slice())
                            );
                        }
                        Ok("isolated-id".into())
                    })
                    .unwrap(),
                "isolated-id"
            );
            assert_eq!(until(&sender, "sent").bytes_transferred, bytes.len() as u64);
            assert_eq!(
                until(&receiver, "received").imported_id.as_deref(),
                Some("isolated-id")
            );
            wait_cleanup(incoming_dir.path());
            wait_cleanup(outgoing_dir.path());
        }
    }

    #[test]
    fn nearby_wrong_code_aborts_and_idle_receiver_can_be_suspended() {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let scratch = tempfile::tempdir().unwrap();
        receiver
            .start_receive(HOST, MASK, scratch.path().into())
            .unwrap();
        receiver.suspend_idle_receive().unwrap();
        assert_eq!(receiver.status().unwrap().phase, "cancelled");
        let endpoint = receiver
            .start_receive(HOST, MASK, scratch.path().into())
            .unwrap();
        sender
            .start_send(
                SocketAddrV4::new(HOST, endpoint.port),
                &endpoint.fingerprint,
                PayloadKind::Score,
                "Fixture",
                outgoing(scratch.path(), b"test"),
            )
            .unwrap();
        let (a, b) = match_pair(&sender, &receiver);
        assert!(sender.confirm("unrelated-offer", &b.code).is_err());
        let mut wrong = b.code;
        wrong.replace_range(..1, if wrong.starts_with('0') { "1" } else { "0" });
        assert!(
            sender
                .confirm(&a.id, &wrong)
                .unwrap_err()
                .contains("不一致")
        );
        assert_eq!(sender.status().unwrap().phase, "failed");
        assert!(receiver.status().unwrap().offer.is_none());
        receiver.cancel().unwrap();
        wait_cleanup(scratch.path());
        assert!(
            ensure_length(
                PayloadKind::PracticePack,
                PayloadKind::PracticePack.max_bytes() + 1
            )
            .is_err()
        );
        assert!(ensure_length(PayloadKind::Score, PayloadKind::Score.max_bytes() + 1).is_err());
    }

    #[test]
    fn nearby_tamper_and_cancel_do_not_commit_or_leave_staged_files() {
        for cancel in [false, true] {
            let receiver = Arc::new(NearbyTransfer::default());
            let sender = NearbyTransfer::default();
            let scratch = tempfile::tempdir().unwrap();
            let endpoint = receiver
                .start_receive(HOST, MASK, scratch.path().into())
                .unwrap();
            let pin = parse_pin(&endpoint.fingerprint).unwrap();
            let peer = Session::new("sender-test".into(), Role::Sender, Phase::Connecting, 8);
            sender
                .spawn(peer, move |session| {
                    let mut stream = dial_with_alpns(
                        SocketAddrV4::new(HOST, endpoint.port),
                        pin,
                        &[ALPN_V1],
                        session,
                    )?;
                    pair(&mut stream, session)?;
                    write_offer(
                        &mut stream,
                        PayloadKind::PracticePack,
                        "Pack",
                        8,
                        sha256(b"expected"),
                    )
                    .unwrap();
                    assert_eq!(stream.read_control().unwrap(), READY);
                    session.publish(Phase::Sending)?;
                    if cancel {
                        stream.write_all(b"only").unwrap();
                        stream.flush().unwrap();
                        assert!(stream.read_control().is_err());
                    } else {
                        stream.write_all(b"tampered").unwrap();
                        stream.write_all(END).unwrap();
                        stream.flush().unwrap();
                        assert_eq!(stream.read_control().unwrap(), DECLINED);
                    }
                    session.publish(Phase::Sent)
                })
                .unwrap();
            let (a, b) = match_pair(&sender, &receiver);
            sender.confirm(&a.id, &b.code).unwrap();
            receiver.confirm(&b.id, &a.code).unwrap();
            let offer = until(&receiver, "awaitingApproval").offer.unwrap();
            let accepting = {
                let receiver = Arc::clone(&receiver);
                thread::spawn(move || {
                    receiver.accept(&offer.id, |_, _| {
                        panic!("invalid files cannot be committed")
                    })
                })
            };
            if cancel {
                until(&sender, "sending");
                receiver.cancel().unwrap();
            }
            assert!(accepting.join().unwrap().is_err());
            until(&sender, "sent");
            wait_cleanup(scratch.path());
        }
    }

    #[test]
    fn nearby_v2_pairs_once_and_supports_multiple_batches_declines_partial_commits_and_clean_disconnect()
    {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let incoming_dir = tempfile::tempdir().unwrap();
        let outgoing_dir = tempfile::tempdir().unwrap();

        let endpoint = receiver
            .start_receive(HOST, MASK, incoming_dir.path().into())
            .unwrap();
        let sender_session = sender
            .start_pair(SocketAddrV4::new(HOST, endpoint.port), &endpoint.fingerprint)
            .unwrap();

        // Single 8-digit SAS pairing for the whole session.
        let (a, b) = match_pair(&sender, &receiver);
        assert_eq!(a.id, sender_session);
        sender.confirm(&a.id, &b.code).unwrap();
        receiver.confirm(&b.id, &a.code).unwrap();

        let sender_paired = until(&sender, "pairedIdle");
        let receiver_paired = until(&receiver, "pairedIdle");
        assert!(sender_paired.protocol_v2);
        assert!(receiver_paired.protocol_v2);

        // Batch 1: click-to-send 1 song, accepted & committed.
        let song1 = br#"{"Title":"Song One","Lines":[{"Text":"C G Am F"}]}"#.to_vec();
        let dir1 = outgoing_dir.path().to_path_buf();
        let data1 = song1.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![QueuedSendItem {
                    item_id: "item-1".into(),
                    song_id: Some("song-1".into()),
                    kind: PayloadKind::Score,
                    title: "Song One".into(),
                    bytes: data1.len() as u64,
                    prepare: Box::new(move || Ok(outgoing(&dir1, &data1))),
                }],
            )
            .unwrap();
        let batch1 = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        assert_eq!(batch1.items.len(), 1);
        let outcomes1 = receiver
            .decide_batch(&b.id, &batch1.batch_id, vec!["item-1".into()], |offer, file| {
                let mut got = Vec::new();
                file.read_to_end(&mut got).unwrap();
                assert_eq!(offer.title, "Song One");
                assert_eq!(got, song1);
                Ok("imported-1".into())
            })
            .unwrap();
        assert_eq!(outcomes1.len(), 1);
        assert_eq!(outcomes1[0].imported_id.as_deref(), Some("imported-1"));
        assert_eq!(until(&sender, "pairedIdle").items[0].status, "committed");
        assert_eq!(until(&receiver, "pairedIdle").items[0].status, "committed");

        // Batch 2: receiver declines entire batch -> session stays paired!
        let song2 = br#"{"Title":"Song Two","Lines":[]}"#.to_vec();
        let dir2 = outgoing_dir.path().to_path_buf();
        let data2 = song2.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![QueuedSendItem {
                    item_id: "item-2".into(),
                    song_id: Some("song-2".into()),
                    kind: PayloadKind::Score,
                    title: "Song Two".into(),
                    bytes: data2.len() as u64,
                    prepare: Box::new(move || Ok(outgoing(&dir2, &data2))),
                }],
            )
            .unwrap();
        let batch2 = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        let outcomes2 = receiver
            .decide_batch(&b.id, &batch2.batch_id, vec![], |_, _| {
                panic!("declined batch must not commit")
            })
            .unwrap();
        assert!(outcomes2.is_empty());
        let sender_after_decline = until(&sender, "pairedIdle");
        assert_eq!(sender_after_decline.items[1].status, "declined");
        assert_eq!(until(&receiver, "pairedIdle").items[1].status, "declined");

        // Batch 3: 3-song batch where receiver unchecks item-4, item-3 fails commit (e.g. CORE-01),
        // and item-5 succeeds cleanly — session still remains alive!
        let song3 = br#"{"Title":"Song Three","Lines":[]}"#.to_vec();
        let song4 = br#"{"Title":"Song Four","Lines":[]}"#.to_vec();
        let song5 = br#"{"Title":"Song Five","Lines":[]}"#.to_vec();
        let d3 = outgoing_dir.path().to_path_buf();
        let d4 = outgoing_dir.path().to_path_buf();
        let d5 = outgoing_dir.path().to_path_buf();
        let s3 = song3.clone();
        let s4 = song4.clone();
        let s5 = song5.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![
                    QueuedSendItem {
                        item_id: "item-3".into(),
                        song_id: Some("song-3".into()),
                        kind: PayloadKind::Score,
                        title: "Song Three".into(),
                        bytes: s3.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d3, &s3))),
                    },
                    QueuedSendItem {
                        item_id: "item-4".into(),
                        song_id: Some("song-4".into()),
                        kind: PayloadKind::Score,
                        title: "Song Four".into(),
                        bytes: s4.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d4, &s4))),
                    },
                    QueuedSendItem {
                        item_id: "item-5".into(),
                        song_id: Some("song-5".into()),
                        kind: PayloadKind::Score,
                        title: "Song Five".into(),
                        bytes: s5.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d5, &s5))),
                    },
                ],
            )
            .unwrap();
        let batch3 = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        assert_eq!(batch3.items.len(), 3);
        let outcomes3 = receiver
            .decide_batch(
                &b.id,
                &batch3.batch_id,
                vec!["item-3".into(), "item-5".into()],
                |offer, _| {
                    if offer.title == "Song Three" {
                        Err("仅支持单声道或立体声伴奏，未导入。".into())
                    } else {
                        Ok("imported-5".into())
                    }
                },
            )
            .unwrap();
        assert_eq!(outcomes3.len(), 2);
        assert!(outcomes3[0].imported_id.is_none());
        assert!(outcomes3[0].detail.as_deref().unwrap().contains("未导入"));
        assert_eq!(outcomes3[1].imported_id.as_deref(), Some("imported-5"));

        let sender_final = until(&sender, "pairedIdle");
        let status_of = |id: &str| {
            sender_final
                .items
                .iter()
                .find(|item| item.item_id == id)
                .unwrap()
                .status
        };
        assert_eq!(status_of("item-3"), "failed");
        assert_eq!(status_of("item-4"), "declined");
        assert_eq!(status_of("item-5"), "committed");

        // Graceful disconnect propagates cleanly to both ends.
        sender.disconnect(Some(&sender_session)).unwrap();
        assert_eq!(until(&sender, "disconnected").phase, "disconnected");
        assert_eq!(until(&receiver, "disconnected").phase, "disconnected");
        wait_cleanup(incoming_dir.path());
        wait_cleanup(outgoing_dir.path());
    }

    #[test]
    fn nearby_v2_abort_item_keeps_session_alive_for_remaining_items() {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let incoming_dir = tempfile::tempdir().unwrap();
        let outgoing_dir = tempfile::tempdir().unwrap();

        let endpoint = receiver
            .start_receive(HOST, MASK, incoming_dir.path().into())
            .unwrap();
        let sender_session = sender
            .start_pair(SocketAddrV4::new(HOST, endpoint.port), &endpoint.fingerprint)
            .unwrap();
        let (a, b) = match_pair(&sender, &receiver);
        sender.confirm(&a.id, &b.code).unwrap();
        receiver.confirm(&b.id, &a.code).unwrap();
        until(&sender, "pairedIdle");
        until(&receiver, "pairedIdle");

        let song_a = br#"{"Title":"Aborted Song","Lines":[]}"#.to_vec();
        let song_b = br#"{"Title":"Kept Song","Lines":[]}"#.to_vec();
        let d_a = outgoing_dir.path().to_path_buf();
        let d_b = outgoing_dir.path().to_path_buf();
        let bytes_a = song_a.clone();
        let bytes_b = song_b.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![
                    QueuedSendItem {
                        item_id: "abort-me".into(),
                        song_id: Some("sa".into()),
                        kind: PayloadKind::Score,
                        title: "Aborted Song".into(),
                        bytes: bytes_a.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d_a, &bytes_a))),
                    },
                    QueuedSendItem {
                        item_id: "keep-me".into(),
                        song_id: Some("sb".into()),
                        kind: PayloadKind::Score,
                        title: "Kept Song".into(),
                        bytes: bytes_b.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d_b, &bytes_b))),
                    },
                ],
            )
            .unwrap();

        let offer = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        // Mark first item aborted on sender while receiver is approving the batch.
        sender.abort_item(&sender_session, "abort-me").unwrap();
        let outcomes = receiver
            .decide_batch(
                &b.id,
                &offer.batch_id,
                vec!["abort-me".into(), "keep-me".into()],
                |item, _| Ok(format!("imported-{}", item.title)),
            )
            .unwrap();
        assert_eq!(outcomes.len(), 1);
        assert_eq!(outcomes[0].item_id, "keep-me");
        assert_eq!(outcomes[0].imported_id.as_deref(), Some("imported-Kept Song"));
        let status = until(&sender, "pairedIdle");
        assert_eq!(status.items[0].status, "aborted");
        assert_eq!(status.items[1].status, "committed");
        sender.disconnect(Some(&sender_session)).unwrap();
        until(&receiver, "disconnected");
        wait_cleanup(incoming_dir.path());
        wait_cleanup(outgoing_dir.path());
    }

    #[test]
    fn nearby_v2_sender_falls_back_cleanly_against_v1_only_receiver() {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let incoming_dir = tempfile::tempdir().unwrap();
        let outgoing_dir = tempfile::tempdir().unwrap();

        // Simulate a v2.0.5 receiver that only advertises ALPN_V1.
        let subnet = LocalSubnet::new(HOST, MASK).unwrap();
        let listener = TcpListener::bind(SocketAddrV4::new(HOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (config, fp) = crate::lan_share::server_config_with_alpn(ALPN_V1).unwrap();
        let recv_id = device_id(&fp);
        let recv_session = Session::new(recv_id, Role::Receiver, Phase::Listening, 0);
        let scratch = incoming_dir.path().to_path_buf();
        receiver
            .spawn(recv_session, move |session| {
                receive(listener, config, subnet, &scratch, session)
            })
            .unwrap();

        let sender_session = sender
            .start_pair(SocketAddrV4::new(HOST, port), &hex(&fp))
            .unwrap();
        let (a, b) = match_pair(&sender, &receiver);
        sender.confirm(&a.id, &b.code).unwrap();
        receiver.confirm(&b.id, &a.code).unwrap();

        let paired = until(&sender, "pairedIdle");
        assert!(!paired.protocol_v2, "must negotiate v1 fallback against v1-only peer");

        // Multi-item batch rejected cleanly in v1 fallback mode.
        let dir_err = outgoing_dir.path().to_path_buf();
        let dir_err2 = outgoing_dir.path().to_path_buf();
        assert!(
            sender
                .queue_batch(
                    &sender_session,
                    vec![
                        QueuedSendItem {
                            item_id: "x1".into(),
                            song_id: None,
                            kind: PayloadKind::Score,
                            title: "One".into(),
                            bytes: 20,
                            prepare: Box::new(move || Ok(outgoing(&dir_err, b"12345678901234567890"))),
                        },
                        QueuedSendItem {
                            item_id: "x2".into(),
                            song_id: None,
                            kind: PayloadKind::Score,
                            title: "Two".into(),
                            bytes: 20,
                            prepare: Box::new(move || Ok(outgoing(&dir_err2, b"12345678901234567890"))),
                        },
                    ],
                )
                .is_err()
        );

        // Single-item send succeeds over v1 wire format.
        let score_bytes = br#"{"Title":"Compat Song","Lines":[]}"#.to_vec();
        let d1 = outgoing_dir.path().to_path_buf();
        let s1 = score_bytes.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![QueuedSendItem {
                    item_id: "compat-1".into(),
                    song_id: Some("compat".into()),
                    kind: PayloadKind::Score,
                    title: "Compat Song".into(),
                    bytes: s1.len() as u64,
                    prepare: Box::new(move || Ok(outgoing(&d1, &s1))),
                }],
            )
            .unwrap();
        let offer = until(&receiver, "awaitingApproval").offer.unwrap();
        assert_eq!(offer.title, "Compat Song");
        let imported = receiver
            .accept(&offer.id, |_, _| Ok("v1-imported".into()))
            .unwrap();
        assert_eq!(imported, "v1-imported");
        assert_eq!(until(&sender, "sent").items[0].status, "committed");
        wait_cleanup(incoming_dir.path());
        wait_cleanup(outgoing_dir.path());
    }
