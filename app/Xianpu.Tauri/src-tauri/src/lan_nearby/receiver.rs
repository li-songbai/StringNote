use super::session::{PendingCommit, Phase, Session};
use super::types::*;
use super::wire::{
    EncryptedStream, PollFrame, WireBatchDecision, WireItemAbort, WireItemResult, WireItemStart,
    copy_and_hash, ensure_length, pairing_code, parse_pin, read_frame_with_keepalive, read_offer,
    try_read_frame, validate_item_id, wait_for_pair, write_frame, write_json_frame,
};
use super::{
    ALPN_V1, ALPN_V2, COMMITTED, DECLINED, END, FRAME_BATCH_DECISION, FRAME_BATCH_OFFER,
    FRAME_DATA_CHUNK, FRAME_DISCONNECT, FRAME_ITEM_ABORT, FRAME_ITEM_END, FRAME_ITEM_RESULT,
    FRAME_ITEM_START, FRAME_PING, FRAME_PONG, HANDSHAKE, HEARTBEAT_TIMEOUT, LIFETIME,
    MAX_BATCH_ITEMS, MAX_TITLE_BYTES, OFFER_SIZE_SLACK_BYTES, POLL_INTERVAL, READY,
    TRANSFER_IO_TIMEOUT,
};
use crate::lan_share::{LocalSubnet, TimedStream, score_title};
use ring::digest;
use rustls::{ServerConfig, ServerConnection, StreamOwned};
use std::{
    collections::{HashMap, HashSet},
    io::{self, Read, Seek, Write},
    net::{IpAddr, TcpListener, TcpStream},
    path::Path,
    sync::{Arc, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

pub(super) fn listen(
    listener: TcpListener,
    config: Arc<ServerConfig>,
    subnet: LocalSubnet,
    session: &Session,
) -> Result<EncryptedStream, String> {
    loop {
        session.live(&mut *session.lock()?)?;
        match listener.accept() {
            Ok((socket, peer)) if matches!(peer.ip(), IpAddr::V4(ip) if subnet.permits(ip)) => {
                if let Ok(stream) = probe(socket, Arc::clone(&config), session) {
                    return Ok(stream);
                }
                // Not an interactive transfer yet. Keep the same advertised
                // identity and idle deadline after a dropped or invalid probe.
                session.restore_idle(&mut *session.lock()?);
            }
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(25))
            }
            Err(_) => return Err("附近监听中断，请重新开启接收。".into()),
        }
    }
}

pub(super) fn probe(
    socket: TcpStream,
    config: Arc<ServerConfig>,
    session: &Session,
) -> Result<EncryptedStream, String> {
    socket
        .set_nonblocking(false)
        .map_err(|_| "无法读取附近连接。")?;
    let deadline = session.begin_probe(&socket)?;
    let mut timed = TimedStream {
        stream: socket,
        deadline,
    };
    let mut tls = ServerConnection::new(config).map_err(|_| "无法准备附近加密连接。")?;
    while tls.is_handshaking() {
        tls.complete_io(&mut timed)
            .map_err(|_| "附近加密连接失败。")?;
    }
    let alpn = tls.alpn_protocol();
    if alpn != Some(ALPN_V2) && alpn != Some(ALPN_V1) {
        return Err("对方未使用弦笺附近配对协议。".into());
    }
    let mut stream = EncryptedStream::In(StreamOwned::new(tls, timed));
    let code = pairing_code(&mut stream, session.role)?;
    stream.set_deadline(session.finish_probe(code)?);
    Ok(stream)
}

pub(super) fn receive(
    listener: TcpListener,
    config: Arc<ServerConfig>,
    subnet: LocalSubnet,
    scratch: &Path,
    session: &Session,
) -> Result<(), String> {
    let mut stream = listen(listener, config, subnet, session)?;
    wait_for_pair(&mut stream, session)?;
    if stream.alpn() == Some(ALPN_V2) {
        {
            let mut progress = session.lock()?;
            session.live(&mut progress)?;
            progress.protocol_v2 = true;
            session.refresh_idle_deadline(&mut progress);
            session.set(&mut progress, Phase::PairedIdle);
        }
        return receive_v2_loop(&mut stream, scratch, session);
    }
    receive_v1(&mut stream, scratch, session)
}

