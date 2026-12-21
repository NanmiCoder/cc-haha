//! Internal turn-scoped continuous live-preview stream worker.
//!
//! Activated only when `AGENT_DESKTOP_INTERNAL_PREVIEW_STREAM=1` is set in the
//! environment (keeping the public CLI surface untouched). Reads NDJSON target
//! updates from stdin and emits throttled, blank-guarded JPEG `preview_frame`
//! NDJSON events on stdout until `{"type":"stop"}` or stdin EOF.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::process::ExitCode;
use std::sync::mpsc;
#[cfg(target_os = "windows")]
use std::time::Duration;

pub(crate) const PREVIEW_STREAM_ENV: &str = "AGENT_DESKTOP_INTERNAL_PREVIEW_STREAM";

const DEFAULT_INTERVAL_MS: u64 = 160;
const MIN_INTERVAL_MS: u64 = 80;
const MAX_INTERVAL_MS: u64 = 1_000;
const DEFAULT_MAX_WIDTH: u32 = 1_280;
const MIN_MAX_WIDTH: u32 = 160;
const MAX_MAX_WIDTH: u32 = 1_280;
const ALPHA_DROP_RATIO_THRESHOLD: f64 = 0.02;
const MAX_CONSECUTIVE_DROP_REJECTIONS: u8 = 2;
const CURSOR_MOVE_EPSILON: f64 = 0.015;

