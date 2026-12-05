"""Prepare GuitarSet comp/solo WAVs and the LibriSpeech narration WAV for the offline comparison."""
import argparse
import struct
import wave
from pathlib import Path

RATE = 22050


def read(path, rate):
    with wave.open(str(path), 'rb') as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (rate, 1, 2):
            raise ValueError(f'Expected {rate} Hz mono 16-bit PCM: {path}')
        return audio.readframes(audio.getnframes())


def write(path, pcm):
    with wave.open(str(path), 'wb') as audio:
        audio.setparams((1, 2, RATE, 0, 'NONE', ''))
        audio.writeframes(pcm)


parser = argparse.ArgumentParser(description=__doc__)
for name in ['comp', 'solo', 'narration', 'output_dir']:
    parser.add_argument(name, type=Path)
args = parser.parse_args()
args.output_dir.mkdir(exist_ok=True, parents=True)
for path, name in [(args.comp, 'comp'), (args.solo, 'solo')]:
    pcm = read(path, 44100)
    music = b''.join(struct.pack('<h', round((a + b) / 2)) for a, b in struct.iter_unpack('<hh', pcm[:len(pcm)//4*4]))
    write(args.output_dir / f'{name}.wav', music)

# Three four-bar demonstrations at the annotated 129 BPM, separated by narration.
music = read(args.output_dir / 'solo.wav', RATE)
speech = read(args.narration, RATE)
parts = []
for i, (start, length) in enumerate([(0, 3.2), (3.5, 4.7), (9, 2.4)]):
    parts.append(speech[2*round(start*RATE):2*(round(start*RATE)+round(length*RATE))])
    parts.append(music[2*round(i*16*60/129*RATE):2*round((i+1)*16*60/129*RATE)])
write(args.output_dir / 'mixed.wav', b''.join(parts))