fn receive_v1(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
) -> Result<(), String> {
    let (offer, hash) = read_offer(stream, &session.id)?;
    session.total.store(offer.bytes, Ordering::Relaxed);
    session.publish(Phase::AwaitingApproval(offer.clone()))?;
    let mut progress = session.lock()?;
    while matches!(progress.phase, Phase::AwaitingApproval(_)) {
        progress = session.wait(progress)?;
    }
    if !matches!(progress.phase, Phase::Receiving(_)) {
        return Err(progress.phase.error());
    }
    progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    drop(progress);

    let mut staged = tempfile::Builder::new()
        .prefix("incoming-")
        .tempfile_in(scratch)
        .map_err(|_| "无法准备接收文件，请检查应用存储空间。")?;
    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    stream
        .control(READY)
        .map_err(|_| "对方已断开，未接收文件。")?;
    let result = (|| -> Result<(), String> {
        let actual = copy_and_hash(
            stream,
            staged.as_file_mut(),
            offer.bytes,
            Some(&session.bytes),
        )
        .map_err(|_| "附近传输未完成，未导入。")?;
        let mut end = [0; 4];
        stream
            .read_exact(&mut end)
            .map_err(|_| "发送端没有完整结束文件传输。")?;
        if &end != END || !bool::from(actual.ct_eq(&hash)) {
            return Err("收到的文件未通过完整性校验，未导入。".into());
        }
        staged
            .as_file_mut()
            .flush()
            .and_then(|_| staged.as_file_mut().rewind())
            .map_err(|_| "无法读取已接收文件。")?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = stream.control(DECLINED);
        return Err(error);
    }
    session.publish(Phase::Verified(offer, staged))?;

    let mut progress = session.lock()?;
    while matches!(progress.phase, Phase::Verified(..) | Phase::Committing) {
        if Instant::now() >= progress.deadline {
            // Local commit cannot be revoked once started, but the network
            // wait is bounded even if the final storage call is still running.
            session.expire(&mut progress);
            return Ok(());
        }
        progress = session.wait(progress)?;
    }
    let answer = match progress.phase {
        Phase::Received(_) => COMMITTED,
        Phase::Failed(_) => DECLINED,
        _ => return Ok(()),
    };
    drop(progress);
    let _ = stream.control(answer);
    Ok(())
}

pub(super) fn sanitize_peer_text(text: &str) -> String {
    text.trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(256)
        .collect()
}

fn validate_batch_offer(offer: &BatchOffer) -> Result<(), String> {
    validate_item_id(&offer.batch_id)?;
    if offer.items.is_empty() || offer.items.len() > MAX_BATCH_ITEMS {
        return Err("收到的曲谱批次数量超出允许范围。".into());
    }
    let mut seen = HashSet::with_capacity(offer.items.len());
    for item in &offer.items {
        validate_item_id(&item.item_id)?;
        if !seen.insert(item.item_id.as_str()) {
            return Err("收到的曲谱批次中存在重复条目。".into());
        }
        ensure_length(item.kind, item.bytes)?;
        if item.title.is_empty()
            || item.title.len() > MAX_TITLE_BYTES
            || item.title != score_title(&item.title)
        {
            return Err("收到无效的曲名，已拒绝该批次。".into());
        }
    }
    Ok(())
}

fn receive_v2_loop(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
) -> Result<(), String> {
    let mut last_peer_seen = Instant::now();
    loop {
        {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !progress.phase.active() {
                return Ok(());
            }
            if progress.disconnect_requested {
                drop(progress);
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
        }
        if last_peer_seen.elapsed() >= HEARTBEAT_TIMEOUT {
            return Err("对方长时间无响应，连接已断开。".into());
        }
        match try_read_frame(stream, POLL_INTERVAL, Instant::now() + HANDSHAKE)? {
            PollFrame::Timeout => {}
            PollFrame::Eof | PollFrame::Frame(FRAME_DISCONNECT, _) => {
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            PollFrame::Frame(FRAME_PING, _) => {
                last_peer_seen = Instant::now();
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_PONG, &[]);
            }
            PollFrame::Frame(FRAME_PONG, _) => {
                last_peer_seen = Instant::now();
            }
            PollFrame::Frame(FRAME_BATCH_OFFER, payload) => {
                let offer: BatchOffer =
                    serde_json::from_slice(&payload).map_err(|_| "收到无法识别的曲谱清单。")?;
                validate_batch_offer(&offer)?;
                receive_v2_handle_batch(stream, scratch, session, offer)?;
                last_peer_seen = Instant::now();
                let mut progress = session.lock()?;
                if progress.disconnect_requested {
                    drop(progress);
                    stream.set_deadline(Instant::now() + HANDSHAKE);
                    let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                    let mut progress = session.lock()?;
                    session.stop(&mut progress, Phase::Disconnected);
                    return Ok(());
                }
                if progress.phase.active() {
                    progress.active_item_id = None;
                    session.bytes.store(0, Ordering::Relaxed);
                    session.total.store(0, Ordering::Relaxed);
                    session.refresh_idle_deadline(&mut progress);
                    session.set(&mut progress, Phase::PairedIdle);
                }
            }
            PollFrame::Frame(_, _) => {
                return Err("收到意外的附近传输消息，连接已断开。".into());
            }
        }
    }
}

fn receive_v2_handle_batch(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
    offer: BatchOffer,
) -> Result<(), String> {
    {
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        progress.deadline = Instant::now() + LIFETIME;
        progress.batch_decision = None;
        let records = offer
            .items
            .iter()
            .map(|item| TransferItemRecord {
                item_id: item.item_id.clone(),
                song_id: None,
                kind: item.kind,
                title: item.title.clone(),
                bytes: item.bytes,
                transferred: 0,
                status: "offering",
                imported_id: None,
                detail: None,
            })
            .collect();
        session.record_items(&mut progress, records);
        session.set(&mut progress, Phase::AwaitingBatchApproval(offer.clone()));
    }

    let accepted_ids = loop {
        {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !progress.phase.active() {
                return Ok(());
            }
            if progress.disconnect_requested {
                drop(progress);
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            if let Some((batch_id, accepted)) = progress.batch_decision.take()
                && batch_id == offer.batch_id
            {
                break accepted;
            }
        }
        match try_read_frame(stream, POLL_INTERVAL, Instant::now() + HANDSHAKE)? {
            PollFrame::Timeout | PollFrame::Frame(FRAME_PONG, _) => {}
            PollFrame::Frame(FRAME_PING, _) => {
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_PONG, &[]);
            }
            PollFrame::Eof | PollFrame::Frame(FRAME_DISCONNECT, _) => {
                let mut progress = session.lock()?;
                if progress.phase.active() {
                    session.stop(&mut progress, Phase::Disconnected);
                }
                return Ok(());
            }
            PollFrame::Frame(_, _) => return Err("等待确认期间收到无效控制消息。".into()),
        }
    };

    let accepted_set: HashSet<&str> = accepted_ids.iter().map(String::as_str).collect();
    for item in &offer.items {
        if !accepted_set.contains(item.item_id.as_str()) {
            session.update_item(
                &item.item_id,
                "declined",
                None,
                None,
                None,
                Some("已拒收。".into()),
            );
        } else {
            session.update_item(&item.item_id, "queued", None, None, None, None);
        }
    }

    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_json_frame(
        stream,
        FRAME_BATCH_DECISION,
        &WireBatchDecision {
            batch_id: offer.batch_id.clone(),
            accepted_ids: accepted_ids.clone(),
        },
    )?;

    if accepted_ids.is_empty() {
        return Ok(());
    }

    session.publish(Phase::BatchReceiving(offer.batch_id.clone()))?;
    let by_id: HashMap<&str, &BatchOfferItem> = offer
        .items
        .iter()
        .map(|item| (item.item_id.as_str(), item))
        .collect();

    for item_id in accepted_ids {
        let Some(item) = by_id.get(item_id.as_str()).copied() else {
            continue;
        };
        receive_v2_item(stream, scratch, session, item)?;
        if session
            .lock()
            .is_ok_and(|progress| progress.disconnect_requested || !progress.phase.active())
        {
            return Ok(());
        }
    }
    Ok(())
}

fn receive_v2_item(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
    offered: &BatchOfferItem,
) -> Result<(), String> {
    {
        let mut progress = session.lock()?;
        progress.active_item_id = Some(offered.item_id.clone());
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    session.bytes.store(0, Ordering::Relaxed);
    session.total.store(offered.bytes, Ordering::Relaxed);
    session.update_item(&offered.item_id, "transferring", Some(0), None, None, None);

    let start_deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    let Some((frame_kind, payload)) = read_frame_with_keepalive(stream, session, start_deadline)?
    else {
        return Err("发送方已断开连接。".into());
    };
    if frame_kind == FRAME_ITEM_ABORT {
        let abort: WireItemAbort = serde_json::from_slice(&payload).unwrap_or(WireItemAbort {
            item_id: offered.item_id.clone(),
            reason: Some("对方已取消此首。".into()),
        });
        let detail = abort
            .reason
            .map(|text| sanitize_peer_text(&text))
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "对方已取消此首。".into());
        session.update_item(
            &offered.item_id,
            "aborted",
            None,
            None,
            None,
            Some(detail.clone()),
        );
        stream.set_deadline(Instant::now() + HANDSHAKE);
        write_json_frame(
            stream,
            FRAME_ITEM_RESULT,
            &WireItemResult {
                item_id: offered.item_id.clone(),
                committed: false,
                imported_id: None,
                detail: Some(detail),
            },
        )?;
        return Ok(());
    }
    if frame_kind != FRAME_ITEM_START {
        return Err("附近传输帧顺序无效。".into());
    }
    let start: WireItemStart =
        serde_json::from_slice(&payload).map_err(|_| "无法解析待接收曲谱头信息。")?;
    if start.item_id != offered.item_id {
        return Err("接收条目与已确认清单不一致。".into());
    }
    ensure_length(offered.kind, start.bytes)?;
    let max_expected = offered
        .bytes
        .saturating_add(OFFER_SIZE_SLACK_BYTES)
        .min(offered.kind.max_bytes());
    if start.bytes > max_expected {
        return Err("实际文件大小超出确认接收时显示的范围。".into());
    }
    let expected_hash = parse_pin(&start.sha256)?;
    session.total.store(start.bytes, Ordering::Relaxed);
    session.update_item(
        &offered.item_id,
        "transferring",
        Some(0),
        Some(start.bytes),
        None,
        None,
    );

    let mut staged = tempfile::Builder::new()
        .prefix("incoming-")
        .tempfile_in(scratch)
        .map_err(|_| "无法准备接收文件，请检查应用存储空间。")?;
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut received = 0u64;
    let mut transfer_deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    let mut last_deadline_refresh = Instant::now();
    if let Ok(mut progress) = session.lock() {
        progress.deadline = transfer_deadline;
    }
    loop {
        let Some((kind, chunk)) =
            read_frame_with_keepalive(stream, session, transfer_deadline)?
        else {
            return Err("附近传输未完成，未导入。".into());
        };
        match kind {
            FRAME_DATA_CHUNK => {
                if chunk.is_empty() || received.saturating_add(chunk.len() as u64) > start.bytes {
                    return Err("收到的文件大小超出声明长度，未导入。".into());
                }
                staged
                    .as_file_mut()
                    .write_all(&chunk)
                    .map_err(|_| "写入临时接收文件失败。")?;
                hash.update(&chunk);
                received += chunk.len() as u64;
                session.bytes.store(received, Ordering::Relaxed);
                let now = Instant::now();
                transfer_deadline = now + TRANSFER_IO_TIMEOUT;
                if now.duration_since(last_deadline_refresh) >= Duration::from_secs(5) {
                    if let Ok(mut progress) = session.lock() {
                        progress.deadline = transfer_deadline;
                    }
                    last_deadline_refresh = now;
                }
            }
            FRAME_ITEM_ABORT => {
                let abort: WireItemAbort =
                    serde_json::from_slice(&chunk).unwrap_or(WireItemAbort {
                        item_id: offered.item_id.clone(),
                        reason: Some("对方已取消此首。".into()),
                    });
                let detail = abort
                    .reason
                    .map(|text| sanitize_peer_text(&text))
                    .filter(|text| !text.is_empty())
                    .unwrap_or_else(|| "对方已取消此首。".into());
                drop(staged);
                session.update_item(
                    &offered.item_id,
                    "aborted",
                    Some(received),
                    Some(start.bytes),
                    None,
                    Some(detail.clone()),
                );
                stream.set_deadline(Instant::now() + HANDSHAKE);
                write_json_frame(
                    stream,
                    FRAME_ITEM_RESULT,
                    &WireItemResult {
                        item_id: offered.item_id.clone(),
                        committed: false,
                        imported_id: None,
                        detail: Some(detail),
                    },
                )?;
                return Ok(());
            }
            FRAME_ITEM_END => break,
            _ => return Err("接收过程中收到无效消息。".into()),
        }
    }

    let mut actual_hash = [0u8; 32];
    actual_hash.copy_from_slice(hash.finish().as_ref());
    if received != start.bytes || !bool::from(actual_hash.ct_eq(&expected_hash)) {
        drop(staged);
        let detail = "收到的文件未通过完整性校验，未导入。".to_owned();
        session.update_item(
            &offered.item_id,
            "failed",
            Some(received),
            Some(start.bytes),
            None,
            Some(detail.clone()),
        );
        stream.set_deadline(Instant::now() + HANDSHAKE);
        write_json_frame(
            stream,
            FRAME_ITEM_RESULT,
            &WireItemResult {
                item_id: offered.item_id.clone(),
                committed: false,
                imported_id: None,
                detail: Some(detail),
            },
        )?;
        return Ok(());
    }

    staged
        .as_file_mut()
        .flush()
        .and_then(|_| staged.as_file_mut().rewind())
        .map_err(|_| "无法读取已接收文件。")?;

    let item_offer = NearbyOffer {
        id: offered.item_id.clone(),
        kind: offered.kind,
        title: offered.title.clone(),
        bytes: start.bytes,
    };

    let commit_result = {
        let mut progress = session.lock()?;
        progress.commit_result = None;
        progress.pending_commit = Some(PendingCommit {
            item_id: offered.item_id.clone(),
            offer: item_offer,
            file: staged,
        });
        session.changed.notify_all();
        loop {
            if let Some((done_id, result)) = progress.commit_result.take()
                && done_id == offered.item_id
            {
                break result;
            }
            if !progress.phase.active() {
                return Ok(());
            }
            progress = session.wait_for(progress, Duration::from_millis(250))?;
        }
    };

    let wire_result = match commit_result {
        Ok(imported_id) => {
            session.update_item(
                &offered.item_id,
                "committed",
                Some(start.bytes),
                Some(start.bytes),
                Some(imported_id.clone()),
                None,
            );
            WireItemResult {
                item_id: offered.item_id.clone(),
                committed: true,
                imported_id: Some(imported_id),
                detail: None,
            }
        }
        Err(detail) => {
            session.update_item(
                &offered.item_id,
                "failed",
                Some(start.bytes),
                Some(start.bytes),
                None,
                Some(detail.clone()),
            );
            WireItemResult {
                item_id: offered.item_id.clone(),
                committed: false,
                imported_id: None,
                detail: Some(detail),
            }
        }
    };

    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_json_frame(stream, FRAME_ITEM_RESULT, &wire_result)?;
    Ok(())
}
