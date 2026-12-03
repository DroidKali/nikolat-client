/**
 * 提示音。设置页那个「声音反馈」开关之前没有任何实现，这里补上。
 *
 * 用 WebAudio 现场合成两声短音，不引入音频文件 —— 一个几百字节的 osc
 * 比打包一个 wav 划算，也不会拖慢首屏。
 *
 * AudioContext 必须由用户手势触发才能启动，而这个函数的调用点全在点击之后
 * （扫描、开始攻击），所以不需要额外处理 autoplay 限制。失败就静默 ——
 * 提示音不能反过来把功能弄挂。
 */
import { loadSettings } from './settings'

let ctx: AudioContext | null = null

export function beep(kind: 'ok' | 'fail' = 'ok') {
  try {
    if (!loadSettings().soundEnabled) return

    const AC = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return

    ctx ??= new AC()
    if (ctx.state === 'suspended') void ctx.resume()

    const t = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()

    osc.type = 'sine'
    // 成功一声高的，失败一声低的 —— 闭着眼也能听出结果
    osc.frequency.value = kind === 'ok' ? 880 : 220

    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.06, t + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'ok' ? 0.16 : 0.28))

    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(t)
    osc.stop(t + (kind === 'ok' ? 0.18 : 0.3))
  } catch {
    /* 没有音频设备、被策略拦截：都无所谓 */
  }
}
