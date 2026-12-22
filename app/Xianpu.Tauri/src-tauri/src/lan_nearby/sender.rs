use super::receiver::sanitize_peer_text;
use super::session::{PendingBatch, Phase, Session};
use super::types::*;
use super::wire::{
    EncryptedStream, PollFrame, WireBatchDecision, WireItemAbort, WireItemResult, WireItemStart,
    copy_and_hash, ensure_length, hex, pair, read_frame_with_keepalive, try_read_frame,
    write_frame, write_json_frame, write_offer,
};
use super::{
    ALPN_V1, ALPN_V2, BUFFER_BYTES, COMMITTED, DECLINED, END, FRAME_BATCH_DECISION,
    FRAME_BATCH_OFFER, FRAME_DATA_CHUNK, FRAME_DISCONNECT, FRAME_ITEM_ABORT, FRAME_ITEM_END,
    FRAME_ITEM_RESULT, FRAME_ITEM_START, FRAME_PING, FRAME_PONG, HANDSHAKE, HEARTBEAT_INTERVAL,
    HEARTBEAT_TIMEOUT, LIFETIME, POLL_INTERVAL, READY, TRANSFER_IO_TIMEOUT,
};
use crate::lan_share::{TimedStream, pinned_client, pinned_client_with_alpns};
use rustls::StreamOwned;
use std::{
    collections::HashSet,
    io::{self, Read, Seek, Write},
    net::{SocketAddr, SocketAddrV4, TcpStream},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

pub(super) fn dial_with_alpns(
    endpoint: SocketAddrV4,
    pin: [u8; 32],
    alpns: &[&[u8]],
    session: &Session,
) -> Result<EncryptedStream, String> {
    let socket = TcpStream::connect_timeout(&SocketAddr::V4(endpoint), HANDSHAKE)
        .map_err(|_| "连不上接收方，请检查两台设备可互访且接收仍开启。")?;
    let job_deadline = session.set_socket(&socket)?;
    let deadline = job_deadline.min(Instant::now() + HANDSHAKE);
    let mut timed = TimedStream {
        stream: socket,
        deadline,
    };
    let mut tls = if alpns.len() == 1 {
        pinned_client(pin, alpns[0])?
    } else {
        pinned_client_with_alpns(pin, alpns)?
    };
    while tls.is_handshaking() {
        tls.complete_io(&mut timed)
            .map_err(|_| "附近设备身份不匹配或加密连接中断，请重新发现。")?;
    }
    let negotiated = tls.alpn_protocol();
    if !negotiated.is_some_and(|proto| alpns.contains(&proto)) {
        return Err("对方未使用弦笺附近配对协议。".into());
    }
    timed.deadline = job_deadline;
    Ok(EncryptedStream::Out(StreamOwned::new(tls, timed)))
}

pub(super) fn send_v1_payload(
    stream: &mut EncryptedStream,
    kind: PayloadKind,
    title: &str,
    mut file: NamedTempFile,
    item_id: Option<&str>,
    session: &Session,
) -> Result<(), String> {
    let bytes = file
        .as_file()
        .metadata()
        .map_err(|_| "无法读取待发送曲谱。")?
        .len();
    ensure_length(kind, bytes)?;
    session.bytes.store(0, Ordering::Relaxed);
    session.total.store(bytes, Ordering::Relaxed);
    let source = file.as_file_mut();
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    let hash =
        copy_and_hash(source, &mut io::sink(), bytes, None).map_err(|_| "无法校验待发送曲谱。")?;
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    {
        let mut progress = session.lock()?;
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    session.publish(Phase::AwaitingRemoteApproval)?;
    write_offer(stream, kind, title, bytes, hash).map_err(|_| "未能向对方送达曲谱信息。")?;
    if stream.read_control().ok() != Some(READY) {
        return Err("接收方未同意接收，未传送曲谱。".into());
    }
    if let Some(id) = item_id {
        session.update_item(id, "transferring", Some(0), Some(bytes), None, None);
    }
    {
        let mut progress = session.lock()?;
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    session.publish(Phase::Sending)?;
    copy_and_hash(source, stream, bytes, Some(&session.bytes))
        .map_err(|_| "附近传输未完成，未收到对方入库确认。")?;
    let reply = stream
        .write_all(END)
        .and_then(|_| stream.flush())
        .and_then(|_| stream.read_control());
    match reply {
        Ok(COMMITTED) => {
            if let Some(id) = item_id {
                session.update_item(id, "committed", Some(bytes), Some(bytes), None, None);
            }
            session.publish(Phase::Sent)
        }
        Ok(DECLINED) => Err("对方未能导入文件。".into()),
        _ => Err("未收到对方的入库确认。曲谱可能已导入，请让对方先检查曲库再重发。".into()),
    }
}

pub(super) fn send_v1_direct(
    endpoint: SocketAddrV4,
    pin: [u8; 32],
    kind: PayloadKind,
    title: String,
    file: NamedTempFile,
    session: &Session,
) -> Result<(), String> {
    let mut stream = dial_with_alpns(endpoint, pin, &[ALPN_V1], session)?;
    pair(&mut stream, session)?;
    send_v1_payload(&mut stream, kind, &title, file, None, session)
}

pub(super) fn send_paired(endpoint: SocketAddrV4, pin: [u8; 32], session: &Session) -> Result<(), String> {
    let mut stream = dial_with_alpns(endpoint, pin, &[ALPN_V2, ALPN_V1], session)?;
    pair(&mut stream, session)?;
    let is_v2 = stream.alpn() == Some(ALPN_V2);
    {
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        progress.protocol_v2 = is_v2;
        session.refresh_idle_deadline(&mut progress);
        session.set(&mut progress, Phase::PairedIdle);
    }
    if !is_v2 {
        return sender_v1_fallback(&mut stream, session);
    }
    sender_v2_loop(&mut stream, session)
}

fn sender_v1_fallback(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let batch = loop {
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        if progress.disconnect_requested {
            session.stop(&mut progress, Phase::Disconnected);
            return Ok(());
        }
        if let Some(batch) = progress.pending_batches.pop_front() {
            break batch;
        }
        drop(session.wait_for(progress, POLL_INTERVAL)?);
    };
    let Some(item) = batch.items.into_iter().next() else {
        return Ok(());
    };
    let item_id = item.item_id.clone();
    session.update_item(&item_id, "offering", None, None, None, None);
    let file = match (item.prepare)() {
        Ok(file) => file,
        Err(error) => {
            session.update_item(&item_id, "failed", None, None, None, Some(error.clone()));
            return Err(error);
        }
    };
    let result = send_v1_payload(stream, item.kind, &item.title, file, Some(&item_id), session);
    if let Err(error) = &result {
        session.update_item(&item_id, "failed", None, None, None, Some(error.clone()));
    }
    result
}

fn sender_v2_loop(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let mut last_ping_sent = Instant::now();
    let mut last_peer_seen = Instant::now();
    loop {
        let next_batch = {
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
            progress.pending_batches.pop_front()
        };

        if let Some(batch) = next_batch {
            sender_v2_run_batch(stream, session, batch)?;
            last_peer_seen = Instant::now();
            last_ping_sent = Instant::now();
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
            continue;
        }

        if last_ping_sent.elapsed() >= HEARTBEAT_INTERVAL {
            stream.set_deadline(Instant::now() + HANDSHAKE);
            if write_frame(stream, FRAME_PING, &[]).is_err() {
                return Err("对方已离开附近或连接中断。".into());
            }
            last_ping_sent = Instant::now();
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
            PollFrame::Frame(_, _) => {
                return Err("收到意外的附近传输消息，连接已断开。".into());
            }
        }
    }
}

fn sender_v2_run_batch(
    stream: &mut EncryptedStream,
    session: &Session,
    batch: PendingBatch,
) -> Result<(), String> {
    let offer = BatchOffer {
        batch_id: batch.batch_id.clone(),
        items: batch
            .items
            .iter()
            .map(|item| BatchOfferItem {
                item_id: item.item_id.clone(),
                kind: item.kind,
                title: item.title.clone(),
                bytes: item.bytes,
            })
            .collect(),
    };
    for item in &batch.items {
        session.update_item(&item.item_id, "offering", None, None, None, None);
    }
    session.publish(Phase::AwaitingRemoteBatchApproval)?;
    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_json_frame(stream, FRAME_BATCH_OFFER, &offer)?;

    let decision_deadline = Instant::now() + LIFETIME;
    let Some((kind, payload)) = read_frame_with_keepalive(stream, session, decision_deadline)?
    else {
        let mut progress = session.lock()?;
        if progress.phase.active() {
            session.stop(&mut progress, Phase::Disconnected);
        }
        return Ok(());
    };
    if kind != FRAME_BATCH_DECISION {
        return Err("对方返回了意外的确认消息。".into());
    }
    let decision: WireBatchDecision =
        serde_json::from_slice(&payload).map_err(|_| "无法解析对方的接收确认。")?;
    if decision.batch_id != batch.batch_id {
        return Err("对方的批次确认不匹配。".into());
    }
    let accepted_set: HashSet<String> = decision.accepted_ids.into_iter().collect();
    let mut accepted_items = Vec::new();
    for item in batch.items {
        if accepted_set.contains(&item.item_id) {
            accepted_items.push(item);
        } else {
            session.update_item(
                &item.item_id,
                "declined",
                None,
                None,
                None,
                Some("对方已拒收。".into()),
            );
        }
    }
    if accepted_items.is_empty() {
        return Ok(());
    }

    session.publish(Phase::BatchSending)?;
    for item in accepted_items {
        sender_v2_send_item(stream, session, item)?;
        if session
            .lock()
            .is_ok_and(|progress| progress.disconnect_requested || !progress.phase.active())
        {
            return Ok(());
        }
    }
    Ok(())
}

fn sender_v2_send_item(
    stream: &mut EncryptedStream,
    session: &Session,
    item: QueuedSendItem,
) -> Result<(), String> {
    let item_id = item.item_id.clone();
    let should_abort = || {
        session
            .lock()
            .is_ok_and(|progress| progress.abort_item_ids.contains(&item_id))
    };
    let send_abort = |stream: &mut EncryptedStream, reason: String| -> Result<(), String> {
        stream.set_deadline(Instant::now() + HANDSHAKE);
        write_json_frame(
            stream,
            FRAME_ITEM_ABORT,
            &WireItemAbort {
                item_id: item_id.clone(),
                reason: Some(reason.clone()),
            },
        )?;
        let result_deadline = Instant::now() + Duration::from_secs(15);
        match read_frame_with_keepalive(stream, session, result_deadline)? {
            Some((FRAME_ITEM_RESULT, _)) => Ok(()),
            None => {
                if let Ok(mut progress) = session.lock()
                    && progress.phase.active()
                {
                    session.stop(&mut progress, Phase::Disconnected);
                }
                Ok(())
            }
            Some(_) => Err("对方返回了意外的取消确认消息。".into()),
        }
    };

    if should_abort() {
        send_abort(stream, "已取消发送。".into())?;
        session.update_item(&item_id, "aborted", None, None, None, Some("已取消发送。".into()));
        return Ok(());
    }

    let mut staged = match (item.prepare)() {
        Ok(file) => file,
        Err(error) => {
            send_abort(stream, error.clone())?;
            session.update_item(&item_id, "failed", None, None, None, Some(error));
            return Ok(());
        }
    };
    let source = staged.as_file_mut();
    let actual_bytes = source
        .metadata()
        .map_err(|_| "无法读取待发送曲谱。")?
        .len();
    if let Err(error) = ensure_length(item.kind, actual_bytes) {
        send_abort(stream, error.clone())?;
        session.update_item(&item_id, "failed", None, None, None, Some(error));
        return Ok(());
    }
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    let hash = copy_and_hash(source, &mut io::sink(), actual_bytes, None)
        .map_err(|_| "无法校验待发送曲谱。")?;
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;

    {
        let mut progress = session.lock()?;
        progress.active_item_id = Some(item_id.clone());
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    session.bytes.store(0, Ordering::Relaxed);
    session.total.store(actual_bytes, Ordering::Relaxed);
    session.update_item(
        &item_id,
        "transferring",
        Some(0),
        Some(actual_bytes),
        None,
        None,
    );

    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    write_json_frame(
        stream,
        FRAME_ITEM_START,
        &WireItemStart {
            item_id: item_id.clone(),
            bytes: actual_bytes,
            sha256: hex(&hash),
        },
    )?;

    let mut buffer = [0u8; BUFFER_BYTES];
    let mut sent = 0u64;
    let mut last_deadline_refresh = Instant::now();
    while sent < actual_bytes {
        if should_abort() {
            drop(staged);
            send_abort(stream, "已取消发送。".into())?;
            session.update_item(
                &item_id,
                "aborted",
                Some(sent),
                Some(actual_bytes),
                None,
                Some("已取消发送。".into()),
            );
            return Ok(());
        }
        let chunk_size = (actual_bytes - sent).min(BUFFER_BYTES as u64) as usize;
        source
            .read_exact(&mut buffer[..chunk_size])
            .map_err(|_| "读取待发送文件失败。")?;
        let now = Instant::now();
        stream.set_deadline(now + TRANSFER_IO_TIMEOUT);
        if now.duration_since(last_deadline_refresh) >= Duration::from_secs(5) {
            if let Ok(mut progress) = session.lock() {
                progress.deadline = now + TRANSFER_IO_TIMEOUT;
            }
            last_deadline_refresh = now;
        }
        write_frame(stream, FRAME_DATA_CHUNK, &buffer[..chunk_size])
            .map_err(|_| "附近传输中断，未收到对方入库确认。")?;
        sent += chunk_size as u64;
        session.bytes.store(sent, Ordering::Relaxed);
    }
    drop(staged);

    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_frame(stream, FRAME_ITEM_END, &[]).map_err(|_| "附近传输未完整结束。")?;

    let result_deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    if let Ok(mut progress) = session.lock() {
        progress.deadline = result_deadline;
    }
    let Some((kind, payload)) = read_frame_with_keepalive(stream, session, result_deadline)? else {
        return Err("未收到对方的入库确认。曲谱可能已导入，请让对方检查曲库。".into());
    };
    if kind != FRAME_ITEM_RESULT {
        return Err("对方返回了意外的入库确认消息。".into());
    }
    let result: WireItemResult =
        serde_json::from_slice(&payload).map_err(|_| "无法解析对方的入库确认。")?;
    if result.item_id != item_id {
        return Err("对方的入库确认条目不匹配。".into());
    }
    if result.committed {
        session.update_item(
            &item_id,
            "committed",
            Some(actual_bytes),
            Some(actual_bytes),
            result.imported_id,
            None,
        );
    } else {
        let detail = result
            .detail
            .map(|text| sanitize_peer_text(&text))
            .filter(|text| !text.is_empty())
            .or_else(|| Some("对方未能导入这首曲谱。".into()));
        session.update_item(
            &item_id,
            "failed",
            Some(actual_bytes),
            Some(actual_bytes),
            None,
            detail,
        );
    }
    Ok(())
}
