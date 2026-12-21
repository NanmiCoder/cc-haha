//! Persistent turn-scoped Windows live-preview capturer backed by
//! `Windows.Graphics.Capture` (WGC) with one-shot / legacy `PrintWindow`
//! fallback.
//!
//! Keeps a single `CaptureDevice` and one active `Direct3D11CaptureFramePool`
//! + `GraphicsCaptureSession` per targeted `HWND` so the desktop PiP receives
//! damage-driven window frames even when occluded, without flashing the yellow
//! WGC capture border (`SetIsBorderRequired(false)`).
//!
//! Safety & performance invariants:
//! - Never falls back to an arbitrary foreground window when the target is
//!   missing or minimized (prevents hall-of-mirrors or private window capture).
//! - Once a WGC session is active, an empty `TryGetNextFrame()` means the
//!   window is static and skips the tick cleanly without invoking `PrintWindow`.
//! - Caches the resolved `HWND` briefly so steady-state ticks validate via
//!   `IsWindow`/`IsIconic`/`GetWindowRect` instead of scanning `EnumWindows`.

use std::time::{Duration, Instant};

use agent_desktop_core::{AdapterError, Deadline, WindowFilter, WindowInfo, app_name_matches};
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, IsIconic, IsWindow};

use super::capture_d3d::{self, CaptureDevice};
use super::capture_modern::{item_for_window, modern_is_supported};
use super::capture_window::capture_window_bgra_raw;
use super::png_codec::encode_bgra_to_scaled_jpeg;
use crate::system::window::window_enum::{WindowHandle, window_rect};
use crate::system::window::window_ops::{is_foreground_window, list_windows_live, parse_handle};

const FIRST_FRAME_WAIT: Duration = Duration::from_millis(120);
const FRAME_POLL_STEP: Duration = Duration::from_millis(12);
const RESOLVE_DEADLINE: Duration = Duration::from_millis(800);
const ENCODE_DEADLINE: Duration = Duration::from_millis(1_500);
const TARGET_CACHE_TTL: Duration = Duration::from_millis(1_500);

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WindowsPreviewTarget {
    pub window_id: Option<String>,
    pub app: Option<String>,
}

pub struct WindowsPreviewFrame {
    pub bgra: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub window_id: String,
    pub app_name: String,
    pub title: String,
    pub bounds: (f64, f64, f64, f64),
    pub cursor: Option<(i32, i32)>,
}

enum WgcCaptureOutcome {
    Frame(Vec<u8>, u32, u32),
    NoNewFrame,
    FallbackLegacy,
}

struct ActiveWgcSession {
    hwnd_raw: usize,
    size: SizeInt32,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    delivered_any_frame: bool,
}

impl Drop for ActiveWgcSession {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

#[derive(Clone)]
struct ResolvedPreviewWindow {
    handle: WindowHandle,
    info: WindowInfo,
}

struct CachedTargetResolution {
    target: WindowsPreviewTarget,
    resolved: ResolvedPreviewWindow,
    resolved_at: Instant,
}

pub struct WindowsPreviewCapturer {
    device: Option<CaptureDevice>,
    wgc_supported: bool,
    active_wgc: Option<ActiveWgcSession>,
    wgc_blocked_hwnd: Option<usize>,
    seeded_hwnd: Option<usize>,
    cached_target: Option<CachedTargetResolution>,
}

impl WindowsPreviewCapturer {
    pub fn new() -> Self {
        let _ = crate::ensure_owned_process_mta_and_dpi();
        let wgc_supported = modern_is_supported();
        Self {
            device: None,
            wgc_supported,
            active_wgc: None,
            wgc_blocked_hwnd: None,
            seeded_hwnd: None,
            cached_target: None,
        }
    }

    pub fn clear_session(&mut self) {
        self.active_wgc = None;
        self.wgc_blocked_hwnd = None;
        self.seeded_hwnd = None;
        self.cached_target = None;
    }

    pub fn capture_next(&mut self, target: &WindowsPreviewTarget) -> Option<WindowsPreviewFrame> {
        let Some(resolved) = self.resolve_target(target) else {
            self.active_wgc = None;
            self.seeded_hwnd = None;
            return None;
        };
        let handle = resolved.handle;
        let hwnd_raw = handle as usize;
        let bounds = resolved.info.bounds.map_or((0.0, 0.0, 0.0, 0.0), |r| {
            (r.x, r.y, r.width, r.height)
        });
        let cursor = read_cursor_pos();

        match self.try_capture_wgc(handle, hwnd_raw) {
            WgcCaptureOutcome::Frame(bgra, width, height) => {
                self.seeded_hwnd = Some(hwnd_raw);
                let stride = width.checked_mul(4)?;
                return Some(WindowsPreviewFrame {
                    bgra,
                    width,
                    height,
                    stride,
                    window_id: resolved.info.id,
                    app_name: resolved.info.app,
                    title: resolved.info.title,
                    bounds,
                    cursor,
                });
            }
            WgcCaptureOutcome::NoNewFrame => {
                // Active WGC session is healthy and window has not repainted:
                // stay completely idle instead of invoking GDI PrintWindow.
                return None;
            }
            WgcCaptureOutcome::FallbackLegacy => {}
        }

        // One-shot seed capture for a static WGC window, or continuous legacy
        // fallback when WGC is unavailable/blocked for this HWND.
        let (bgra, width, height) = capture_window_bgra_raw(handle).ok()?;
        self.seeded_hwnd = Some(hwnd_raw);
        let stride = width.checked_mul(4)?;
        Some(WindowsPreviewFrame {
            bgra,
            width,
            height,
            stride,
            window_id: resolved.info.id,
            app_name: resolved.info.app,
            title: resolved.info.title,
            bounds,
            cursor,
        })
    }

