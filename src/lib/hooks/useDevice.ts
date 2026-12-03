import { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react'
import type { ReactNode } from 'react'
import { createElement } from 'react'
import { BleConnection } from '@/lib/ble/connection'
import { beep } from '@/lib/feedback'
import { loadSettings } from '@/lib/settings'
import { NfcDevice } from '@/lib/ble/device'
import type { TagInfo } from '@/lib/types'

interface DeviceContextValue {
  device: NfcDevice | null
  connected: boolean
  connecting: boolean
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  tagInfo: TagInfo | null
  firmwareVersion: string
  deviceName: string
  scanTag: () => Promise<TagInfo | null>
  error: string | null
}

const DeviceContext = createContext<DeviceContextValue | null>(null)

export function DeviceProvider({ children }: { children: ReactNode }) {
  const bleRef = useRef<BleConnection | null>(null)
  const deviceRef = useRef<NfcDevice | null>(null)
  // device 同时留在 ref（给回调里用最新值）和 state（给渲染用）。
  // 只读 ref.current 渲染会拿到可能过期的值，React 也会告警。
  const [device, setDevice] = useState<NfcDevice | null>(null)
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [tagInfo, setTagInfo] = useState<TagInfo | null>(null)
  const [firmwareVersion, setFirmwareVersion] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    return () => {
      bleRef.current?.disconnect().catch(() => {})
    }
  }, [])

  const connect = useCallback(async () => {
    setError(null)
    setConnecting(true)
    try {
      const ble = new BleConnection()
      const nfc = new NfcDevice(ble)

      ble.on((event) => {
        if (event === 'disconnect') {
          setConnected(false)
          setTagInfo(null)
          setFirmwareVersion('')
          setDeviceName('')
          deviceRef.current = null
          setDevice(null)
        }
      })

      await nfc.connect()
      bleRef.current = ble
      deviceRef.current = nfc
      setDevice(nfc)
      setConnected(true)
      setFirmwareVersion(nfc.firmwareVersion)
      setDeviceName(nfc.deviceName || ble.deviceName)

      // 「连接后自动读卡」开关之前没有任何实现 —— 这里原本无条件扫描。
      if (loadSettings().autoRead) {
        try {
          const tag = await nfc.scanTag()
          setTagInfo(tag)
          beep('ok')
        } catch {
          // no tag on reader
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Connection failed'
      setError(msg)
      throw e
    } finally {
      setConnecting(false)
    }
  }, [])

  const disconnect = useCallback(async () => {
    setError(null)
    try {
      await deviceRef.current?.disconnect()
    } catch {
      // ignore
    }
    bleRef.current = null
    deviceRef.current = null
    setDevice(null)
    setConnected(false)
    setTagInfo(null)
    setFirmwareVersion('')
    setDeviceName('')
  }, [])

  const scanTag = useCallback(async () => {
    const nfc = deviceRef.current
    if (!nfc?.connected) return null
    try {
      const tag = await nfc.scanTag()
      setTagInfo(tag)
      beep('ok')
      return tag
    } catch {
      setTagInfo(null)
      beep('fail')
      return null
    }
  }, [])

  const value: DeviceContextValue = {
    device,
    connected,
    connecting,
    connect,
    disconnect,
    tagInfo,
    firmwareVersion,
    deviceName,
    scanTag,
    error,
  }

  // value 里只有 state 和 useCallback；deviceRef 只在 connect/disconnect/scanTag
  // 内部被访问，而这些函数只会从事件处理器里调用，不会在 render 期间读 ref。
  // oxlint 把「闭包捕获了 ref」当成「render 期读 ref」，这条是误报。
  // oxlint-disable-next-line react/refs
  return createElement(DeviceContext.Provider, { value }, children)
}

export function useDevice(): DeviceContextValue {
  const ctx = useContext(DeviceContext)
  if (!ctx) throw new Error('useDevice must be used within DeviceProvider')
  return ctx
}
