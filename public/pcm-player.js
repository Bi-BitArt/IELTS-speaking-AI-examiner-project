/**
 * 試験官の音声（PCM16 / 24kHz）を再生するワークレット。
 *
 * 割り込みが起きたら即座にキューを捨てる必要がある。
 * 捨てないと、受験者が話し始めた後も試験官の声が流れ続けて会話が壊れる。
 */

class PCMPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.readOffset = 0;

    this.port.onmessage = (event) => {
      if (event.data.type === "clear") {
        this.queue = [];
        this.readOffset = 0;
        return;
      }
      if (event.data.pcm) {
        const pcm = new Int16Array(event.data.pcm);
        const float = new Float32Array(pcm.length);
        for (let i = 0; i < pcm.length; i++) {
          float[i] = pcm[i] / 0x8000;
        }
        this.queue.push(float);
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0][0];
    if (!output) return true;

    let written = 0;
    while (written < output.length && this.queue.length > 0) {
      const current = this.queue[0];
      const available = current.length - this.readOffset;
      const needed = output.length - written;
      const take = Math.min(available, needed);

      output.set(current.subarray(this.readOffset, this.readOffset + take), written);
      written += take;
      this.readOffset += take;

      if (this.readOffset >= current.length) {
        this.queue.shift();
        this.readOffset = 0;
      }
    }

    // キューが尽きたら無音で埋める
    for (let i = written; i < output.length; i++) {
      output[i] = 0;
    }

    const isPlaying = this.queue.length > 0 || written > 0;
    if (this.wasPlaying !== isPlaying) {
      this.wasPlaying = isPlaying;
      this.port.postMessage({ type: "playing", value: isPlaying });
    }

    return true;
  }
}

registerProcessor("pcm-player", PCMPlayer);
