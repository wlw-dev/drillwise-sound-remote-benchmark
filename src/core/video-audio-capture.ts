type CapturableVideo = HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };
interface VideoCapture { stream: MediaStream; users: number }
const active = new WeakMap<HTMLVideoElement, VideoCapture>();

// Chromium can replace the audio tap when two callers capture the same video.
// The live waveform and the sound remote therefore share one underlying stream.
function discardVideoTrack(event: MediaStreamTrackEvent) {
  if (event.track.kind === 'video') event.track.stop();
}

export function acquireVideoAudio(video: CapturableVideo) {
  let capture = active.get(video);
  if (!capture) {
    const stream = (video.captureStream ?? video.mozCaptureStream)?.call(video);
    if (!stream) throw new Error('Video audio capture unavailable');
    stream.getVideoTracks().forEach(track => track.stop());
    stream.addEventListener('addtrack', discardVideoTrack);
    capture = { stream, users: 0 };
    active.set(video, capture);
  }
  const owned = capture;
  owned.users++;
  let released = false;
  return {
    stream: owned.stream,
    release() {
      if (released) return;
      released = true;
      if (--owned.users > 0) return;
      active.delete(video);
      owned.stream.removeEventListener('addtrack', discardVideoTrack);
      owned.stream.getTracks().forEach(track => track.stop());
    },
  };
}
