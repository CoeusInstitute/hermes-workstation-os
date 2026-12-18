import { useCallback, useEffect, useState } from 'react'
import { Bluetooth, Cable, GripHorizontal, Monitor, ShieldCheck, Usb, X } from 'lucide-react'
import type { BrowserDeviceKind, BrowserDevicePrompt, BrowserPermissionDecision, BrowserPermissionPrompt } from '../../shared/types'
import { Modal, useModalDrag } from './Modal'

const DEVICE_META: Record<BrowserDeviceKind, { title: string; empty: string; action: string }> = {
  hid: { title: 'wants to connect to a HID device', empty: 'No compatible HID devices found yet. Plug in your device or check cable/receiver.', action: 'Connect' },
  usb: { title: 'wants to connect to a USB device', empty: 'No compatible USB devices found yet. Plug in your device to see it appear here.', action: 'Connect' },
  serial: { title: 'wants to connect to a serial port', empty: 'No compatible serial ports found yet. Plug in your device to see it appear here.', action: 'Connect' },
  bluetooth: { title: 'wants to pair with a Bluetooth device', empty: 'Scanning for nearby Bluetooth devices...', action: 'Pair' },
  display: { title: 'wants to share your screen or window', empty: 'No screens or windows available to share.', action: 'Share' }
}

function DeviceIcon({ kind }: { kind: BrowserDeviceKind }) {
  if (kind === 'bluetooth') return <Bluetooth size={15} className="shrink-0 text-ac" />
  if (kind === 'serial') return <Cable size={15} className="shrink-0 text-ac" />
  if (kind === 'display') return <Monitor size={15} className="shrink-0 text-ac" />
  return <Usb size={15} className="shrink-0 text-ac" />
}

function hostLabel(origin: string): string {
  try { return new URL(origin).host || origin } catch { return origin }
}

/**
 * Host-window prompts for `persist:hw-browser` tabs (mounted in both Workstation and Popout windows):
 * - Hardware device & screen-share picker (WebHID, WebUSB, WebSerial, Web Bluetooth, getDisplayMedia).
 * - Per-origin site permission prompt (microphone/camera, clipboard read, notifications, geolocation, external apps).
 */
