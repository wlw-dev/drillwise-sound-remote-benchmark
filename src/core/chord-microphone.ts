import { FFT_SIZE, SOUND_SAMPLE_RATE, PlaybackEchoFilter, soundFrame, type SoundFrame } from './sound-recognition';
import { acquireVideoAudio } from './video-audio-capture';

type PolicyDocument = Document & { featurePolicy?: { allowsFeature(feature: string): boolean } };

class MicrophoneAccessError extends Error {}

export function microphoneErrorMessage(error: unknown): string {
  if (error instanceof MicrophoneAccessError) return error.message;
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      if (/dismissed/i.test(error.message)) return 'The microphone prompt was dismissed. Start recording to request access again.';
      if (/denied by system/i.test(error.message)) return 'Your system blocked microphone access. Allow this browser in your system privacy settings and try again.';
      return 'Allow microphone access in the browser site settings and try again. If access is already allowed, check your system privacy settings.';
    }
    if (error.name === 'NotFoundError') return 'No microphone found. Connect an input device and try again.';
    if (error.name === 'NotReadableError') return 'Unable to read the microphone. Check whether another application is using it.';
  }
  return 'Unable to start the microphone. Check your input device and try again.';
}

// The captured audio only feeds input 1 of the recognizer. The original
// player's output and volume stay under the site's control.
function attachPlaybackReference(video: HTMLVideoElement, context: AudioContext, node: AudioWorkletNode, reset: () => void) {
  let capture: ReturnType<typeof acquireVideoAudio> | undefined, source: MediaStreamAudioSourceNode | undefined;
  const disconnect = () => { source?.disconnect(); source = undefined; reset(); };
  const update = () => {
    disconnect();
    if (!capture || video.paused || video.muted || !video.volume) return;
    const track = capture.stream.getAudioTracks().find(track => track.readyState === 'live');
    if (track) {
      try {
        source = context.createMediaStreamSource(new MediaStream([track]));
        source.connect(node, 0, 1);
      } catch { disconnect(); } // Restricted media still uses the browser's microphone AEC.
    }
  };
  const trackChanged = (event: MediaStreamTrackEvent) => {
    if (event.track.kind === 'audio') update();
  };
  const play = () => {
    if (video.paused || video.muted || !video.volume) { disconnect(); return; }
    if (!capture) {
      try { capture = acquireVideoAudio(video); } catch { return; }
      capture.stream.addEventListener('addtrack', trackChanged); capture.stream.addEventListener('removetrack', trackChanged);
    }
    if (!source) update();
  };
  const release = () => {
    disconnect();
    capture?.stream.removeEventListener('addtrack', trackChanged); capture?.stream.removeEventListener('removetrack', trackChanged);
    capture?.release(); capture = undefined;
  };
  video.addEventListener('playing', play); video.addEventListener('volumechange', play);
  video.addEventListener('pause', disconnect); video.addEventListener('seeking', reset); video.addEventListener('emptied', release);
  play();
  return () => {
    video.removeEventListener('playing', play); video.removeEventListener('volumechange', play);
    video.removeEventListener('pause', disconnect); video.removeEventListener('seeking', reset); video.removeEventListener('emptied', release);
    release();
  };
}

export class ChordMicrophone {
  constructor(private readonly workletUrl = () => '/chord-worklet.js') {}
  private generation = 0;
  private stream?: MediaStream;
  private context?: AudioContext;
  private node?: AudioWorkletNode;
  private detachReference?: () => void;
  async start(receive: (frame: SoundFrame, time: number, samples: Float32Array) => void, ended: () => void, video?: HTMLVideoElement) {
    this.stop(); const generation = this.generation;
    if (globalThis.isSecureContext === false) throw new MicrophoneAccessError('Microphone access requires a secure connection. Use the local lab address or HTTPS.');
    if ((globalThis.document as PolicyDocument | undefined)?.featurePolicy?.allowsFeature('microphone') === false) {
      throw new MicrophoneAccessError('This page does not allow microphone access. Open the lab directly in your browser.');
    }
    if (!navigator.mediaDevices?.getUserMedia) throw new MicrophoneAccessError('This browser cannot request microphone access.');
    const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
    this.stream = stream;
    try {
      const track = stream.getAudioTracks?.()[0];
      // The WebIDL also supports named modes. Older DOM typings only list booleans.
      const modes: readonly unknown[] = track?.getCapabilities?.().echoCancellation ?? [];
      if (track && modes.includes('all')) {
        await track.applyConstraints({ ...track.getConstraints(), echoCancellation: { exact: 'all' } } as unknown as MediaTrackConstraints)
          .catch(() => {}); // Keep the initially negotiated boolean AEC.
        if (generation !== this.generation) return;
      }
      const context = new AudioContext({ sampleRate: SOUND_SAMPLE_RATE }); this.context = context;
      await context.audioWorklet.addModule(this.workletUrl());
      if (generation !== this.generation) return;
      const source = context.createMediaStreamSource(stream), gain = context.createGain();
      const node = new AudioWorkletNode(context, 'drillwise-chord-input', {
        numberOfInputs: 2, channelCount: 1, channelCountMode: 'explicit', processorOptions: { windowSize: FFT_SIZE },
      });
      this.node = node; gain.gain.value = 0; source.connect(node); node.connect(gain); gain.connect(context.destination);
      let echo: PlaybackEchoFilter | undefined, lastTime = -Infinity, lastReference = -Infinity;
      const gainHint = { gain: 0, time: -Infinity, volume: -1, src: '' };
      const resetEcho = () => { echo = undefined; lastReference = -Infinity; };
      if (video) this.detachReference = attachPlaybackReference(video, context, node, resetEcho);
      node.port.onmessage = ({ data }) => {
        if (generation !== this.generation || !(data.samples instanceof Float32Array)) return;
        if (data.time - lastTime > 180 || data.time <= lastTime) resetEcho();
        lastTime = data.time;
        if (video && !video.paused && !video.muted && video.volume > 0 && data.reference instanceof Float32Array) {
          if (data.reference.some((value: number) => value !== 0)) lastReference = data.time;
          if (data.time - lastReference < 350) {
            const sameRoute = gainHint.src === video.currentSrc && gainHint.volume === video.volume;
            if (!echo || !sameRoute) {
              // After a brief break only the measured gain is reusable. The
              // delay line and coefficients always restart with no audio history.
              const recent = data.time >= gainHint.time && data.time - gainHint.time < 3000;
              echo = new PlaybackEchoFilter(sameRoute && recent ? gainHint.gain : 0);
              gainHint.src = video.currentSrc;
              gainHint.volume = video.volume;
            }
            const frame = echo.frame(data.samples, data.reference, context.sampleRate);
            gainHint.time = data.time;
            gainHint.gain = echo.estimatedGain;
            receive(frame, data.time, data.samples);
            return;
          }
        }
        resetEcho();
        receive(soundFrame(data.samples, context.sampleRate), data.time, data.samples);
      };
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => { if (generation === this.generation) { this.stop(); ended(); } }, { once: true });
      await context.resume();
      if (generation === this.generation && context.state !== 'running') throw new MicrophoneAccessError('The microphone audio did not start. Try starting the microphone again.');
    } catch (error) { if (generation === this.generation) this.stop(); throw error; }
  }
  stop() {
    this.generation++;
    this.detachReference?.(); this.detachReference = undefined;
    if (this.node) { this.node.port.onmessage = null; this.node.disconnect(); this.node.port.close(); this.node = undefined; }
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = undefined;
    void this.context?.close().catch(() => {}); this.context = undefined;
  }
}
