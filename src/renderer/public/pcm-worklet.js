class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buf = new Float32Array(Math.max(128, Math.round(sampleRate / 50)))
    this.pos = 0
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.pos++] = ch[i]
      if (this.pos >= this.buf.length) {
        const copy = this.buf.slice(0)
        this.port.postMessage(copy.buffer, [copy.buffer])
        this.pos = 0
      }
    }
    return true
  }
}
registerProcessor('hw-pcm-capture', PcmCaptureProcessor)
