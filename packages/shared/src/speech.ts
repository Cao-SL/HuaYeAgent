/** 语音输入：界面录音，主进程交给选定的服务商转成文字 */

/** 一次最长录这么久，到时自动结束：再长多半是忘了关，转写也容易超出服务商的大小限制 */
export const SPEECH_MAX_SECONDS = 300;
/** 交给服务商的格式：16 kHz 单声道 16 位 WAV。两种协议都认，语音识别也不需要更高的采样率 */
export const SPEECH_SAMPLE_RATE = 16_000;
export const SPEECH_MIME = 'audio/wav';
/** 5 分钟约 9.6 MB，留一点余量 */
export const SPEECH_MAX_BYTES = 12 * 1024 * 1024;

/** 设置里可选的转写模型 */
export interface SpeechModelOption {
  id: string;
  displayName: string;
  providerId: string;
  providerName: string;
}

/** 现在会用哪个服务转写。录音会发给它，界面要把名字告诉用户 */
export interface SpeechTarget {
  providerId: string;
  providerName: string;
  model: string;
}

export interface TranscribeRequest {
  /** 界面生成，用来取消这一次 */
  id: string;
  /** SPEECH_MIME 格式的整段录音 */
  audio: Uint8Array;
}

export interface TranscribeResult {
  /** 可能是空串：录到的只有静音 */
  text: string;
}
