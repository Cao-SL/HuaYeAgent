import { SPEECH_MAX_BYTES, SPEECH_SAMPLE_RATE } from '@huaye/shared';
import { encodeWav, mixToMono, WAV_HEADER_BYTES } from './wav';

export interface MicRecording {
  /** 当前音量，0 到 1 */
  level(): number;
  /** 结束录音，返回转写要的 WAV。不管成败都会放开麦克风 */
  stop(): Promise<Uint8Array>;
  /** 丢弃录音并放开麦克风，可以重复调用 */
  release(): void;
}

/** 说话的响度大约在 -50 到 -10 dB 之间，按分贝映射小声说话也看得出起伏 */
const LEVEL_FLOOR_DB = -55;
const LEVEL_CEIL_DB = -10;

export function levelOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  const rms = Math.sqrt(sum / samples.length);
  if (rms === 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db - LEVEL_FLOOR_DB) / (LEVEL_CEIL_DB - LEVEL_FLOOR_DB)));
}

async function toSpeechWav(recorded: Blob): Promise<Uint8Array> {
  // decodeAudioData 会重采样到所在上下文的采样率，用 16 kHz 的离线上下文解码就不必自己写重采样
  const decoder = new OfflineAudioContext(1, 1, SPEECH_SAMPLE_RATE);
  const decoded = await decoder.decodeAudioData(await recorded.arrayBuffer());
  const mono = mixToMono(Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)));
  // 计时器在窗口被遮住时可能走得慢，录过头也不能超过主进程收的大小
  const maxSamples = Math.floor((SPEECH_MAX_BYTES - WAV_HEADER_BYTES) / 2);
  return encodeWav(mono.subarray(0, maxSamples), SPEECH_SAMPLE_RATE);
}

/**
 * 打开麦克风并开始录。用 MediaRecorder 而不是 AudioWorklet：后者要加载模块脚本，受内容安全策略限制。
 * onEnded：录音不是由这里停下的（拔掉了麦克风、系统收回了权限）。
 */
export async function openMic(onEnded: () => void): Promise<MicRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let context: AudioContext | undefined;
  let ours = false;
  const release = (): void => {
    ours = true;
    // 轨道和上下文有一个没关，系统的麦克风指示就一直亮着
    for (const track of stream.getTracks()) track.stop();
    if (context && context.state !== 'closed') void context.close().catch(() => undefined);
  };

  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    // 用快捷键开始时上下文可能是暂停的，那样音量一直是 0；录音本身不受影响
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    const samples = new Float32Array(analyser.fftSize);

    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    });
    const stopped = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }));
    void stopped.then(() => {
      if (!ours) onEnded();
    });
    recorder.start();

    return {
      level: () => {
        analyser.getFloatTimeDomainData(samples);
        return levelOf(samples);
      },
      stop: async () => {
        ours = true;
        try {
          if (recorder.state !== 'inactive') recorder.stop();
          await stopped;
        } finally {
          release();
        }
        return toSpeechWav(new Blob(chunks, { type: recorder.mimeType }));
      },
      release,
    };
  } catch (e) {
    release();
    throw e;
  }
}