    pub fn encode_jpeg(
        bgra: &[u8],
        src_width: u32,
        src_height: u32,
        stride: u32,
        target_width: u32,
        target_height: u32,
    ) -> Result<Vec<u8>, AdapterError> {
        let deadline = Deadline::from_duration(ENCODE_DEADLINE)?;
        encode_bgra_to_scaled_jpeg(
            bgra,
            src_width,
            src_height,
            stride,
            target_width,
            target_height,
            deadline,
        )
    }

    fn resolve_target(&mut self, target: &WindowsPreviewTarget) -> Option<ResolvedPreviewWindow> {
        let wanted_id = target
            .window_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let wanted_app = target
            .app
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        // Never capture an arbitrary foreground window when no explicit target
        // has been resolved yet.
        if wanted_id.is_none() && wanted_app.is_none() {
            self.cached_target = None;
            return None;
        }

        if let Some(cached) = &mut self.cached_target {
            if cached.target == *target
                && cached.resolved_at.elapsed() < TARGET_CACHE_TTL
                && is_capturable_handle(cached.resolved.handle)
            {
                let live_rect = window_rect(cached.resolved.handle);
                if live_rect.width > 0.0 && live_rect.height > 0.0 {
                    cached.resolved.info.bounds = Some(live_rect);
                }
                return Some(cached.resolved.clone());
            }
        }

        let deadline = Deadline::from_duration(RESOLVE_DEADLINE).ok()?;
        let filter = WindowFilter {
            app: None,
            focused_only: false,
        };
        let windows = list_windows_live(&filter, deadline).ok()?;

        let found = self.match_window(&windows, wanted_id, wanted_app);
        if let Some(resolved) = found {
            self.cached_target = Some(CachedTargetResolution {
                target: target.clone(),
                resolved: resolved.clone(),
                resolved_at: Instant::now(),
            });
            Some(resolved)
        } else {
            self.cached_target = None;
            None
        }
    }

    fn match_window(
        &self,
        windows: &[WindowInfo],
        wanted_id: Option<&str>,
        wanted_app: Option<&str>,
    ) -> Option<ResolvedPreviewWindow> {
        // 1. Exact window_id match when provided and still alive / non-minimized.
        if let Some(id) = wanted_id {
            if let Some(info) = windows.iter().find(|w| w.id == id) {
                let handle = parse_handle(&info.id);
                if is_capturable_handle(handle) {
                    return Some(ResolvedPreviewWindow {
                        handle,
                        info: info.clone(),
                    });
                }
            }
        }

        // 2. Strict process/app-name match only (never title substring match and
        // never arbitrary foreground fallback to avoid capturing private windows
        // or the host app itself).
        if let Some(app) = wanted_app {
            let mut matched: Vec<&WindowInfo> = windows
                .iter()
                .filter(|w| app_name_matches(&w.app, app))
                .collect();
            matched.sort_by_key(|w| {
                let handle = parse_handle(&w.id);
                let focused_rank = if is_foreground_window(handle) { 0u8 } else { 1u8 };
                let area = w.bounds.map_or(0.0, |b| b.width * b.height);
                (focused_rank, std::cmp::Reverse(area as i64))
            });
            for info in matched {
                let handle = parse_handle(&info.id);
                if is_capturable_handle(handle) {
                    return Some(ResolvedPreviewWindow {
                        handle,
                        info: info.clone(),
                    });
                }
            }
        }

        None
    }