pub(crate) fn is_preview_stream_process() -> bool {
    std::env::var_os(PREVIEW_STREAM_ENV).is_some_and(|v| v == "1")
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum PreviewControlMessage {
    Target {
        #[serde(default)]
        window_id: Option<String>,
        #[serde(default)]
        app: Option<String>,
        #[serde(default)]
        interval_ms: Option<u64>,
        #[serde(default)]
        max_width: Option<u32>,
    },
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub(crate) struct PreviewCursor {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewFrameEvent {
    pub(crate) event: &'static str,
    pub(crate) data: String,
    pub(crate) mime_type: &'static str,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) sequence: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) window_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) app_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cursor: Option<PreviewCursor>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PreviewStreamSettings {
    pub(crate) window_id: Option<String>,
    pub(crate) app: Option<String>,
    pub(crate) interval_ms: u64,
    pub(crate) max_width: u32,
}

impl Default for PreviewStreamSettings {
    fn default() -> Self {
        Self {
            window_id: None,
            app: None,
            interval_ms: DEFAULT_INTERVAL_MS,
            max_width: DEFAULT_MAX_WIDTH,
        }
    }
}

impl PreviewStreamSettings {
    pub(crate) fn apply_target(
        &mut self,
        window_id: Option<String>,
        app: Option<String>,
        interval_ms: Option<u64>,
        max_width: Option<u32>,
    ) {
        let next_window = window_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let next_app = app
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if next_window.is_some() || next_app.is_some() {
            self.window_id = next_window;
            self.app = next_app;
        }
        if let Some(ms) = interval_ms {
            self.interval_ms = ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS);
        }
        if let Some(w) = max_width {
            self.max_width = w.clamp(MIN_MAX_WIDTH, MAX_MAX_WIDTH);
        }
    }
}

pub(crate) fn parse_control_line(line: &str) -> Option<PreviewControlMessage> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<PreviewControlMessage>(trimmed).ok()
}

/// Compute aspect-preserving preview pixel dimensions capped at `max_width`.
pub(crate) fn compute_preview_dimensions(src_width: u32, src_height: u32, max_width: u32) -> (u32, u32) {
    if src_width == 0 || src_height == 0 {
        return (1, 1);
    }
    let clamped_max = max_width.clamp(MIN_MAX_WIDTH, MAX_MAX_WIDTH);
    if src_width <= clamped_max {
        return (src_width, src_height);
    }
    let ratio = f64::from(clamped_max) / f64::from(src_width);
    let target_h = (f64::from(src_height) * ratio).round().max(1.0) as u32;
    (clamped_max, target_h)
}

/// 8x8 BGRA blank-frame and transient >98% visibility drop guard.
/// Caps consecutive drop rejections at 2 so legitimate bright-to-dark transitions
/// (such as switching to a dark terminal) refresh the baseline cleanly.
#[derive(Debug, Default)]
pub(crate) struct PreviewVisibilityGuard {
    previous_score: Option<u64>,
    consecutive_drop_rejections: u8,
}

impl PreviewVisibilityGuard {
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(crate) fn reset(&mut self) {
        self.previous_score = None;
        self.consecutive_drop_rejections = 0;
    }

    pub(crate) fn sample_score(bgra: &[u8], width: u32, height: u32, stride: u32) -> u64 {
        let min_stride = match width.checked_mul(4) {
            Some(v) => v,
            None => return 0,
        };
        if width == 0 || height == 0 || stride < min_stride {
            return 0;
        }
        let needed = match (stride as usize).checked_mul(height as usize) {
            Some(v) => v,
            None => return 0,
        };
        if bgra.len() < needed {
            return 0;
        }
        let cols = width.min(8);
        let rows = height.min(8);
        let mut alpha_sum = 0u64;
        let mut rgb_sum = 0u64;
        for row_step in 0..rows {
            let y = if rows == 1 {
                0
            } else {
                ((u64::from(row_step) * u64::from(height - 1)) / u64::from(rows - 1)) as usize
            };
            let row_offset = y * (stride as usize);
            for col_step in 0..cols {
                let x = if cols == 1 {
                    0
                } else {
                    ((u64::from(col_step) * u64::from(width - 1)) / u64::from(cols - 1)) as usize
                };
                let idx = row_offset + x * 4;
                let b = u64::from(bgra[idx]);
                let g = u64::from(bgra[idx + 1]);
                let r = u64::from(bgra[idx + 2]);
                let a = u64::from(bgra[idx + 3]);
                alpha_sum += a;
                rgb_sum += b.max(g).max(r);
            }
        }
        if alpha_sum > 0 { alpha_sum } else { rgb_sum }
    }

    pub(crate) fn should_accept(&mut self, score: u64) -> bool {
        if score == 0 {
            return false;
        }
        if let Some(prev) = self.previous_score {
            if prev > 0 && (score as f64) < (prev as f64) * ALPHA_DROP_RATIO_THRESHOLD {
                if self.consecutive_drop_rejections < MAX_CONSECUTIVE_DROP_REJECTIONS {
                    self.consecutive_drop_rejections += 1;
                    return false;
                }
            }
        }
        self.consecutive_drop_rejections = 0;
        self.previous_score = Some(score);
        true
    }
}

/// Fast 16x16 FNV-1a sampled BGRA fingerprint so unchanged frames skip WIC JPEG
/// re-encoding and IPC traffic.
pub(crate) fn compute_frame_fingerprint(bgra: &[u8], width: u32, height: u32, stride: u32) -> u64 {
    let min_stride = match width.checked_mul(4) {
        Some(v) => v,
        None => return 0,
    };
    if width == 0 || height == 0 || stride < min_stride {
        return 0;
    }
    let needed = match (stride as usize).checked_mul(height as usize) {
        Some(v) => v,
        None => return 0,
    };
    if bgra.len() < needed {
        return 0;
    }
    let cols = width.min(16);
    let rows = height.min(16);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let prime: u64 = 0x0000_0100_0000_01b3;
    hash = (hash ^ u64::from(width)).wrapping_mul(prime);
    hash = (hash ^ u64::from(height)).wrapping_mul(prime);
    for row_step in 0..rows {
        let y = if rows == 1 {
            0
        } else {
            ((u64::from(row_step) * u64::from(height - 1)) / u64::from(rows - 1)) as usize
        };
        let row_offset = y * (stride as usize);
        for col_step in 0..cols {
            let x = if cols == 1 {
                0
            } else {
                ((u64::from(col_step) * u64::from(width - 1)) / u64::from(cols - 1)) as usize
            };
            let idx = row_offset + x * 4;
            let packed = u32::from_le_bytes([bgra[idx], bgra[idx + 1], bgra[idx + 2], bgra[idx + 3]]);
            hash = (hash ^ u64::from(packed)).wrapping_mul(prime);
        }
    }
    hash
}

pub(crate) fn normalize_cursor(
    cursor: Option<(i32, i32)>,
    bounds: (f64, f64, f64, f64),
) -> Option<PreviewCursor> {
    let (cx, cy) = cursor?;
    let (rx, ry, rw, rh) = bounds;
    if !rw.is_finite() || !rh.is_finite() || rw <= 1.0 || rh <= 1.0 {
        return None;
    }
    let rel_x = (f64::from(cx) - rx) / rw;
    let rel_y = (f64::from(cy) - ry) / rh;
    if (0.0..=1.0).contains(&rel_x) && (0.0..=1.0).contains(&rel_y) {
        Some(PreviewCursor { x: rel_x, y: rel_y })
    } else {
        None
    }
}

pub(crate) fn cursor_moved_materially(a: Option<PreviewCursor>, b: Option<PreviewCursor>) -> bool {
    match (a, b) {
        (None, None) => false,
        (Some(p), Some(q)) => {
            (p.x - q.x).abs() >= CURSOR_MOVE_EPSILON || (p.y - q.y).abs() >= CURSOR_MOVE_EPSILON
        }
        _ => true,
    }
}

fn emit_json_line<T: Serialize>(writer: &mut BufWriter<std::io::StdoutLock<'_>>, value: &T) -> bool {
    let Ok(serialized) = serde_json::to_string(value) else {
        return true;
    };
    writer.write_all(serialized.as_bytes()).is_ok()
        && writer.write_all(b"\n").is_ok()
        && writer.flush().is_ok()
}

fn spawn_stdin_reader() -> mpsc::Receiver<PreviewControlMessage> {
    let (tx, rx) = mpsc::channel();
    let _ = std::thread::Builder::new()
        .name("preview-stream-stdin".to_string())
        .spawn(move || {
            let stdin = std::io::stdin();
            let reader = BufReader::new(stdin.lock());
            for line in reader.lines() {
                let Ok(text) = line else {
                    break;
                };
                if let Some(msg) = parse_control_line(&text) {
                    let is_stop = matches!(msg, PreviewControlMessage::Stop);
                    if tx.send(msg).is_err() || is_stop {
                        break;
                    }
                }
            }
        });
    rx
}

#[cfg(target_os = "windows")]
pub(crate) fn run() -> ExitCode {
    use agent_desktop_windows::{WindowsPreviewCapturer, WindowsPreviewTarget};
    use base64::Engine;

    let rx = spawn_stdin_reader();
    let stdout = std::io::stdout();
    let mut writer = BufWriter::new(stdout.lock());
    if !emit_json_line(&mut writer, &serde_json::json!({ "event": "preview_ready" })) {
        return ExitCode::SUCCESS;
    }

    let mut settings = PreviewStreamSettings::default();
    let mut capturer = WindowsPreviewCapturer::new();
    let mut guard = PreviewVisibilityGuard::default();
    let mut sequence: u64 = 0;
    let mut last_window_id: Option<String> = None;
    let mut last_fingerprint: Option<u64> = None;
    let mut last_cursor: Option<PreviewCursor> = None;

    loop {
        let timeout = Duration::from_millis(settings.interval_ms);
        match rx.recv_timeout(timeout) {
            Ok(PreviewControlMessage::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                break;
            }
            Ok(PreviewControlMessage::Target {
                window_id,
                app,
                interval_ms,
                max_width,
            }) => {
                let prev_target = (settings.window_id.clone(), settings.app.clone());
                settings.apply_target(window_id, app, interval_ms, max_width);
                let next_target = (settings.window_id.clone(), settings.app.clone());
                if prev_target != next_target {
                    guard.reset();
                    last_fingerprint = None;
                    last_cursor = None;
                }
                // Drain any queued target updates so we jump straight to the latest target.
                while let Ok(msg) = rx.try_recv() {
                    match msg {
                        PreviewControlMessage::Stop => {
                            capturer.clear_session();
                            let _ = emit_json_line(
                                &mut writer,
                                &serde_json::json!({ "event": "preview_stopped" }),
                            );
                            return ExitCode::SUCCESS;
                        }
                        PreviewControlMessage::Target {
                            window_id,
                            app,
                            interval_ms,
                            max_width,
                        } => {
                            settings.apply_target(window_id, app, interval_ms, max_width);
                            guard.reset();
                            last_fingerprint = None;
                            last_cursor = None;
                        }
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }

        let target = WindowsPreviewTarget {
            window_id: settings.window_id.clone(),
            app: settings.app.clone(),
        };
        let Some(frame) = capturer.capture_next(&target) else {
            continue;
        };
        if last_window_id.as_deref() != Some(frame.window_id.as_str()) {
            guard.reset();
            last_fingerprint = None;
            last_window_id = Some(frame.window_id.clone());
        }
        let score = PreviewVisibilityGuard::sample_score(
            &frame.bgra,
            frame.width,
            frame.height,
            frame.stride,
        );
        if !guard.should_accept(score) {
            continue;
        }
        let fingerprint =
            compute_frame_fingerprint(&frame.bgra, frame.width, frame.height, frame.stride);
        let cursor = normalize_cursor(frame.cursor, frame.bounds);
        if last_fingerprint == Some(fingerprint) && !cursor_moved_materially(last_cursor, cursor) {
            continue;
        }

        let (dst_w, dst_h) = compute_preview_dimensions(frame.width, frame.height, settings.max_width);
        let Ok(jpeg) = WindowsPreviewCapturer::encode_jpeg(
            &frame.bgra,
            frame.width,
            frame.height,
            frame.stride,
            dst_w,
            dst_h,
        ) else {
            continue;
        };

        sequence = sequence.wrapping_add(1);
        last_fingerprint = Some(fingerprint);
        last_cursor = cursor;

        let event = PreviewFrameEvent {
            event: "preview_frame",
            data: base64::engine::general_purpose::STANDARD.encode(&jpeg),
            mime_type: "image/jpeg",
            width: dst_w,
            height: dst_h,
            sequence,
            window_id: if frame.window_id.is_empty() {
                None
            } else {
                Some(frame.window_id)
            },
            app_name: if frame.app_name.is_empty() {
                None
            } else {
                Some(frame.app_name)
            },
            title: if frame.title.is_empty() {
                None
            } else {
                Some(frame.title)
            },
            cursor,
        };
        if !emit_json_line(&mut writer, &event) {
            break;
        }
    }

    capturer.clear_session();
    let _ = emit_json_line(
        &mut writer,
        &serde_json::json!({ "event": "preview_stopped" }),
    );
    ExitCode::SUCCESS
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn run() -> ExitCode {
    let _rx = spawn_stdin_reader();
    let stdout = std::io::stdout();
    let mut writer = BufWriter::new(stdout.lock());
    let _ = emit_json_line(
        &mut writer,
        &serde_json::json!({ "event": "preview_stopped" }),
    );
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_solid_bgra(width: u32, height: u32, b: u8, g: u8, r: u8, a: u8) -> Vec<u8> {
        let mut out = vec![0u8; (width * height * 4) as usize];
        for px in out.chunks_exact_mut(4) {
            px[0] = b;
            px[1] = g;
            px[2] = r;
            px[3] = a;
        }
        out
    }

    #[test]
    fn parses_target_and_stop_control_messages() {
        let target = parse_control_line(
            r#"{"type":"target","window_id":"w-123","app":"Notepad","interval_ms":100,"max_width":720}"#,
        );
        assert_eq!(
            target,
            Some(PreviewControlMessage::Target {
                window_id: Some("w-123".to_string()),
                app: Some("Notepad".to_string()),
                interval_ms: Some(100),
                max_width: Some(720),
            })
        );
        assert_eq!(
            parse_control_line(r#"{"type":"stop"}"#),
            Some(PreviewControlMessage::Stop)
        );
        assert_eq!(parse_control_line("   "), None);
        assert_eq!(parse_control_line("{not-json"), None);
    }

    #[test]
    fn settings_clamp_interval_and_width_and_preserve_target_on_partial_update() {
        let mut settings = PreviewStreamSettings::default();
        assert_eq!(settings.max_width, DEFAULT_MAX_WIDTH);
        assert_eq!(settings.max_width, 1_280);
        settings.apply_target(
            Some("w-42".to_string()),
            Some("Calculator".to_string()),
            Some(10),
            Some(9999),
        );
        assert_eq!(settings.window_id.as_deref(), Some("w-42"));
        assert_eq!(settings.app.as_deref(), Some("Calculator"));
        assert_eq!(settings.interval_ms, MIN_INTERVAL_MS);
        assert_eq!(settings.max_width, MAX_MAX_WIDTH);

        // Changing only interval keeps active target intact.
        settings.apply_target(None, None, Some(250), None);
        assert_eq!(settings.window_id.as_deref(), Some("w-42"));
        assert_eq!(settings.interval_ms, 250);
    }

    #[test]
    fn computes_aspect_preserving_preview_dimensions() {
        assert_eq!(compute_preview_dimensions(1280, 720, 640), (640, 360));
        assert_eq!(compute_preview_dimensions(400, 300, 640), (400, 300));
        assert_eq!(compute_preview_dimensions(0, 300, 640), (1, 1));
    }

    #[test]
    fn visibility_guard_rejects_blank_and_ninety_eight_percent_sudden_drop() {
        let blank = make_solid_bgra(64, 64, 0, 0, 0, 0);
        let opaque = make_solid_bgra(64, 64, 180, 120, 40, 255);
        let gdi_zero_alpha = make_solid_bgra(64, 64, 180, 120, 40, 0);

        let mut guard = PreviewVisibilityGuard::default();
        assert_eq!(PreviewVisibilityGuard::sample_score(&blank, 64, 64, 256), 0);
        assert!(!guard.should_accept(0));

        let opaque_score = PreviewVisibilityGuard::sample_score(&opaque, 64, 64, 256);
        assert_eq!(opaque_score, 64 * 255);
        assert!(guard.should_accept(opaque_score));

        // >98% sudden drop (16320 * 0.02 = 326.4 -> 100 rejected for at most 2 transient frames)
        assert!(!guard.should_accept(100));
        assert!(!guard.should_accept(100));
        // 3rd consecutive dark frame refreshes baseline so bright->dark transitions never lock up.
        assert!(guard.should_accept(100));
        assert!(guard.should_accept(100));
        // Truly blank frames (score == 0) remain rejected even after baseline refresh.
        assert!(!guard.should_accept(0));

        // PrintWindow GDI fallback with RGB pixels and zero alpha still scores > 0.
        let gdi_score = PreviewVisibilityGuard::sample_score(&gdi_zero_alpha, 64, 64, 256);
        assert_eq!(gdi_score, 64 * 180);
        assert!(guard.should_accept(gdi_score));
    }

    #[test]
    fn fingerprint_distinguishes_changed_frames_and_matches_identical_frames() {
        let a = make_solid_bgra(64, 64, 10, 20, 30, 255);
        let b = make_solid_bgra(64, 64, 10, 20, 30, 255);
        let c = make_solid_bgra(64, 64, 90, 20, 30, 255);
        assert_eq!(
            compute_frame_fingerprint(&a, 64, 64, 256),
            compute_frame_fingerprint(&b, 64, 64, 256)
        );
        assert_ne!(
            compute_frame_fingerprint(&a, 64, 64, 256),
            compute_frame_fingerprint(&c, 64, 64, 256)
        );
    }

    #[test]
    fn cursor_normalization_and_material_delta_threshold() {
        let inside = normalize_cursor(Some((300, 250)), (100.0, 50.0, 400.0, 400.0));
        assert_eq!(inside, Some(PreviewCursor { x: 0.5, y: 0.5 }));
        assert_eq!(
            normalize_cursor(Some((50, 250)), (100.0, 50.0, 400.0, 400.0)),
            None
        );
        assert!(!cursor_moved_materially(
            inside,
            Some(PreviewCursor { x: 0.505, y: 0.505 })
        ));
        assert!(cursor_moved_materially(
            inside,
            Some(PreviewCursor { x: 0.55, y: 0.5 })
        ));
    }
}
