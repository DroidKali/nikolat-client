import { BLE } from '@/lib/types'
import { FrameParser, buildFrame, type ResponseFrame } from '@/lib/protocol/parser'

type Listener = (event: string, data?: unknown) => void

interface PendingCommand {
  cmd: number
  resolve: (frame: ResponseFrame) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class BleConnection {
  private device: BluetoothDevice | null = null
  private server: BluetoothRemoteGATTServer | null = null
  private sendChar: BluetoothRemoteGATTCharacteristic | null = null
  private recvChar: BluetoothRemoteGATTCharacteristic | null = null
  private parser = new FrameParser()
  private pending: Map<number, PendingCommand> = new Map()
  private listeners: Set<Listener> = new Set()
  private _connected = false
  private mtu = 244

  get connected(): boolean {
    return this._connected
  }

  get deviceName(): string {
    return this.device?.name ?? 'Unknown'
  }

  get deviceId(): string {
    return this.device?.id ?? ''
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: string, data?: unknown): void {
    for (const l of this.listeners) {
      try { l(event, data) } catch { /* ignore */ }
    }
  }

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator
  }

  async requestDevice(): Promise<BluetoothDevice> {
    if (!BleConnection.isSupported()) {
      throw new Error('Web Bluetooth is not supported in this browser')
    }

    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE.SERVICE_UUID.toLowerCase()] }],
      optionalServices: [BLE.DFU_SERVICE.toLowerCase()],
    })

    return device
  }

  async connect(device?: BluetoothDevice): Promise<void> {
    if (!device) {
      device = await this.requestDevice()
    }
    this.device = device

    device.addEventListener('gattserverdisconnected', () => {
      this._connected = false
      this.parser.reset()
      this.pending.forEach((p) => {
        clearTimeout(p.timer)
        p.reject(new Error('Device disconnected'))
      })
      this.pending.clear()
      this.emit('disconnect')
    })

    const server = await device.gatt!.connect()
    this.server = server

    const service = await server.getPrimaryService(BLE.SERVICE_UUID.toLowerCase())
    this.sendChar = await service.getCharacteristic(BLE.SEND_CHAR.toLowerCase())
    this.recvChar = await service.getCharacteristic(BLE.RECV_CHAR.toLowerCase())

    await this.recvChar.startNotifications()
    this.recvChar.addEventListener('characteristicvaluechanged', (event: Event) => {
      const char = event.target as BluetoothRemoteGATTCharacteristic
      if (!char.value) return
      const chunk = new Uint8Array(char.value.buffer)
      this.onData(chunk)
    })

    this._connected = true
    this.emit('connect', { name: device.name, id: device.id })
  }

  async disconnect(): Promise<void> {
    if (this.recvChar) {
      try { await this.recvChar.stopNotifications() } catch { /* ignore */ }
    }
    if (this.server?.connected) {
      this.server.disconnect()
    }
    this._connected = false
    this.device = null
    this.server = null
    this.sendChar = null
    this.recvChar = null
    this.parser.reset()
  }

  private onData(chunk: Uint8Array): void {
    const frame = this.parser.append(chunk)
    if (!frame) return

    this.emit('frame', frame)

    const p = this.pending.get(frame.cmd)
    if (p) {
      this.pending.delete(frame.cmd)
      clearTimeout(p.timer)
      p.resolve(frame)
    }
  }

  async transfer(
    cmd: number,
    status: number,
    payload: Uint8Array | null,
    timeoutMs = 5000,
  ): Promise<ResponseFrame> {
    if (!this.sendChar || !this._connected) {
      throw new Error('Not connected')
    }

    const frame = buildFrame(cmd, status, payload)
    const chunks = this.splitPackets(frame)

    const promise = new Promise<ResponseFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(cmd)
        reject(new Error(`Command 0x${cmd.toString(16)} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(cmd, { cmd, resolve, reject, timer })
    })

    for (const chunk of chunks) {
      await this.sendChar.writeValueWithoutResponse(chunk.buffer as ArrayBuffer)
    }

    return promise
  }

  async sendCommand(
    command: { cmd: number; data: Uint8Array | null },
    timeoutMs = 5000,
  ): Promise<ResponseFrame> {
    return this.transfer(command.cmd, 0, command.data, timeoutMs)
  }

  private splitPackets(data: Uint8Array): Uint8Array[] {
    const packets: Uint8Array[] = []
    for (let i = 0; i < data.length; i += this.mtu) {
      packets.push(data.slice(i, Math.min(i + this.mtu, data.length)))
    }
    return packets
  }
}
