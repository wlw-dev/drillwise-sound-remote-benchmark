# Music Understanding 离线对照

使用 macOS 27+ 和包含 MusicUnderstanding 的 Xcode SDK。Swift 工具读取本地录音，导出原生框架报告的乐句范围。脚本和评测音频独立于扩展构建。测量与结论见[性能评测记录](../../docs/performance-benchmarks.md#apple-music-understanding-离线乐句对照)。

## 输入和授权

- 吉他录音及节拍标注来自 Qingyang Xi 等人的 GuitarSet v1.1.0，CC BY 4.0。取 `00_BN1-129-Eb_comp` 和 `00_BN1-129-Eb_solo` 的 `audio_mono_mic`，44.1 kHz、单声道、16-bit PCM。测试使用公开镜像的提交 `4aca25487bef5cb0d2c4ec146218f9145402a776`。变更为降采样、截取和拼接。[上游数据与作者](https://zenodo.org/records/3371780) · [单条录音镜像](https://huggingface.co/datasets/jhartquist/guitarset)
- 朗读来自 LibriSpeech SLR12 的 `5703-47212-0000`，Garth Comira 朗读，CC BY 4.0。取 librosa 示例 `libri1` 的 22.05 kHz 单声道版本，解码为 16-bit PCM WAV。组合样本依次插入三段朗读和原独奏的三个四小节。朗读用于模拟语音与音乐交替。[音源说明与授权](https://librosa.org/data/audio/5703-47212-0000.txt) · [LibriSpeech](https://www.openslr.org/12/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## 复现

从仓库根目录运行。三个输入是上述录音的本地路径；输出文件放在私有临时目录即可。

```sh
python3 experiments/music-understanding/prepare.py comp-original.wav solo-original.wav narration.wav /tmp/dw-music
swiftc experiments/music-understanding/phrases.swift -o /tmp/dw-music/phrases
/tmp/dw-music/phrases /tmp/dw-music/comp.wav /tmp/dw-music/solo.wav /tmp/dw-music/mixed.wav > /tmp/dw-music/apple.jsonl
node experiments/music-understanding/compare.mjs /tmp/dw-music /tmp/dw-music/apple.jsonl
```

两边都使用同一份 22.05 kHz 单声道 PCM。Node 24 运行扩展默认的 RMS、频谱特征和 8 秒偏好切分。在每组原始候选中选与预定义四小节范围交并比最大的单个乐句，不合并相邻候选。谱面参考范围是针对这次任务的指定片段；一个曲目可以有其他合理的音乐学乐句。[Apple 官方乐句结果格式](https://developer.apple.com/videos/play/wwdc2026/253/)
