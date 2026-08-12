/**
 * マイク音声を Live API 用の PCM16 に変換して送出するワークレット。
 *
 * あわせて 8ms 刻みの RMS を返す。これがポーズ検出の材料になる。
 * 文字起こしだけでは「詰まった」という事実すら残らないため、
 * 音の有無のタイムラインをここで確保しておく必要がある。
 */

const CHUNK_SAMPLES = 2048; // 16kHz で約 128ms
const FRAME_SAMPLES = 128; // WebAudio の 1 レンダークォンタム = 8ms

class PCMRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(CHUNK_SAMPLES);
    this.filled = 0;
    this.rmsFrames = [];
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const channel = input[0];

    // このレンダークォンタムの RMS
    let sumSquares = 0;
    for (let i = 0; i < channel.length; i++) {
      sumSquares += channel[i] * channel[i];
    }
    this.rmsFrames.push(Math.sqrt(sumSquares / channel.length));

    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.filled++] = channel[i];

      if (this.filled === CHUNK_SAMPLES) {
        const pcm = new Int16Array(CHUNK_SAMPLES);
        for (let j = 0; j < CHUNK_SAMPLES; j++) {
          const s = Math.max(-1, Math.min(1, this.buffer[j]));
          pcm[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }

        this.port.postMessage(
          {
            pcm: pcm.buffer,
            rms: this.rmsFrames,
            frameMs: (FRAME_SAMPLES / sampleRate) * 1000,
          },
          [pcm.buffer],
        );

        this.filled = 0;
        this.rmsFrames = [];
      }
    }

    return true;
  }
}

registerProcessor("pcm-recorder", PCMRecorder);