export function BrowserPrompts() {
  const [devicePrompt, setDevicePrompt] = useState<BrowserDevicePrompt | null>(null)
  const [selectedDevice, setSelectedDevice] = useState<string | null>(null)
  const [permQueue, setPermQueue] = useState<BrowserPermissionPrompt[]>([])

  useEffect(() => {
    const bp = window.shell?.browserPrompts
    if (!bp) return
    const off1 = bp.onDevicePrompt(p => {
      setDevicePrompt(p)
      setSelectedDevice(p.devices[0]?.id ?? null)
    })
    const off2 = bp.onDeviceUpdate(p => {
      setDevicePrompt(cur => (cur && cur.id === p.id ? p : cur))
      setSelectedDevice(cur => (cur && p.devices.some(d => d.id === cur) ? cur : p.devices[0]?.id ?? null))
    })
    const off3 = bp.onDeviceClosed(({ id }) => {
      setDevicePrompt(cur => (cur?.id === id ? null : cur))
    })
    const off4 = bp.onPermissionPrompt(p => {
      setPermQueue(q => [...q.filter(item => item.id !== p.id), p])
    })
    const off5 = bp.onPermissionClosed(({ id }) => {
      setPermQueue(q => q.filter(item => item.id !== id))
    })
    return () => { off1(); off2(); off3(); off4(); off5() }
  }, [])

  const answerDevice = useCallback((deviceId: string | null) => {
    if (!devicePrompt) return
    const id = devicePrompt.id
    setDevicePrompt(null)
    setSelectedDevice(null)
    void window.shell?.browserPrompts.respondDevice(id, deviceId).catch(() => {})
  }, [devicePrompt])

  const activePerm = permQueue[0] ?? null
  const answerPerm = useCallback((decision: BrowserPermissionDecision) => {
    if (!activePerm) return
    const id = activePerm.id
    setPermQueue(q => q.filter(item => item.id !== id))
    void window.shell?.browserPrompts.respondPermission(id, decision).catch(() => {})
  }, [activePerm])

  useEffect(() => {
    if (!devicePrompt && !activePerm) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (devicePrompt) { e.preventDefault(); answerDevice(null) }
      else if (activePerm) { e.preventDefault(); answerPerm('dismiss') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [devicePrompt, activePerm, answerDevice, answerPerm])

  const permDrag = useModalDrag(Boolean(!devicePrompt && activePerm))

  return (
    <>
      {devicePrompt && (
        <Modal
          title={hostLabel(devicePrompt.origin)}
          subtitle={DEVICE_META[devicePrompt.kind].title}
          ariaLabel="Choose a device"
          icon={<DeviceIcon kind={devicePrompt.kind} />}
          widthClass="w-[min(440px,92vw)]"
          onClose={() => answerDevice(null)}
          dataAttr={{ 'data-browser-device-picker': devicePrompt.kind }}
          footer={
            <>
              <button type="button" autoFocus className="btn btn-secondary" onClick={() => answerDevice(null)}>Cancel</button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!selectedDevice}
                onClick={() => answerDevice(selectedDevice)}
              >
                {DEVICE_META[devicePrompt.kind].action}
              </button>
            </>
          }
        >
          <div className="max-h-[240px] overflow-auto rounded-lg border border-ln-soft bg-bg2/60 p-1">
            {devicePrompt.devices.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-tx3">{DEVICE_META[devicePrompt.kind].empty}</div>
            ) : (
              devicePrompt.devices.map(device => {
                const chosen = selectedDevice === device.id
                return (
                  <button
                    key={device.id}
                    type="button"
                    className={`flex w-full flex-col items-start rounded-md px-3 py-2 text-left transition-colors ${chosen ? 'bg-ac/15 text-tx ring-1 ring-ac/40' : 'text-tx2 hover:bg-sf hover:text-tx'}`}
                    onClick={() => setSelectedDevice(device.id)}
                    onDoubleClick={() => answerDevice(device.id)}
                  >
                    <span className="w-full truncate text-sm font-medium text-tx">{device.name}</span>
                    {device.detail && <span className="w-full truncate font-mono text-xs text-tx3">{device.detail}</span>}
                  </button>
                )
              })
            )}
          </div>
        </Modal>
      )}

      {!devicePrompt && activePerm && (
        <div
          ref={permDrag.panelRef}
          style={permDrag.style}
          className="fixed right-4 top-12 z-50 w-full max-w-[392px]"
          role="dialog"
          aria-label="Site permission request"
          data-browser-permission-prompt={activePerm.permission}
        >
          <div className="modal-card glass no-drag">
            <div
              className={`modal-head ${permDrag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
              title="Drag to move this prompt. Double-click to re-center."
              {...permDrag.handleProps}
            >
              <span className="modal-icon" aria-hidden="true"><ShieldCheck size={15} strokeWidth={1.6} /></span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-tx">{hostLabel(activePerm.origin)}</span>
              <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
              <button type="button" className="icon-btn !h-7 !w-7 shrink-0" title="Dismiss this site permission request (Esc)" aria-label="Dismiss" onClick={() => answerPerm('dismiss')}>
                <X size={13} strokeWidth={1.5} />
              </button>
            </div>
            <div className="modal-body !py-3">
              <p className="text-sm text-tx2">Wants to {activePerm.label}.</p>
              {activePerm.detail && <p className="mt-1.5 truncate font-mono text-xs text-tx3" title={activePerm.detail}>{activePerm.detail}</p>}
            </div>
            <div className="modal-foot !py-2.5">
              <button type="button" className="btn btn-secondary" onClick={() => answerPerm('deny')}>Block</button>
              <button type="button" className="btn btn-secondary" onClick={() => answerPerm('allow-once')}>Allow once</button>
              <button type="button" className="btn btn-primary" onClick={() => answerPerm('allow')}>Allow</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