    fn try_capture_wgc(&mut self, handle: WindowHandle, hwnd_raw: usize) -> WgcCaptureOutcome {
        if !self.wgc_supported || self.wgc_blocked_hwnd == Some(hwnd_raw) {
            return WgcCaptureOutcome::FallbackLegacy;
        }

        let needs_new_session = match &self.active_wgc {
            Some(active) => active.hwnd_raw != hwnd_raw,
            None => true,
        };
        if needs_new_session {
            self.active_wgc = None;
            self.seeded_hwnd = None;
            if let Err(()) = self.start_wgc_session(handle, hwnd_raw) {
                self.wgc_blocked_hwnd = Some(hwnd_raw);
                return WgcCaptureOutcome::FallbackLegacy;
            }
        }

        let Some(device) = self.device.as_ref() else {
            return WgcCaptureOutcome::FallbackLegacy;
        };
        let Some(active) = self.active_wgc.as_mut() else {
            return WgcCaptureOutcome::FallbackLegacy;
        };

        let frame = if active.delivered_any_frame || self.seeded_hwnd == Some(hwnd_raw) {
            drain_latest_frame(&active.pool)
        } else {
            wait_for_first_frame(&active.pool, FIRST_FRAME_WAIT)
        };
        let Some(frame) = frame else {
            // Once WGC has delivered at least one frame or a one-shot PrintWindow
            // seed has already shown this static window, skip cleanly until WGC
            // reports real damage.
            return if active.delivered_any_frame || self.seeded_hwnd == Some(hwnd_raw) {
                WgcCaptureOutcome::NoNewFrame
            } else {
                WgcCaptureOutcome::FallbackLegacy
            };
        };

        let content_size = match frame.ContentSize() {
            Ok(size) => size,
            Err(_) => {
                let _ = frame.Close();
                return WgcCaptureOutcome::NoNewFrame;
            }
        };
        if content_size.Width <= 0 || content_size.Height <= 0 {
            let _ = frame.Close();
            return WgcCaptureOutcome::NoNewFrame;
        }
        if content_size.Width != active.size.Width || content_size.Height != active.size.Height {
            let _ = active.pool.Recreate(
                &device.winrt,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                2,
                content_size,
            );
            active.size = content_size;
        }

        let surface = match frame.Surface() {
            Ok(surface) => surface,
            Err(_) => {
                let _ = frame.Close();
                return WgcCaptureOutcome::NoNewFrame;
            }
        };
        let texture = match capture_d3d::texture_from_surface(&surface) {
            Ok(texture) => texture,
            Err(_) => {
                let _ = frame.Close();
                return WgcCaptureOutcome::NoNewFrame;
            }
        };
        let width = content_size.Width as u32;
        let height = content_size.Height as u32;
        let pixels = capture_d3d::read_texture_bgra(device, &texture, width, height).ok();
        let _ = frame.Close();
        if let Some(bgra) = pixels {
            active.delivered_any_frame = true;
            return WgcCaptureOutcome::Frame(bgra, width, height);
        }
        WgcCaptureOutcome::NoNewFrame
    }

    fn start_wgc_session(&mut self, handle: WindowHandle, hwnd_raw: usize) -> Result<(), ()> {
        if self.device.is_none() {
            self.device = Some(CaptureDevice::create().map_err(|_| ())?);
        }
        let device = self.device.as_ref().ok_or(())?;
        let item: GraphicsCaptureItem = item_for_window(handle).map_err(|_| ())?;
        let size = item.Size().map_err(|_| ())?;
        if size.Width <= 0 || size.Height <= 0 {
            return Err(());
        }
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &device.winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )
        .map_err(|_| ())?;
        let session = pool.CreateCaptureSession(&item).map_err(|_| {
            let _ = pool.Close();
        })?;
        let _ = session.SetIsCursorCaptureEnabled(false);
        let _ = session.SetIsBorderRequired(false);
        if session.StartCapture().is_err() {
            let _ = session.Close();
            let _ = pool.Close();
            return Err(());
        }
        self.active_wgc = Some(ActiveWgcSession {
            hwnd_raw,
            size,
            pool,
            session,
            delivered_any_frame: false,
        });
        Ok(())
    }
}

fn is_capturable_handle(handle: WindowHandle) -> bool {
    if handle.is_null() {
        return false;
    }
    unsafe { IsWindow(handle) != 0 && IsIconic(handle) == 0 }
}

fn read_cursor_pos() -> Option<(i32, i32)> {
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) } != 0 {
        Some((pt.x, pt.y))
    } else {
        None
    }
}

fn drain_latest_frame(pool: &Direct3D11CaptureFramePool) -> Option<Direct3D11CaptureFrame> {
    let mut latest: Option<Direct3D11CaptureFrame> = None;
    while let Ok(next) = pool.TryGetNextFrame() {
        if let Some(prev) = latest.replace(next) {
            let _ = prev.Close();
        }
    }
    latest
}

fn wait_for_first_frame(
    pool: &Direct3D11CaptureFramePool,
    timeout: Duration,
) -> Option<Direct3D11CaptureFrame> {
    let start = Instant::now();
    loop {
        if let Some(frame) = drain_latest_frame(pool) {
            return Some(frame);
        }
        if start.elapsed() >= timeout {
            return None;
        }
        std::thread::sleep(FRAME_POLL_STEP);
    }
}
