// 麦克风仅传本机 PCM 给当前视频的练习面板；不播放、不存储、不上传。
class ChordInput extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = Math.max(2048, Math.min(32768, options.processorOptions?.windowSize || 4096));
    this.samples = new Float32Array(this.size); this.reference = new Float32Array(this.size);
    this.position = 0; this.count = 0;
  }
  window(buffer) {
    const frame = new Float32Array(this.size);
    frame.set(buffer.subarray(this.position)); frame.set(buffer.subarray(0, this.position), this.size - this.position);
    return frame;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    const playback = inputs[1]?.[0];
    for (let i = 0; i < channel.length; i++) {
      this.samples[this.position] = channel[i]; this.reference[this.position] = playback?.[i] ?? 0;
      this.position = (this.position + 1) % this.size; this.count++;
      if (this.count >= this.size && this.count % (this.size / 4) === 0) {
        const samples = this.window(this.samples), reference = playback ? this.window(this.reference) : undefined;
        this.port.postMessage({ samples, reference, time: currentTime * 1000 }, reference ? [samples.buffer, reference.buffer] : [samples.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('drillwise-chord-input', ChordInput);
